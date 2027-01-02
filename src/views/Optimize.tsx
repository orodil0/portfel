import { symLabel } from '../core/assetId'
import { useEffect, useState } from 'react'
import { type Model } from '../model'
import { zl, zlSigned, qty, date, sign } from '../fmt'
import { useYear } from './shared'
import { localDay } from '../core/day'
import { yearEndHint } from '../ui/SettleEdge'

/* ------------------------------------------------------------------ optymalizacja */
export function Optimize({ m }: { m: Model }) {
  const YEAR = useYear()
  const p = m.engine.pit38(YEAR)
  const taxed = m.holdings.filter(h => h.wrapper === 'Zwykły' && h.gain !== null && !h.fromReport).sort((a, b) => a.gain! - b.gain!)
  const losses = taxed.filter(h => h.gain! < 0)
  // 14: ta sama funkcja silnika co kafelek podatku na pulpicie – różnica dwóch wyliczeń PIT-38, nie 19% z kwoty strat
  // jeden dzień (dzień użytkownika) dla oszczędności, wskazówki końca roku i symulatora – po północy wszystkie trzy wskazują ten sam rok
  const today = localDay()
  const hv = m.engine.harvest(YEAR, m.holdings, today)
  const [picked, setSel] = useState('')
  // sprzedaż na IKE/IKZE/OKI nie wchodzi do PIT-38 – symulator obejmuje tylko pozycje na rachunkach zwykłych
  const sellable = m.holdings.filter(h => h.wrapper === 'Zwykły')
  // wybór trzymamy po rachunku i symbolu, nie po numerze na liście: lista może się skrócić, gdy widok jest otwarty (np. zmiana rodzaju rachunku w drugiej karcie)
  const idOf = (x: { account: string; symbol: string }) => `${x.account}|${x.symbol}`
  const h = sellable.find(x => idOf(x) === picked) ?? sellable[0]
  const sel = h ? idOf(h) : ''
  const [q, setQ] = useState<number | ''>('')
  const [price, setPrice] = useState<number | ''>('')
  // #165: przeglądarka przy błędnym zapisie (np. „1e999”, „1e”) oddaje pusty tekst – odróżniamy go od pustego pola przez validity.badInput
  const [qBad, setQBad] = useState(false)
  const [pBad, setPBad] = useState(false)
  useEffect(() => { setSel(sel); setQ(h?.quantity ?? ''); setPrice(h?.price ?? ''); setQBad(false); setPBad(false) }, [sel])
  // #74: pozycja znana tylko z raportu nie ma partii zakupu – zamiast „brakuje sztuk w rejestrze” wyjaśniamy to przed symulacją
  const reportOnly = !!h?.fromReport
  // #165: błędna ilość lub cena = komunikat przy polu i żadnych kwot; cena 0 jest jawnie dozwolona (sprzedaż za zero), puste pole to brak ceny
  const qErr = qBad ? 'To nie jest poprawna liczba.' : q === '' ? null : !Number.isFinite(q) || q <= 0 ? 'Ilość musi być większa od zera.' : null
  const pErr = pBad ? 'To nie jest poprawna liczba.' : price === '' ? null : !Number.isFinite(price) || price < 0 ? 'Cena nie może być ujemna.' : null
  const sim = h && !reportOnly && q !== '' && price !== '' && !qErr && !pErr ? m.engine.simulateSale(h.account, h.symbol, +q, +price, h.priceCurrency ?? 'PLN', today, today) : null
  return (
    <>
      <div className="card"><p><b>{YEAR}:</b> dochód ze zbycia {p.uncosted > 0 && '≤ '}{zl(p.income)}, podatek {p.uncosted > 0 && '≤ '}{zl(p.taxTotal)}.</p>
        {p.uncosted > 0 && <p className="small warn">Kwoty są niepełne: {p.uncosted === 1 ? 'jedna sprzedaż nie ma' : `${p.uncosted} sprzedaże nie mają`} zakupu w historii, więc koszt jest nieznany, a dochód i oszczędność mogą być zawyżone. Szczegóły i sposób uzupełnienia: Podatki › PIT-38.</p>}
        <div className="kpis">
          <div className="kpi"><span>Straty do realizacji</span><b className="neg">{zl(losses.reduce((s, h) => s + h.gain!, 0))}</b></div>
          <div className="kpi hl" data-harvest><span>Maks. oszczędność</span><b>{zl(hv.saving)}</b><span className="muted small">podatek {YEAR}: {zl(hv.taxBefore)} → {zl(hv.taxAfter)}</span></div>
        </div>
        {hv.later.count > 0 && <p className="small warn" data-harvest-later>{hv.later.count === 1 ? 'Strata jednej pozycji' : `Straty ${hv.later.count} pozycji`} ({zl(-hv.later.losses)}) nie {hv.later.count === 1 ? 'obniży' : 'obniżą'} już podatku za {YEAR} r.: sprzedaż dzisiaj rozliczy się w {YEAR + 1} r. i tam będzie policzona. Oszczędność powyżej {hv.count > 0 ? 'obejmuje tylko pozostałe pozycje' : 'wynosi więc 0 zł'}.</p>}
        {hv.unpriced > 0 && <p className="small warn" data-harvest-unpriced>Pominięto: {hv.unpriced} {hv.unpriced === 1 ? 'pozycja' : 'pozycji'} bez ceny – bez wyceny nie wiadomo, czy to zysk, czy strata.</p>}
        {today > `${YEAR}-12-15` && today <= `${YEAR}-12-31` && <p className="small warn" data-year-end>{yearEndHint(YEAR, sellable)}</p>}
        <p className="small muted">Realizacja straty przed końcem roku obniża podatek do wysokości tegorocznego dochodu. W Polsce nie ma reguły wash-sale – można sprzedać i odkupić
          (uwaga na prowizje i spread). Wycena po bieżących kursach; przy braku kursu NBP pokazuję, jakiego użyto.</p></div>
      <div className="card"><h3>Pozycje na rachunkach zwykłych</h3>
        <div className="list">{taxed.map(x => (
          <div key={x.account + x.symbol} className="row"><div><b>{symLabel(x.symbol)}</b><div className="muted small">{x.label} · od {date(x.firstLot)}</div></div>
            <div className="right"><b className={sign(x.gain)}>{zl(x.gain)}</b><div className="small muted">podatek {zl(x.gain! * 0.19)}</div></div></div>))}</div></div>
      <div className="card"><h3>Co jeśli sprzedam?</h3>
        {!h ? <p className="small muted" data-sim-none>Nie masz pozycji na rachunkach zwykłych. Sprzedaż na IKE, IKZE i OKI nie wchodzi do PIT-38, więc nie ma tu czego liczyć.</p> : <>
          <label>Pozycja<select value={sel} onChange={e => setSel(e.target.value)}>
            {sellable.map(x => <option key={idOf(x)} value={idOf(x)}>{symLabel(x.symbol)} – {x.label} ({qty(x.quantity)})</option>)}</select></label>
          <div className="two">
            <label>Ilość<input key={'q' + sel} type="number" inputMode="decimal" onInput={e => setQBad(e.currentTarget.validity.badInput)} value={q} max={h?.quantity} aria-invalid={!!qErr} aria-describedby={qErr ? 'sym-q-err' : undefined} onChange={e => setQ(e.target.value === '' ? '' : +e.target.value)} />{qErr && <span id="sym-q-err" className="small neg" role="alert">{qErr}</span>}</label>
            <label>Cena ({h?.priceCurrency ?? '?'})<input key={'p' + sel} type="number" inputMode="decimal" onInput={e => setPBad(e.currentTarget.validity.badInput)} value={price} aria-invalid={!!pErr} aria-describedby={pErr ? 'sym-p-err' : undefined} onChange={e => setPrice(e.target.value === '' ? '' : +e.target.value)} />{pErr && <span id="sym-p-err" className="small neg" role="alert">{pErr}</span>}</label>
          </div>
          {price === 0 && !pErr && <p className="small muted">Cena 0 oznacza sprzedaż za zero (np. wygaśnięcie papieru albo darowiznę) – przychód 0, strata w wysokości kosztu. Puste pole to brak ceny i wtedy nic nie liczę.</p>}
          {reportOnly && h && <div className="held small" id="symulacja-raport">
            <p><b>Tej pozycji nie da się zasymulować.</b> „{symLabel(h.symbol)}” na rachunku {h.label} jest znana tylko z raportu stanu z {date(h.fromReport!)}. Aplikacja nie ma historii jej zakupu, więc nie zna dat ani kosztu partii, od których zależą dochód i podatek.</p>
            <p className="muted">Żeby policzyć sprzedaż, zaimportuj historię operacji tego rachunku albo dopisz zakup w zakładce Transakcje (data, liczba sztuk, cena, prowizja).</p>
          </div>}
          {sim && <div className="kpis">
            <div className="kpi"><span>Przychód</span><b>{sim.short > 1e-9 ? '—' : zl(sim.revenue)}</b></div>
            <div className="kpi"><span>Dochód</span><b className={sim.short > 1e-9 ? '' : sign(sim.gain)}>{sim.short > 1e-9 ? '—' : zl(sim.gain)}</b></div>
            <div className="kpi" data-sim-before><span>Podatek {sim.year} przed</span><b>{zl(sim.taxBefore)}</b></div>
            <div className="kpi" data-sim-after><span>Podatek {sim.year} po</span><b>{sim.short > 1e-9 ? '—' : zl(sim.taxAfter)}</b></div>
            <div className="kpi hl" data-sim-delta><span>Zmiana podatku</span>{sim.short > 1e-9 ? <b>nie do policzenia</b> : <b className={sim.taxDelta > 0 ? 'neg' : 'pos'}>{zlSigned(sim.taxDelta)}</b>}</div>
          </div>}
          {sim?.settles && <p className="small warn" data-sim-settles>Sprzedaż dzisiaj rozliczy się dopiero {date(sim.settles)}, więc należy do {sim.year} r. – tak jak w PIT-8C. Wyliczenie powyżej dotyczy podatku za {sim.year} r.; podatku za {+sim.settles.slice(0, 4) - 1} r. ta sprzedaż nie zmieni.</p>}
          {sim && sim.short <= 1e-9 && sim.fx.source !== 'pln' && sim.fx.source !== 'nbp' && <p className="small warn" id="symulacja-kurs">Szacunek: {sim.fx.source === 'fallback'
            ? `brak kursu NBP ${sim.fx.currency}, użyto kursu zapasowego ${sim.fx.rate.toLocaleString('pl-PL', { maximumFractionDigits: 4 })} z ustawień (Dane i ustawienia)`
            : `brak kursu NBP ${sim.fx.currency} z ostatniego dnia, użyto najbliższego znanego z ${date(sim.fx.day!)}: ${sim.fx.rate.toLocaleString('pl-PL', { maximumFractionDigits: 4 })}`}. Przychód, dochód i zmiana podatku są przybliżone.</p>}
          {sim && sim.short <= 1e-9 && sim.fx.source === 'nbp' && sim.fx.currency !== 'PLN' && <p className={sim.fx.open ? 'small warn' : 'small muted'} data-sim-rate>Kurs {sim.fx.currency}: tabela NBP z {date(sim.fx.day!)} ({sim.fx.rate.toLocaleString('pl-PL', { maximumFractionDigits: 4 })}).{sim.fx.open && ` Szacunek: to kurs wstępny, ostatni znany. Właściwy będzie z dnia roboczego przed rozrachunkiem (${date(sim.settle)}), więc przychód, dochód i zmiana podatku mogą się jeszcze zmienić – tak samo jak po zapisaniu tej sprzedaży.`}</p>}
          {sim && sim.short > 1e-9 && <p className="small warn">Brakuje {qty(sim.short)} szt. w rejestrze, więc przychodu, dochodu i zmiany podatku nie pokazuję (byłyby zaniżone) – uzupełnij historię.</p>}
          {sim && sim.used.length > 0 && <p className="small muted">Partie zakupu (FIFO): {sim.used.map(u => `${qty(u.qty)} z ${date(u.date)}`).join(', ')}</p>}
        </>}
      </div>
    </>
  )
}
