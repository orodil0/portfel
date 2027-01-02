import { ExpandRow } from '../ui/ExpandRow'
import { csvFile } from '../core/csvOut'
import { symLabel } from '../core/assetId'
import { useState } from 'react'
import { db, getMeta, setMetaEntry } from '../db'
import { useSort } from '../ui/sort'
import { useLive, type Model } from '../model'
import { zl, n2, date, isoDate, sign, n2csv } from '../fmt'
import { StaleRates } from '../ui/Prices'
import { UncostedSales } from '../ui/Uncosted'
import { LossCard } from '../ui/Losses'
import { SettleEdgeCard } from '../ui/SettleEdge'
import { csvLine } from '../core/csvOut'
import { useViewYear, download, groupSum } from './shared'

/* ------------------------------------------------------------------ podatek */
export function TaxView({ m }: { m: Model }) {
  const [lossDraft, setLossDraft] = useState(false)
  const { now, chosen, year, setYear: setY } = useViewYear(lossDraft)
  const known = m.engine.taxYears(now)
  const y = chosen !== null && !known.includes(chosen) ? now : year // po przywróceniu kopii albo usunięciu danych wybrany rok może zniknąć
  const years = [...new Set([...known, y])].sort((a, b) => b - a)
  const p = m.engine.pit38(y)
  /** #160: w roku są sprzedaże bez zakupu w historii – koszt, dochód, podatek i strata do przeniesienia są niepełne. */
  const unc = p.uncosted > 0
  const losses = useLive(() => db.losses.toArray()) ?? []
  const issues = m.engine.dividendIssues(y)
  const divSource = useLive(() => getMeta<Record<string, 'PL' | 'zagranica'>>('dividendSource', {})) ?? {}
  // A13: opłaty roku i decyzja „koszt podatkowy” (zapisana poza wpisem, pod identyfikatorem z importu – przetrwa ponowny import)
  const fees = m.engine.feeRows(y)
  const setFeeCost = (key: string, v: boolean) => setMetaEntry('feeCost', key, v)
  /** A13: zestawienie CSV dostaje na końcu wiersze opłat pobranych osobno (te same kwoty co w karcie PIT-38). */
  const downloadWithFees = (name: string, text: string, type: string) => download(name, p.fees === 0 && p.feesToVerify === 0 ? text : [text,
    csvLine(['', '', 'opłaty w kosztach', '', '', n2csv(p.fees), '', '', 'opłaty pobrane osobno (poza prowizjami w koszcie transakcji)']),
    csvLine(['', '', 'w tym opłaty poza transakcjami', '', '', n2csv(p.feesOther), '', '', '']),
    ...(p.feesToVerify > 0 ? [csvLine(['', '', 'opłaty do sprawdzenia', '', '', '', '', '', `${p.feesToVerify} opłat nieznanego rodzaju na ${n2csv(p.feesToVerifyAmount)} zł – poza kosztami do decyzji`])] : [])].join('\n'), type)
  const setSource = (symbol: string, v: string) => setMetaEntry('dividendSource', symbol, v || undefined)
  const sales = m.engine.sales.filter(s => s.year === y && s.wrapper === 'Zwykły')
  const bySym = groupSum(sales, s => `${m.engine.label(s.account)}§${symLabel(s.symbol)}`, s => s.income).sort((a, b) => a[1] - b[1])
  const uncSym = new Set(sales.filter(s => s.missing).map(s => `${m.engine.label(s.account)}§${symLabel(s.symbol)}`))
  const dv = m.engine.dividends(y)
  const brokers = m.engine.byBroker(y)
  // sprzedaże, w których XTB wskazał partię inną niż najstarsza – wynik roku różni się od FIFO
  const picks = sales.filter(s => s.picked)
  // #163: wcześniejszy wybór partii w XTB zmienia koszt pozostałych partii także w roku bez nowego wyboru – wtedy porównanie też pokazujemy, o ile coś się różni
  const fifoY = m.fifo ? m.fifo.pit38(y) : null
  const differs = !!fifoY && (Math.abs(p.cost - fifoY.cost) > 0.005 || Math.abs(p.income - fifoY.income) > 0.005 || Math.abs(p.taxTotal - fifoY.taxTotal) > 0.005)
  const pf = fifoY && (picks.length || differs) ? fifoY : null
  const pickYears = [...new Set(m.engine.sales.filter(s => s.picked && s.wrapper === 'Zwykły' && s.year < y).map(s => s.year))].sort()
  const brSort = useSort(brokers, { broker: b => b.broker, przychod: b => b.revenue, koszt: b => b.cost, dochod: b => b.income })
  const dvSort = useSort(dv, { symbol: d => symLabel(d.symbol), brutto: d => d.gross, pobrany: d => d.wht, doplata: d => d.due })
  return (
    <>
      <div className="card row"><span>Rok podatkowy</span>
        <select value={y} onChange={e => setY(+e.target.value)}>{years.map(x => <option key={x}>{x}</option>)}</select></div>
      <StaleRates rows={m.fx.staleSummary()} />
      <div className="kpis">
        <div className="kpi"><span>Przychód</span><b>{zl(p.revenue)}</b></div>
        <div className="kpi"><span>Koszty</span><b>{zl(p.cost)}{unc && ' + ?'}</b>{unc && <span className="muted">niepełne: bez kosztu {p.uncosted} {p.uncosted === 1 ? 'sprzedaży' : 'sprzedaży'}</span>}</div>
        <div className="kpi"><span>Dochód</span><b className={unc ? '' : sign(p.income)}>{unc && '≤ '}{zl(p.income)}</b>{unc && <span className="muted">najwyżej tyle – koszt części sztuk nieznany</span>}</div>
        <div className="kpi hl"><span>Podatek</span><b>{unc && '≤ '}{zl(p.taxTotal)}</b>{unc && <span className="muted"><a href="#sprzedaz-bez-zakupu">niepełny – uzupełnij zakup ›</a></span>}</div>
      </div>
      <SettleEdgeCard m={m} year={y} />
      <UncostedSales m={m} year={y} taxedOnly effect={`koszty, dochód i podatek za ${y} r. są niepełne: dochód jest zawyżony najwyżej o ${zl(p.uncostedRevenue)}, a podatek najwyżej o ${zl(Math.round(p.uncostedRevenue * 0.19))}. Kwoty oznaczone „≤” to górna granica, nie wynik do przepisania.`} />
      {pf && <div className="card small" id="wybor-pozycji"><b>{picks.length ? `Sprzedaż wskazanych pozycji (XTB): ${picks.length}` : 'Wynik różni się od FIFO przez wcześniejszy wybór pozycji (XTB)'}</b>
        {picks.length > 0 ? <p style={{ marginTop: 4 }}>W {y} r. {picks.length === 1 ? 'jedna sprzedaż zamknęła' : `${picks.length} sprzedaże zamknęły`} w XTB wskazaną pozycję, a nie najstarszą. Koszt liczę według wskazanej pozycji (identyfikator pozycji z eksportu XTB) – tak, jak zamknął ją broker.{pickYears.length > 0 && ` Na wynik wpływają też wcześniejsze wybory pozycji (${pickYears.join(', ')}).`}</p>
          : <p style={{ marginTop: 4 }}>W {y} r. żadna sprzedaż nie miała wskazanej pozycji, ale w {pickYears.length === 1 ? 'roku' : 'latach'} {pickYears.join(', ')} XTB zamykał pozycje inne niż najstarsze. Przez to do sprzedaży w {y} r. zostały inne partie niż przy zwykłym FIFO, więc koszt, dochód i podatek różnią się o kwoty z tabeli.</p>}
        <div className="scroll"><table className="t small"><thead><tr><th className="l">Metoda</th><th className="r">Koszty</th><th className="r">Dochód</th><th className="r">Podatek</th></tr></thead>
          <tbody><tr><td className="l">według wskazanych pozycji (przyjęta)</td><td className="r">{zl(p.cost)}</td><td className={'r ' + sign(p.income)}>{zl(p.income)}</td><td className="r">{zl(p.taxTotal)}</td></tr>
            <tr><td className="l">zawsze najstarsze (FIFO)</td><td className="r">{zl(pf.cost)}</td><td className={'r ' + sign(pf.income)}>{zl(pf.income)}</td><td className="r">{zl(pf.taxTotal)}</td></tr>
            <tr><td className="l"><b>różnica</b></td><td className="r">{zl(p.cost - pf.cost)}</td><td className={'r ' + sign(p.income - pf.income)}>{zl(p.income - pf.income)}</td><td className="r"><b>{zl(p.taxTotal - pf.taxTotal)}</b></td></tr></tbody></table></div>
        <p className="muted">{picks.slice(0, 6).map(s => `${symLabel(s.symbol)} ${date(s.date)}`).join(', ')}{picks.length > 6 ? '…' : ''}{picks.length > 0 && '. '}Różnica przesuwa się w czasie: partie pominięte dziś zostaną rozliczone przy późniejszej sprzedaży. Porównaj kwoty z PIT-8C od XTB; przepisy (art. 30b ust. 7 ustawy o PIT) każą stosować FIFO, gdy nie da się wskazać zbywanych papierów – to nie jest porada podatkowa.</p>
      </div>}
      <div className="card small">
        {(p.fees !== 0 || p.feesToVerify > 0) && <div className="row" data-fees-row><span>Opłaty w kosztach{p.feesToVerify > 0 && <span className="warn"> (niepełne: {p.feesToVerify} do sprawdzenia, {zl(p.feesToVerifyAmount)} poza kosztami – <a href="#oplaty">sprawdź ›</a>)</span>}</span><b>{zl(p.fees)}</b></div>}
        {(p.fees !== 0 || p.feesToVerify > 0) && <div className="row" data-fees-other><span className="muted">w tym opłaty poza transakcjami</span><b>{zl(p.feesOther)}</b></div>}
        <div className="row"><span>Odliczenie strat z lat ubiegłych</span><b>{zl(p.lossDeduction)}</b></div>
        <p className="muted small" style={{ margin: '0 0 6px' }}>{p.lossPending.length > 0 ? <span className="warn" data-loss-pending-note>Strata z historii czeka na uwzględnienie – <a href="#straty">zobacz „Straty z lat ubiegłych” ›</a></span> : <>Rozkład odliczenia na poszczególne straty, odliczenie jednorazowe i kwoty z zeznań: <a href="#straty">„Straty z lat ubiegłych” ›</a></>}</p>
        <div className="row"><span>Podstawa opodatkowania{unc && <span className="warn"> (niepełna: sprzedaż bez znanego kosztu)</span>}</span><b>{unc && '≤ '}{zl(p.base)}</b></div>
        <div className="row"><span>Podatek od zbycia (19%){unc && <span className="warn"> (niepełny)</span>}</span><b>{unc && '≤ '}{zl(p.taxSales)}</b></div>
        <div className="row"><span>Dywidendy zagraniczne – do dopłaty{p.dividendsToVerify > 0 && <span className="warn"> (niepełne: {p.dividendsToVerify} do sprawdzenia)</span>}</span><b>{zl(p.taxDividends)}</b></div>
        {p.lossToCarry > 0 && <div className="row"><span>Strata do odliczenia w kolejnych 5 latach{unc && <span className="warn"> (niepełna: po uzupełnieniu kosztu będzie większa)</span>}</span><b>{unc && '≥ '}{zl(p.lossToCarry)}</b></div>}
        {unc && p.lossToCarry === 0 && <p className="small warn" data-loss-note>Po uzupełnieniu kosztu dochód może zmienić się w stratę do odliczenia w kolejnych latach – nie wpisuj straty ani jej braku za {y} r. przed uzupełnieniem zakupu.</p>}
        <p className="muted">FIFO w ramach rachunku (w XTB, gdy eksport wskazuje zamykaną pozycję, koszt liczę według niej), kurs NBP z dnia roboczego przed zakupem, a przy sprzedaży przed dniem rozrachunku (od niego zależy też rok sprzedaży), prowizje w kosztach, tylko rachunki zwykłe.
          PIT-8C brokera może się różnić (np. XTB pozwala wybrać zamykany lot). Szacunek, nie doradztwo podatkowe.</p>
      </div>
      <LossCard m={m} year={y} losses={losses} onDraft={setLossDraft} />
      <div className="card"><h3>Wg brokera (oczekiwany PIT-8C)</h3>
        <div className="scroll"><table className="t"><thead><tr>{brSort.th('broker', 'Broker')}{brSort.th('przychod', 'Przychód')}{brSort.th('koszt', 'Koszty')}{brSort.th('dochod', 'Dochód')}</tr></thead>
          <tbody>{brSort.rows.map(b => <tr key={b.broker}><td>{b.broker}{b.uncosted > 0 && <div className="small warn">niepełne: sprzedaż bez znanego kosztu ({b.uncosted})</div>}</td><td>{zl(b.revenue)}</td><td>{zl(b.cost)}{b.uncosted > 0 && ' + ?'}</td><td className={b.uncosted ? '' : sign(b.income)}>{b.uncosted > 0 && '≤ '}{zl(b.income)}</td></tr>)}</tbody></table></div></div>
      {fees.length > 0 && <div className="card" id="oplaty"><h3>Opłaty w kosztach</h3>
        {p.feesToVerify > 0 && <p className="small warn" data-fees-verify><b>⚠ {p.feesToVerify} {p.feesToVerify === 1 ? 'opłata nieznanego rodzaju' : 'opłat nieznanego rodzaju'} ({zl(p.feesToVerifyAmount)}) – do sprawdzenia.</b> Nie wliczam ich do kosztów, dopóki nie zdecydujesz. Zaznacz „koszt podatkowy”, jeśli to opłata związana z rachunkiem albo transakcją; odznacz i zostaw, jeśli nie.</p>}
        <div className="scroll"><table className="t small stack"><thead><tr><th className="l">Data</th><th className="l">Rachunek</th><th className="l">Opis</th><th className="l">Rodzaj</th><th className="r">Kwota (zł)</th><th className="l">Koszt podatkowy</th></tr></thead>
          <tbody>{fees.map((f, i) => <tr key={f.key || i} data-fee={f.key}>
            <td className="l" data-label="Data">{date(f.date)}</td><td className="l" data-label="Rachunek">{f.label}</td><td className="l" data-label="Opis">{f.note || '—'}</td>
            <td className="l" data-label="Rodzaj">{f.kind}{f.kind === 'nieznana' && f.chosen === undefined && <span className="warn"> · do sprawdzenia</span>}</td><td className="r" data-label="Kwota (zł)">{n2(-f.pln)}</td>
            <td className="l" data-label="Koszt podatkowy">{f.key ? <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" style={{ flex: 'none' }} aria-label={`Koszt podatkowy: opłata z ${date(f.date)}`} checked={f.cost} onChange={e => setFeeCost(f.key, e.target.checked)} />{f.cost ? 'tak' : 'nie'}{f.chosen !== undefined && <span className="muted"> (Twój wybór)</span>}</label> : (f.cost ? 'tak' : 'nie')}</td></tr>)}</tbody></table></div>
        {sales.length === 0 && p.fees > 0 && <p className="small muted" data-fees-nosales>W {y} r. nie ma sprzedaży, a opłaty są kosztem, więc powstaje strata. Praktyka urzędów w takiej sytuacji jest niejednolita – sprawdź przed wpisaniem do zeznania.</p>}
        <p className="small muted">Kosztem są prowizje oraz opłaty związane z prowadzeniem lub założeniem rachunku (broszura MF do PIT-38, część C). Prowizje pobrane przy zakupie i sprzedaży są już w koszcie transakcji i tu ich nie ma. Szacunek, nie doradztwo podatkowe.</p>
      </div>}
      <div className="card"><h3>Wynik wg instrumentu</h3>
        <div className="list">{bySym.map(([k, v]) => { const [acc, sym] = k.split('§'); return (
          <div key={k} className="row"><div><b>{sym}</b> <span className="muted small">{acc}</span>{uncSym.has(k) && <span className="small warn"> · koszt części sztuk nieznany</span>}</div><b className={uncSym.has(k) ? '' : sign(v)}>{uncSym.has(k) && '≤ '}{zl(v)}</b></div>) })}</div></div>
      {(dv.length > 0 || issues.length > 0) && <div className="card"><h3>Dywidendy</h3>
        {issues.length > 0 && <div className="small warn"><b>⚠ Szacunek dywidend jest niepełny – {issues.length} do sprawdzenia.</b> Tych kwot nie doliczam do podatku, dopóki nie potwierdzisz źródła albo nie poprawisz wpisu w zakładce Transakcje:
          <ul>{issues.map((i, k) => <li key={k}>{i.symbol ?? 'bez symbolu'} <span className="muted">({i.label})</span>: {i.kind}{i.note && ` (${i.note})`}, {zl(i.amount)}</li>)}</ul></div>}
        {dv.length > 0 && <div className="scroll"><table className="t small collapse"><thead><tr>{dvSort.th('symbol', 'Symbol')}{dvSort.th('brutto', 'Brutto')}{dvSort.th('pobrany', 'Pobrany')}<th>Źródło</th>{dvSort.th('doplata', 'Dopłata')}</tr></thead>
          <tbody>{dvSort.rows.map(d => <ExpandRow key={d.account + d.symbol} name={symLabel(d.symbol)} summary={<>netto {zl(d.gross - d.wht)}</>}><td data-label="Brutto">{n2(d.gross)}</td><td data-label="Pobrany">{n2(d.wht)}</td>
            <td data-label="Źródło">{d.symbol === '?' ? '—' : <select aria-label={`Źródło dywidendy ${symLabel(d.symbol)}`} value={divSource[d.symbol] ?? ''} onChange={e => setSource(d.symbol, e.target.value)}>
              <option value="">{d.source === null ? (d.basis === 'brak danych' ? 'do potwierdzenia' : `do potwierdzenia (${d.basis})`) : `${d.source === 'PL' ? 'Polska' : 'zagranica'} – propozycja (${d.basis})`}</option>
              <option value="PL">Polska</option><option value="zagranica">zagranica</option></select>}</td>
            <td data-label="Dopłata">{d.due === null ? '?' : n2(d.due)}</td></ExpandRow>)}</tbody></table></div>}
        <p className="small muted">Źródło dywidendy nie wynika z waluty wypłaty: broker może wypłacić zagraniczną dywidendę w zł. Propozycję możesz zmienić; wybór dotyczy symbolu we wszystkich latach.
          Dopłata = 19% kwoty brutto minus podatek pobrany, liczone osobno dla każdej wypłaty (dzień, walor, rachunek) – nadwyżka podatku z jednej wypłaty nie obniża dopłaty od innej, więc suma w wierszu może być wyższa niż 19% brutto minus „Pobrany”. Podatek zaksięgowany w styczniu od grudniowej dywidendy należy do roku dywidendy. Nie sprawdzam limitu odliczenia z umowy o unikaniu podwójnego opodatkowania.</p></div>}
      <button onClick={() => downloadWithFees(`pit38_${y}_sprzedaze.csv`, csvFile(['data', 'rachunek', 'symbol', 'ilosc', 'przychod_pln', 'koszt_pln', 'dochod_pln', 'sztuk_bez_zakupu', 'uwagi', 'dzien_rozrachunku', 'kurs_nbp'],
        // #160: sprzedaż bez zakupu w historii – koszt i dochód puste (nieznane), z liczbą sztuk bez zakupu i wyjaśnieniem
        sales.map(s => [isoDate(s.date), m.engine.label(s.account), s.symbol, s.quantity, n2csv(s.revenue), s.missing ? '' : n2csv(s.cost), s.missing ? '' : n2csv(s.income), s.missing ?? '',
          s.missing ? `koszt nieznany: brak zakupu ${s.missing} szt. w historii; znany koszt pozostałych sztuk i prowizji ${n2csv(s.cost)}` : '',
          s.settle ?? '', s.currency.toUpperCase() === 'PLN' ? '' : `${String(s.rate).replace('.', ',')}${s.rateOpen ? ' (wstępny)' : ''}`])), 'text/csv')}>Pobierz zestawienie CSV</button>
    </>
  )
}
