import { ExpandRow } from '../ui/ExpandRow'
import { UncheckedNote } from '../ui/Unchecked'
import { symLabel } from '../core/assetId'
import { useEffect, useState } from 'react'
import { validPitRate } from '../core/backup'
import { CommitNumber } from '../ui/CommitNumber'
import { getMeta, setMeta, setMetaEntry } from '../db'
import { useSort } from '../ui/sort'
import { useLive, type Model } from '../model'
import { type Wrapper } from '../core/types'
import { zl, zlSigned, sign, date } from '../fmt'
import { contributions, paidKey, savings, type ManualPaid, OKI, PIT_RATES, SOURCES, VERIFIED, LIMITS, IKZE_EXIT, okiKind, okiTax, okiRate, simulate, allocate, limitFor, wrapperFlows, RETIRE_YEARS, type FlowMark, type FlowMarks, type OkiKind, paidDetail } from '../core/wrappers'
import { useViewYear, useYear } from './shared'

/* ------------------------------------------------------------------ opakowania */
/** Oszczędność z opakowań rok po roku – osobny komponent, bo sortowanie ma własny stan. */
function SavingsYears({ years }: { years: ReturnType<typeof savings>['years'] }) {
  const svSort = useSort([...years].reverse(), { rok: r => r.year, sprzedaze: r => r.sales, dochod: r => r.income, ikze: r => r.ikzeRefund, razem: r => r.total })
  return (<div className="scroll"><table className="t small"><thead><tr>{svSort.th('rok', 'Rok')}{svSort.th('sprzedaze', 'Sprzedaże')}{svSort.th('dochod', 'Dywidendy PL i odsetki')}{svSort.th('ikze', 'Zwrot IKZE')}{svSort.th('razem', 'Razem')}</tr></thead>
          <tbody>{svSort.rows.map(r => <tr key={r.year}><td>{r.year}</td><td>{zl(r.sales)}</td><td>{zl(r.income)}</td><td>{zl(r.ikzeRefund)}</td><td><b>{zl(r.total)}</b></td></tr>)}</tbody></table></div>)
}

export function Wrappers({ m }: { m: Model }) {
  const jdg = useLive(() => getMeta('jdg', false))
  const pitRate = useLive(() => getMeta<number>('pitRate', 0.19))
  const [edit, setEdit] = useState<Record<string, string>>({})
  // zaczęty wpis kwoty trzyma rok, dla którego jest wpisywany (#326)
  const { now, year: y, setYear: setY } = useViewYear(Object.values(edit).some(v => v.trim() !== ''))
  const years = [...new Set([now, now + 1, y, ...Object.keys(LIMITS).map(Number)])].filter(x => LIMITS[x] || x === y).sort((a, b) => b - a)
  const [fieldErr, setFieldErr] = useState<string | null>(null)
  const manual = useLive(() => getMeta<ManualPaid>('wrapperPaid', {}))
  const marks = useLive(() => getMeta<FlowMarks>('wrapperFlows', {})) // A14
  const retire = useLive(() => getMeta<number>('retireYears', RETIRE_YEARS)) // A06
  const refRate = useLive(() => getMeta<number>('okiRefRate', OKI.refRate)) // A17
  if (jdg === undefined || pitRate === undefined || manual === undefined || marks === undefined || retire === undefined || refRate === undefined) return null
  const setMark = (key: string, v: string) => setMetaEntry('wrapperFlows', key, (v as FlowMark) || undefined)
  const flows = (['IKE', 'IKZE'] as const).flatMap(w => wrapperFlows(m.engine, w, y, marks).map(f => ({ ...f, wrapper: w })))
  /** #195: co zmieni wybór „do potwierdzenia” przy przelewie z decyzją – liczone tą samą funkcją co limit i odliczenie. */
  const preview = (w: Wrapper, key: string) => {
    const rest = { ...marks }; delete rest[key]
    const a = paidDetail(m.engine, w, y, marks), b = paidDetail(m.engine, w, y, rest)
    const line = (label: string, from: number, to: number) => `${label}: ${Math.abs(to - from) < 0.005 ? `bez zmian (${zl(from)})` : `${zl(from)} → ${zl(to)}`}`
    const own = manual[paidKey(w, y)] !== undefined
    return [line('wykorzystanie limitu z historii', a.used, b.used), line('do potwierdzenia', a.pendingAmount, b.pendingAmount), ...(w === 'IKZE' ? [line('podstawa odliczenia IKZE', a.deductible, b.deductible)] : [])].join(' · ')
      + (own ? '. W limicie i zwrocie z IKZE obowiązuje wpisana przez Ciebie kwota, więc tam nic się nie zmieni.' : '.')
  }
  const wrapped = [...m.accounts.values()].filter(a => a.wrapper !== 'Zwykły')
  // 15: OKI istnieje od 2027 r. – wcześniejsze lata nie mają wiersza
  const rows = contributions(m.engine, y, jdg, manual, marks).filter(r => r.wrapper !== 'OKI' || y >= OKI.from)
  const sv = savings(m.engine, m.hypo, pitRate, m.holdings, manual, !!jdg, marks)
  const noLimit = sv.years.filter(r => r.noLimit).map(r => r.year)
  const savePaid = async (w: Wrapper, v: string | null) => {
    const k = paidKey(w, y)
    let paid: number | undefined
    if (v !== null && v.trim() !== '') { const x = +v.replace(',', '.').replace(/\s/g, ''); if (!isFinite(x) || x < 0) return; paid = Math.round(x * 100) / 100 }
    await setMetaEntry('wrapperPaid', k, paid); setEdit({ ...edit, [k]: '' })
  }
  const okiValue = m.holdings.filter(h => h.wrapper === 'OKI').reduce((s, h) => s + (h.value ?? 0), 0)
  return (
    <>
      {wrapped.length === 0 && <div className="card warn small">Żaden rachunek nie jest oznaczony jako IKE, IKZE ani OKI. Ustaw typ rachunku w Dane i ustawienia › Rachunki.</div>}
      <div className="card" id="limity"><h3>Limity wpłat</h3>
        <div className="row"><span>Rok</span><select value={y} onChange={e => setY(+e.target.value)}>{years.map(x => <option key={x}>{x}</option>)}</select></div>
        {!LIMITS[y] && <p className="small warn" data-limit-missing>Limitów wpłat na {y} r. aplikacja jeszcze nie zna – pokazuję same wpłaty.</p>}
        <div className="scroll"><table className="t collapse" data-limits><thead><tr><th>Typ rachunku</th><th>Limit</th><th>Wpłacono</th><th>Zostało albo nadwyżka</th><th>Źródło kwoty</th><th>Wpłaty w {y} wpisane przez Ciebie</th></tr></thead>
          <tbody>{rows.map(r => { const k = paidKey(r.wrapper, y), noCap = r.wrapper === 'OKI'; return <ExpandRow key={r.wrapper} name={r.wrapper} summary={<>{r.limit === null ? `wpłacono ${zl(r.paid)}` : r.over > 0 ? <span className="neg">nadwyżka {zl(r.over)}</span> : `zostało ${zl(r.left)}`}{r.pending > 0 && <span className="warn" data-pending-sum={r.wrapper}> · do potwierdzenia ({r.pending})</span>}{r.limit ? <progress max={r.limit} value={Math.min(r.paid, r.limit)} aria-label={`Wykorzystanie limitu ${r.wrapper}`} /> : null}</>}>
            <td data-label="Limit" data-limit={r.wrapper}>{r.limit === null ? (noCap ? 'bez limitu wpłat' : 'limit nieznany') : zl(r.limit)}</td>
            <td data-label="Wpłacono" data-paid={r.wrapper}>{zl(r.paid)}{r.pending > 0 && <div className="small warn" data-pending={r.wrapper}>do potwierdzenia ({r.pending}): przelew {zl(r.pendingAmount)}</div>}</td>
            <td data-label="Zostało albo nadwyżka" className={r.over > 0 ? 'neg' : ''}>{r.limit === null ? '—' : r.over > 0 ? `nadwyżka ${zl(r.over)}` : zl(r.left)}</td>
            <td data-label="Źródło kwoty" data-source={r.wrapper}>{r.manual !== undefined ? <>wpisane ręcznie · z historii {zl(r.imported)} · <button className="small" onClick={() => savePaid(r.wrapper, null)} title="Usuwa kwotę wpisaną ręcznie; limit i zwrot z IKZE znów liczę z operacji „Wpłata”">Przywróć z historii</button></> : 'z historii operacji'}</td>
            <td data-label={`Wpłaty w ${y} wpisane przez Ciebie`}><input inputMode="decimal" aria-label={`Wpłaty ${r.wrapper} ${y}`} placeholder={r.manual !== undefined ? String(r.manual) : 'kwota w zł'} value={edit[k] ?? ''}
              onChange={e => setEdit({ ...edit, [k]: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') savePaid(r.wrapper, edit[k] ?? '') }} style={{ width: 110 }} />
              <button className="small" disabled={!(edit[k] ?? '').trim()} onClick={() => savePaid(r.wrapper, edit[k] ?? '')}>Zapisz</button>
              <div className="small muted">zastąpi kwotę z historii – tylko w limicie i zwrocie z IKZE</div></td></ExpandRow> })}</tbody></table></div>
        <ul className="small muted" data-entry-effects>
          <li><b>Wpłata</b> (operacja w Historii): zmienia saldo, wynik i limit.</li>
          <li><b>Kwota wpisana w limitach</b>: zmienia tylko limit i zwrot z IKZE – salda ani wyniku nie rusza.</li>
          <li><b>Wpłaty na rachunki bez historii</b> (Analizy): zmieniają tylko wynik – limitu ani salda nie ruszają.</li>
        </ul>
        {flows.length > 0 && <div className="small" id="przelewy-ike" style={{ marginTop: 8 }}><b>Przelewy przychodzące i wypłaty na IKE/IKZE w {y} r.</b>
          <div className="scroll"><table className="t small stack"><thead><tr><th className="l">Data</th><th className="l">Rachunek</th><th className="l">Operacja</th><th className="r">Kwota</th><th className="l">Jak liczyć do limitu</th></tr></thead>
            <tbody>{flows.map(f => <tr key={f.key} data-flow={f.key}><td className="l" data-label="Data">{date(f.date)}</td><td className="l" data-label="Rachunek">{f.label} <span className="muted">({f.wrapper})</span></td><td className="l" data-label="Operacja">{f.kind === 'przelew' ? 'przelew przychodzący' : 'wypłata'}</td><td className="r" data-label="Kwota">{zl(f.pln)}</td>
              <td className="l" data-label="Jak liczyć do limitu">{f.kind === 'przelew'
                ? <><select aria-label={`Przelew z ${date(f.date)} na ${f.label}`} value={f.mark ?? ''} onChange={e => setMark(f.key, e.target.value)}><option value="">do potwierdzenia (liczę do limitu)</option><option value="wpłata">wpłata – wlicza się do limitu</option><option value="przeniesienie">przeniesienie z innej instytucji – nie wlicza się</option></select>{f.pair && <div className="small warn" data-flow-pair={f.key}>Możliwa druga strona: wypływ {zl(f.pair.pln)} z „{f.pair.label}” z {date(f.pair.date)}. Liczę według Twojej decyzji. Jeśli to przelew między Twoimi rachunkami {f.wrapper}, wybierz „do potwierdzenia” – przelew połączy się z tym wypływem i nie wejdzie do limitu.{f.pair.lost.length > 0 && ` Uwaga: bez pary zostanie wtedy ${f.pair.lost.map(o => `wpływ ${zl(o.pln)} na „${o.label}” z ${date(o.date)}`).join('; ')} – trzeba go będzie potwierdzić.`}<div data-flow-preview={f.key}>Po tej zmianie w {y} r.: {preview(f.wrapper, f.key)}</div></div>}</>
                : <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" style={{ flex: 'none' }} aria-label={`Zwrot nadpłaty: wypłata z ${date(f.date)}`} checked={f.mark === 'zwrot nadpłaty'} onChange={e => setMark(f.key, e.target.checked ? 'zwrot nadpłaty' : '')} />zwrot nadpłaty (obniża wykorzystanie limitu)</label>}</td></tr>)}</tbody></table></div>
          <p className="muted" style={{ margin: '4px 0 0' }}>Przelew bez decyzji liczę do wykorzystania limitu (ostrożnie), ale nie do odliczenia z IKZE. Przelew między dwoma rachunkami tego samego opakowania nie jest wpłatą i tu go nie ma. Przelew z Twoją decyzją zostaje na liście także wtedy, gdy później pojawi się podobny wypływ.</p></div>}
        {rows.some(r => r.over > 0) && <p className="small warn">Nadwyżkę ponad limit instytucja powinna zwrócić. Sprawdź, czy któraś wpłata nie była przeniesieniem z innej instytucji.</p>}
        {y >= OKI.from && <p className="small">OKI nie ma limitu wpłat. Zwolnienie obejmuje średnią roczną wartość do {zl(OKI.exemptAvg)} (w tym {zl(OKI.safeAvg)} w lokatach i obligacjach oszczędnościowych).
          Obecna wartość OKI: {zl(okiValue)}. Ponad limit podatek {ratePct(okiRate(y, refRate))} wartości rocznie{y > OKI.from ? ` (19% stopy referencyjnej NBP ${ratePct(refRate)} z ustawień, nie mniej niż 0,1%)` : ''}.</p>}
        <p className="small muted">Wpłaty = operacje „Wpłata” na rachunkach oznaczonych jako dane opakowanie (bez bilansu otwarcia). Przelew przychodzący na IKE lub IKZE wymaga decyzji: wpłata albo przeniesienie z innej instytucji. Gdy historia nie jest zaimportowana albo jest niepełna, wpisz łączną kwotę wpłat w roku – zastąpi tę z historii (także w zwrocie podatku z IKZE). Wypłata nie przywraca limitu, chyba że oznaczysz ją jako zwrot nadpłaty.</p>
      </div>
      <div className="card" data-effect><h3>Efekt dotychczasowych zdarzeń</h3>
        <p className="small muted">To, co już się wydarzyło: sprzedaże, dywidendy, odsetki i wpłaty z historii. Nie zależy od dzisiejszych cen.</p>
        <div className="kpis">
          <div className="kpi"><span>Podatek niezapłacony od sprzedaży, dywidend i odsetek</span><b>{zl(sv.realized)}</b></div>
          <div className="kpi"><span title="Najwyżej tyle, przy wystarczającym dochodzie do odliczenia; tylko od wpłat do rocznego limitu">Zwrot podatku z wpłat na IKZE (maks.)</span><b>{zl(sv.ikzeRefund)}</b></div>
          <div className="kpi hl" data-effect-total><span>Razem dotychczas (suma lat z tabeli)</span><b className={sign(sv.realized + sv.ikzeRefund)}>{zl(sv.realized + sv.ikzeRefund)}</b></div>
        </div>
        {sv.years.length > 0 && <SavingsYears years={sv.years} />}
        <p className="small muted">Porównanie z sytuacją, w której te same transakcje byłyby na zwykłym rachunku: FIFO, kursy NBP, 19%.
          Zwrot z IKZE liczony po Twojej stawce podatku (niżej), tylko od wpłat do rocznego limitu i przy założeniu, że masz dochód do odliczenia – to górna granica, nie pewna kwota.
          {sv.years.some(r => r.ikzePaid > r.ikzeDeductible + 0.005) && <b> Wpłaty ponad limit ({sv.years.filter(r => r.ikzePaid > r.ikzeDeductible + 0.005).map(r => r.year).join(', ')}) nie dają odliczenia.</b>}
          {noLimit.map(x => <b key={x} data-no-limit={x}> Brak limitu dla roku {x} – zwrotu z IKZE za ten rok nie liczę.</b>)}
          {' '}Limit ({jdg ? 'dla działalności' : 'zwykły'}) stosuję do wszystkich lat według obecnego ustawienia. Szacunek, nie doradztwo podatkowe.</p>
      </div>
      <div className="card" data-simulation><h3>Symulacja przy obecnych cenach</h3>
        <p className="small muted">To, co by się stało, gdybyś dziś sprzedał i wypłacił wszystko. Zmienia się z każdą zmianą cen; nie sumuję tego z efektem powyżej.</p>
        <div className="kpis">
          <div className="kpi" data-unrealized><span title="19% od zysku netto pozycji z wyceną, osobno dla IKE i dla OKI; strata na jednym nie obniża podatku na drugim">Podatek od obecnych zysków, gdyby sprzedać wszystko dziś na zwykłym rachunku (IKE i OKI)</span><b>{zl(sv.unrealized)}</b>{sv.unpriced > 0 && <span className="small muted" data-unpriced> bez wyceny: {sv.unpriced}</span>}<UncheckedNote show={m.holdings.some(h => h.costUnchecked && (h.wrapper === 'IKE' || h.wrapper === 'OKI'))} /></div>
          <div className="kpi" data-ikze-exit><span>Podatek {IKZE_EXIT * 100}% przy wypłacie z IKZE po 65. roku życia</span><b className={sign(-sv.ikzeExit)}>{zl(-sv.ikzeExit)}</b></div>
        </div>
        <p className="small muted">Podatek od zysków liczony od zysku netto rachunku, nie mniej niż 0; pozycje bez ceny pominięte. Wartości według bieżących cen.</p>
      </div>
      <div className="card" id="ustawienia-ike"><h3>Twoje ustawienia i założenia</h3>
        <p className="small muted">Obowiązują w kalkulatorach poniżej, w zwrocie z IKZE i w limitach.</p>
        <div className="row"><span>Prowadzę działalność (wyższy limit IKZE)</span><input type="checkbox" checked={jdg} onChange={e => setMeta('jdg', e.target.checked)} /></div>
        <div className="row"><span>Moja stawka podatku (zwrot z IKZE)</span>
          <select value={PIT_RATES.some(([, r]) => r === pitRate) ? pitRate : 'inna'} onChange={e => e.target.value !== 'inna' && setMeta('pitRate', +e.target.value)}>
            {PIT_RATES.map(([l, r]) => <option key={l} value={r}>{l}</option>)}<option value="inna">Inna stawka…</option></select></div>
        <div className="row"><span>Stawka w % (możesz wpisać własną)</span>
          <CommitNumber inputMode="decimal" min={0} max={100} step={0.5} data-pit-rate value={validPitRate(pitRate) ? +(pitRate * 100).toFixed(2) : undefined} shown={v => `${String(v).replace('.', ',')}%`}
            valid={v => validPitRate(v / 100)} onCommit={v => v !== null && setMeta('pitRate', v / 100)} onReject={e => setFieldErr(e && `Stawka podatku musi być w zakresie 0–100% – nie zapisano „${e.typed}”, zostaje ${e.kept}.`)} /></div>
        {!validPitRate(pitRate) && <p className="small warn" data-pit-rate-stale>Zapisana wcześniej stawka jest spoza zakresu 0–100%. Wybierz albo wpisz poprawną stawkę.</p>}
        <div className="row"><span>Lata do emerytury (kalkulator i kolejność wpłat)</span>
          <CommitNumber inputMode="numeric" min={1} max={60} step={1} aria-label="Lata do emerytury" data-retire-years value={retire} shown={v => `${v}`}
            valid={v => Number.isInteger(v) && v >= 1 && v <= 60} onCommit={v => v !== null && setMeta('retireYears', v)} onReject={e => setFieldErr(e && `Lata do emerytury to liczba całkowita od 1 do 60 – nie zapisano „${e.typed}”, zostaje ${e.kept}.`)} /></div>
        <div className="row"><span>Stopa referencyjna NBP w % (podatek OKI od 2028 r.)</span>
          <CommitNumber inputMode="decimal" min={0} max={30} step={0.25} aria-label="Stopa referencyjna NBP w procentach" data-ref-rate value={+(refRate * 100).toFixed(4)} shown={v => `${String(v).replace('.', ',')}%`}
            valid={v => v >= 0 && v <= 30} onCommit={v => v !== null && setMeta('okiRefRate', Math.round(v * 1e4) / 1e6)} onReject={e => setFieldErr(e && `Stopa referencyjna musi być w zakresie 0–30% – nie zapisano „${e.typed}”, zostaje ${e.kept}.`)} /></div>
        {fieldErr && <p className="small warn" role="alert" data-setting-error>{fieldErr}</p>}
        <p className="small muted" data-oki-rate>Podatek OKI od wartości ponad limit: {ratePct(OKI.firstRate)} w {OKI.from} r., od 2028 r. 19% stopy referencyjnej NBP z 31 października poprzedniego roku, nie mniej niż {ratePct(OKI.minRate)}. Przy stopie {ratePct(refRate)} to {ratePct(okiRate(OKI.from + 1, refRate))} rocznie. Domyślna stopa {ratePct(OKI.refRate)} sprawdzona {date(OKI.refVerified)} – zmień ją, gdy NBP zmieni stopy.</p>
        <p className="small muted">Na ryczałcie wpłatę na IKZE odliczasz od przychodu, więc zwrot to stawka ryczałtu. Na skali liczy się Twój najwyższy próg.</p>
      </div>
      <Calculator m={m} pitRate={pitRate} jdg={!!jdg} retire={retire} refRate={refRate} okiValue={okiValue} />
      <Allocator m={m} jdg={jdg} pitRate={pitRate} retire={retire} marks={marks} />
      <OkiCard m={m} refRate={refRate} />
      <div className="card small muted">Limity i stawki zweryfikowane {VERIFIED}. Źródła: {SOURCES.map(([t, u], i) => <span key={u}>{i > 0 && ', '}<a href={u} target="_blank" rel="noreferrer">{t}</a></span>)}.</div>
    </>
  )
}

const OKI_KINDS: [OkiKind, string][] = [['inwestycyjne', 'Kwalifikowane'], ['bezpieczne', 'Część bezpieczna'], ['niekwalifikowane', 'Niekwalifikowane']]
function useOkiOverrides() { return useLive(() => getMeta<Record<string, OkiKind>>('okiOverrides', {})) ?? {} }

/** Stawka lub stopa w procentach bez zbędnych zer, np. 0,7125%. */
const ratePct = (x: number) => String(+(x * 100).toFixed(4)).replace('.', ',') + '%'

function Calculator({ m, pitRate, jdg, retire, refRate, okiValue }: { m: Model; pitRate: number; jdg: boolean; retire: number; refRate: number; okiValue: number }) {
  const ov = useOkiOverrides()
  const now = useYear()
  const taxed = m.holdings.filter(h => h.wrapper === 'Zwykły' && h.value !== null && !h.fromReport)
  const [src, setSrc] = useState(-1)
  const [amount, setAmount] = useState(10000), [yearly, setYearly] = useState(0)
  // A06: horyzont wspólny z kolejnością wpłat – ustawienie „lata do emerytury”
  const years = retire, setYears = (v: number) => { const x = Math.round(v); if (x >= 1 && x <= 60) void setMeta('retireYears', x) }
  const [ret, setRet] = useState(6), [div, setDiv] = useState(0), [qual, setQual] = useState(false)
  // A17: obecna wartość OKI zajmuje limit 100 tys. zł; domyślnie suma bieżących pozycji OKI, do zmiany w polu
  const [okiOwn, setOkiOwn] = useState<number | null>(null), okiNow = okiOwn ?? Math.round(okiValue * 100) / 100
  const h = src >= 0 ? taxed[src] : null
  useEffect(() => { if (h) { setAmount(Math.round(h.value!)); setQual(okiKind(h, ov[h.symbol]) !== 'niekwalifikowane') } }, [src])
  const exitTaxNow = h ? 0.19 * Math.max(0, h.gain ?? 0) * (amount / (h.value || 1)) : 0
  const rows = simulate({ amount, yearly, years, ret: ret / 100, div: div / 100, pitRate, okiQualified: qual, exitTaxNow, okiNow, refRate, startYear: Math.max(now, OKI.from) })
  const z = rows.find(r => r.wrapper === 'Zwykły')!.net
  const num = (v: number, set: (x: number) => void, step = 1) => <input type="number" inputMode="decimal" step={step} value={v} onChange={e => set(e.target.value === '' ? 0 : +e.target.value)} />
  const over = (['IKE', 'IKZE'] as const).filter(w => amount > (limitFor(w, now, jdg) ?? Infinity))
  return (
    <div className="card"><h3>Co jeśli zainwestuję w opakowaniu?</h3>
      <label>Skąd pieniądze<select value={src} onChange={e => setSrc(+e.target.value)}>
        <option value={-1}>Nowa kwota</option>
        {taxed.map((x, i) => <option key={i} value={i}>Przeniesienie: {symLabel(x.symbol)} – {x.label} ({zl(x.value)})</option>)}</select></label>
      <div className="three"><label>Kwota dziś (zł){num(amount, setAmount, 100)}</label><label>Dopłata co rok (zł){num(yearly, setYearly, 100)}</label><label>Lata<CommitNumber inputMode="numeric" min={1} max={60} step={1} data-calc-years value={years} valid={v => Number.isInteger(v) && v >= 1 && v <= 60} onCommit={v => v !== null && setYears(v)} onReject={() => {}} /></label></div>
      <div className="three"><label>Wzrost ceny % rocznie{num(ret, setRet, 0.5)}</label><label>Dywidenda % rocznie{num(div, setDiv, 0.5)}</label>
        <label>Kwalifikuje się do OKI<select value={qual ? '1' : '0'} onChange={e => setQual(e.target.value === '1')}><option value="1">Tak (aktywa PL w PLN)</option><option value="0">Nie</option></select></label></div>
      <label>Obecna wartość OKI (zł)<input type="number" inputMode="decimal" min={0} step={100} aria-label="Obecna wartość OKI (zł)" value={okiNow} onChange={e => setOkiOwn(e.target.value === '' ? 0 : Math.max(0, +e.target.value))} /></label>
      {h && <p className="small">Przeniesienie wymaga sprzedaży: podatek teraz ok. {zl(exitTaxNow)}, bo papierów nie przeniesiesz w naturze.</p>}
      <p className="small" data-calc-head><b>Po {years} {years === 1 ? 'roku' : 'latach'}, {String(ret).replace('.', ',')}% + {String(div).replace('.', ',')}% rocznie, stawka {ratePct(pitRate)}</b> <span className="muted">(wzrost ceny + dywidenda; stawka podatku z ustawień powyżej)</span></p>
      <div className="scroll"><table className="t"><thead><tr><th>Typ rachunku</th><th>Netto po {years} {years === 1 ? 'roku' : 'latach'}</th><th>Różnica do zwykłego</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.wrapper}><td>{r.wrapper}<div className="muted small">{r.note}</div></td><td><b>{zl(r.net)}</b></td>
          <td className={sign(r.net - z)}>{r.wrapper === 'Zwykły' ? '—' : zlSigned(r.net - z)}</td></tr>)}</tbody></table></div>
      {over.length > 0 && <p className="small warn">Kwota przekracza roczny limit {over.join(' i ')} – w praktyce rozłożysz ją na kilka lat.</p>}
      <p className="small muted">Model uproszczony: stały zwrot, bez prowizji i inflacji, wypłata na końcu okresu (IKE po 60., IKZE po 65. roku życia).
        Zwrot z IKZE wg stawki z ustawień. Wynik zależy od Twoich założeń – to nie prognoza.</p>
      <ul className="small muted" data-oki-assumptions>
        <li>OKI: podatek {ratePct(OKI.firstRate)} w {OKI.from} r., od 2028 r. {ratePct(okiRate(OKI.from + 1, refRate))} (19% stopy referencyjnej NBP {ratePct(refRate)} z ustawień) – stopa stała przez cały horyzont.</li>
        <li>OKI: limity {zl(OKI.exemptAvg)} i {zl(OKI.safeAvg)} stałe – waloryzacja od 2030 r. pominięta.</li>
        <li>OKI: obecna wartość {zl(okiNow)} zajmuje limit jako pierwsza i nie zmienia się; symulowanej kwocie przypisuję tylko podatek od przyrostu ponad limit.</li>
        <li>Wzrost {String(ret).replace('.', ',')}% i dywidenda {String(div).replace('.', ',')}% rocznie – takie same dla wszystkich rodzajów rachunków.</li>
      </ul>
    </div>
  )
}

function Allocator({ m, jdg, pitRate, retire, marks }: { m: Model; jdg: boolean; pitRate: number; retire: number; marks: FlowMarks }) {
  const [total, setTotal] = useState(60000), [pl, setPl] = useState(30)
  // w grudniu planujemy już następny rok; zmienione kwoty trzymają rok, dla którego je wpisano (#326)
  const { now, year: y, setYear: setY } = useViewYear(total !== 60000 || pl !== 30, x => (new Date().getMonth() === 11 ? x + 1 : x))
  const manual = useLive(() => getMeta<ManualPaid>('wrapperPaid', {})) ?? {}
  const paid = Object.fromEntries(contributions(m.engine, y, jdg, manual, marks).map(r => [r.wrapper, r.paid]))
  const okiValue = m.holdings.filter(h => h.wrapper === 'OKI').reduce((s, h) => s + (h.value ?? 0), 0)
  const a = allocate(total, y, jdg, paid, pl / 100, okiValue, pitRate, retire)
  return (
    <div className="card"><h3>Gdzie wpłacać w {y}?</h3>
      <p className="small" data-alloc-head><b>Po {retire} {retire === 1 ? 'roku' : 'latach'}, 6% + 2% rocznie, stawka {ratePct(pitRate)}</b> <span className="muted">(założenia kolejności IKE i IKZE)</span></p>
      <div className="three"><label>Rok<select value={y} onChange={e => setY(+e.target.value)}>{[...new Set([y, now, now + 1])].sort().filter(x => LIMITS[x] || x === y).map(x => <option key={x}>{x}</option>)}</select></label>
        <label>Kwota na rok (zł)<input type="number" step={1000} value={total} onChange={e => setTotal(+e.target.value)} /></label>
        <label>Część polska %<input type="number" min={0} max={100} value={pl} onChange={e => setPl(+e.target.value)} /></label></div>
      {!LIMITS[y] ? <p className="small warn" data-alloc-missing>Limitów IKE i IKZE na {y} r. aplikacja jeszcze nie zna, więc nie podpowiadam podziału.</p> : <div className="list" data-allocation>{a.map((x, i) => <div key={x.wrapper} className="row" data-alloc={x.wrapper}><div><b>{i + 1}. {x.wrapper}</b><div className="muted small">{x.why}</div></div><b>{zl(x.amount)}</b></div>)}</div>}
      <p className="small muted">Kolejność IKE i IKZE wynika z symulacji 1000 zł przy Twojej stawce podatku i latach do emerytury z ustawień (wzrost 6%, dywidenda 2% rocznie, jak w kalkulatorze); IKZE jest pierwsze, gdy daje wynik wyższy o ponad 0,5%. Kwoty po odjęciu tego, co już wpłaciłeś w {y}. Do OKI trafia tylko część polska, do wolnego limitu {zl(OKI.exemptAvg)}.
        IKE i IKZE blokują środki do emerytury – zostaw poza nimi poduszkę finansową.</p>
    </div>
  )
}

function OkiCard({ m, refRate }: { m: Model; refRate: number }) {
  const ov = useOkiOverrides()
  const now = useYear()
  const rows = m.holdings.filter(h => h.value !== null).map(h => ({ h, kind: okiKind(h, ov[h.symbol]) }))
  const sum = (k: OkiKind, onOki = false) => rows.filter(r => r.kind === k && (!onOki || r.h.wrapper === 'OKI')).reduce((s, r) => s + r.h.value!, 0)
  const onOki = { inwestycyjne: sum('inwestycyjne', true), bezpieczne: sum('bezpieczne', true), niekwalifikowane: sum('niekwalifikowane', true) }
  const taxYear = Math.max(now, OKI.from), t = okiTax(onOki, okiRate(taxYear, refRate))
  const syms = [...new Map(rows.map(r => [r.h.symbol, r])).values()]
  return (
    <div className="card"><h3>OKI: co się kwalifikuje</h3>
      <p className="small" data-oki-head><b>Symulacja na {taxYear} r., stawka {ratePct(okiRate(taxYear, refRate))} od wartości ponad limit</b> <span className="muted">(obecna wartość OKI zamiast średniej rocznej)</span></p>
      <div className="kpis">
        <div className="kpi"><span>Kwalifikowane (wszystkie rachunki)</span><b>{zl(sum('inwestycyjne'))}</b></div>
        <div className="kpi"><span>Część bezpieczna</span><b>{zl(sum('bezpieczne'))}</b></div>
        <div className="kpi"><span>Niekwalifikowane</span><b>{zl(sum('niekwalifikowane'))}</b></div>
        <div className="kpi hl"><span title={`Symulacja: bieżąca wartość zamiast średniej rocznej, stawka ${ratePct(okiRate(taxYear, refRate))} z ${taxYear} r.`}>Podatek OKI rocznie – symulacja (obecne OKI, stawka z {taxYear} r.)</span><b>{zl(t.tax)}</b></div>
      </div>
      <details className="small"><summary>Ustaw kwalifikację instrumentów ({syms.length})</summary>
        {syms.map(({ h, kind }) => <div key={h.symbol} className="row"><span>{symLabel(h.symbol)} <span className="muted">{h.region} · {h.exposure}</span></span>
          <select value={kind} onChange={e => setMetaEntry('okiOverrides', h.symbol, e.target.value)}>{OKI_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>)}
      </details>
      <p className="small muted">Propozycja: polskie papiery w PLN = kwalifikowane, obligacje skarbowe = część bezpieczna. Ustawa wymaga spółki z kapitałem w PLN
        albo funduszu z co najmniej 70% takich aktywów – sprawdź i popraw. Podatek liczony od bieżącej wartości zamiast średniej rocznej; niekwalifikowane od całej wartości (założenie ostrożne).</p>
    </div>
  )
}
