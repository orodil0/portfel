import { ExpandRow } from '../ui/ExpandRow'
import { symLabel } from '../core/assetId'
import { useEffect, useState } from 'react'
import { getMeta, setMeta } from '../db'
import { useSort } from '../ui/sort'
import { useLive, type Model } from '../model'
import { type Wrapper } from '../core/types'
import { zl, sign } from '../fmt'
import { contributions, paidKey, savings, type ManualPaid, OKI, PIT_RATES, SOURCES, VERIFIED, LIMITS, IKZE_EXIT, okiKind, okiTax, simulate, allocate, limitFor, type OkiKind } from '../core/wrappers'
import { YEAR } from './shared'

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
  const years = [...new Set([YEAR, YEAR + 1, ...Object.keys(LIMITS).map(Number)])].filter(y => LIMITS[y]).sort((a, b) => b - a)
  const [y, setY] = useState(YEAR)
  const manual = useLive(() => getMeta<ManualPaid>('wrapperPaid', {}))
  const [edit, setEdit] = useState<Record<string, string>>({})
  if (jdg === undefined || pitRate === undefined || manual === undefined) return null
  const wrapped = [...m.accounts.values()].filter(a => a.wrapper !== 'Zwykły')
  const rows = contributions(m.engine, y, jdg, manual)
  const sv = savings(m.engine, m.hypo, pitRate, m.holdings, manual, !!jdg)
  const savePaid = async (w: Wrapper, v: string | null) => {
    const next = { ...manual }, k = paidKey(w, y)
    if (v === null || v.trim() === '') delete next[k]
    else { const x = +v.replace(',', '.').replace(/\s/g, ''); if (!isFinite(x) || x < 0) return; next[k] = Math.round(x * 100) / 100 }
    await setMeta('wrapperPaid', next); setEdit({ ...edit, [k]: '' })
  }
  const okiValue = m.holdings.filter(h => h.wrapper === 'OKI').reduce((s, h) => s + (h.value ?? 0), 0)
  return (
    <>
      {wrapped.length === 0 && <div className="card warn small">Żaden rachunek nie jest oznaczony jako IKE, IKZE ani OKI. Ustaw opakowanie w zakładce Więcej → Rachunki.</div>}
      <div className="card"><h3>Ile dały Ci opakowania</h3>
        <div className="kpis">
          <div className="kpi hl"><span>Razem, netto</span><b className={sign(sv.net)}>{zl(sv.net)}</b></div>
          <div className="kpi"><span>Podatek niezapłacony od sprzedaży, dywidend i odsetek</span><b>{zl(sv.realized)}</b></div>
          <div className="kpi"><span title="Najwyżej tyle, przy wystarczającym dochodzie do odliczenia; tylko od wpłat do rocznego limitu">Zwrot podatku z wpłat na IKZE (maks.)</span><b>{zl(sv.ikzeRefund)}</b></div>
          <div className="kpi"><span>Belka, której nie zapłacisz od obecnych zysków IKE/OKI</span><b>{zl(sv.unrealized)}</b></div>
          <div className="kpi"><span>Minus {IKZE_EXIT * 100}% przy wypłacie z IKZE</span><b className="neg">{zl(-sv.ikzeExit)}</b></div>
        </div>
        {sv.years.length > 0 && <SavingsYears years={sv.years} />}
        <p className="small muted">Porównanie z sytuacją, w której te same transakcje byłyby na zwykłym rachunku: FIFO, kursy NBP, 19%.
          Zwrot z IKZE liczony po Twojej stawce podatku (niżej), tylko od wpłat do rocznego limitu i przy założeniu, że masz dochód do odliczenia – to górna granica, nie pewna kwota.
          {sv.years.some(r => r.ikzePaid > r.ikzeDeductible + 0.005) && <b> Wpłaty ponad limit ({sv.years.filter(r => r.ikzePaid > r.ikzeDeductible + 0.005).map(r => r.year).join(', ')}) nie dają odliczenia.</b>}
          {' '}Limit ({jdg ? 'dla działalności' : 'zwykły'}) stosuję do wszystkich lat według obecnego ustawienia. Wartość niezrealizowana według bieżących cen. Szacunek, nie doradztwo podatkowe.</p>
      </div>
      <div className="card"><h3>Limity wpłat</h3>
        <div className="row"><span>Rok</span><select value={y} onChange={e => setY(+e.target.value)}>{years.map(x => <option key={x}>{x}</option>)}</select></div>
        <div className="scroll"><table className="t collapse"><thead><tr><th>Typ rachunku</th><th>Wpłacono</th><th>Limit</th><th>Zostało</th><th>Wpłaty w {y} wpisane przez Ciebie</th></tr></thead>
          <tbody>{rows.map(r => { const k = paidKey(r.wrapper, y); return <ExpandRow key={r.wrapper} name={r.wrapper} summary={<>{r.limit === null ? `wpłacono ${zl(r.paid)}` : r.over > 0 ? <span className="neg">przekroczono o {zl(r.over)}</span> : `zostało ${zl(r.left)}`}{r.limit ? <progress max={r.limit} value={Math.min(r.paid, r.limit)} aria-label={`Wykorzystanie limitu ${r.wrapper}`} /> : null}</>}>
            <td data-label="Wpłacono">{zl(r.paid)}<div className="small muted">{r.manual !== undefined ? `wpisane ręcznie · z historii ${zl(r.imported)}` : 'z historii operacji'}</div></td>
            <td data-label="Limit">{r.limit === null ? 'brak' : zl(r.limit)}</td>
            <td data-label="Zostało" className={r.over > 0 ? 'neg' : ''}>{r.limit === null ? '—' : r.over > 0 ? `przekroczono o ${zl(r.over)}` : zl(r.left)}</td>
            <td data-label={`Wpłaty w ${y} wpisane przez Ciebie`}><input inputMode="decimal" aria-label={`Wpłaty ${r.wrapper} ${y}`} placeholder={r.manual !== undefined ? String(r.manual) : 'kwota w zł'} value={edit[k] ?? ''}
              onChange={e => setEdit({ ...edit, [k]: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') savePaid(r.wrapper, edit[k] ?? '') }} style={{ width: 110 }} />
              <button className="small" disabled={!(edit[k] ?? '').trim()} onClick={() => savePaid(r.wrapper, edit[k] ?? '')}>Zapisz</button>
              {r.manual !== undefined && <button className="small" onClick={() => savePaid(r.wrapper, null)} title="Wróć do wpłat z historii operacji">Usuń</button>}</td></ExpandRow> })}</tbody></table></div>
        {rows.some(r => r.over > 0) && <p className="small warn">Nadwyżkę ponad limit instytucja powinna zwrócić. Sprawdź, czy któraś wpłata nie była przeniesieniem z innej instytucji.</p>}
        {y >= OKI.from && <p className="small">OKI nie ma limitu wpłat. Zwolnienie obejmuje średnią roczną wartość do {zl(OKI.exemptAvg)} (w tym {zl(OKI.safeAvg)} w lokatach i obligacjach oszczędnościowych).
          Obecna wartość OKI: {zl(okiValue)}. Ponad limit podatek {String((OKI.assetTax[y] ?? OKI.assetTax[OKI.from]) * 100).replace('.', ',')}% wartości rocznie.</p>}
        <p className="small muted">Wpłaty = operacje „Wpłata” na rachunkach oznaczonych jako dane opakowanie (bez bilansu otwarcia). Gdy historia nie jest zaimportowana albo jest niepełna, wpisz łączną kwotę wpłat w roku – zastąpi tę z historii (także w zwrocie podatku z IKZE). Wypłata nie przywraca limitu.</p>
      </div>
      <Calculator m={m} pitRate={pitRate} jdg={!!jdg} />
      <Allocator m={m} jdg={jdg} />
      <OkiCard m={m} />
      <div className="card"><h3>Twoje ustawienia</h3>
        <div className="row"><span>Prowadzę działalność (wyższy limit IKZE)</span><input type="checkbox" checked={jdg} onChange={e => setMeta('jdg', e.target.checked)} /></div>
        <div className="row"><span>Moja stawka podatku (zwrot z IKZE)</span>
          <select value={PIT_RATES.some(([, r]) => r === pitRate) ? pitRate : 'inna'} onChange={e => e.target.value !== 'inna' && setMeta('pitRate', +e.target.value)}>
            {PIT_RATES.map(([l, r]) => <option key={l} value={r}>{l}</option>)}<option value="inna">Inna stawka…</option></select></div>
        <div className="row"><span>Stawka w % (możesz wpisać własną)</span>
          <input type="number" inputMode="decimal" min={0} max={50} step={0.5} value={+(pitRate * 100).toFixed(2)} onChange={e => e.target.value !== '' && setMeta('pitRate', +e.target.value / 100)} /></div>
        <p className="small muted">Na ryczałcie wpłatę na IKZE odliczasz od przychodu, więc zwrot to stawka ryczałtu. Na skali liczy się Twój najwyższy próg.</p>
      </div>
      <div className="card small muted">Limity i stawki zweryfikowane {VERIFIED}. Źródła: {SOURCES.map(([t, u], i) => <span key={u}>{i > 0 && ', '}<a href={u} target="_blank" rel="noreferrer">{t}</a></span>)}.</div>
    </>
  )
}

const OKI_KINDS: [OkiKind, string][] = [['inwestycyjne', 'Kwalifikowane'], ['bezpieczne', 'Część bezpieczna'], ['niekwalifikowane', 'Niekwalifikowane']]
function useOkiOverrides() { return useLive(() => getMeta<Record<string, OkiKind>>('okiOverrides', {})) ?? {} }

function Calculator({ m, pitRate, jdg }: { m: Model; pitRate: number; jdg: boolean }) {
  const ov = useOkiOverrides()
  const taxed = m.holdings.filter(h => h.wrapper === 'Zwykły' && h.value !== null && !h.fromReport)
  const [src, setSrc] = useState(-1)
  const [amount, setAmount] = useState(10000), [yearly, setYearly] = useState(0), [years, setYears] = useState(20)
  const [ret, setRet] = useState(6), [div, setDiv] = useState(0), [qual, setQual] = useState(false)
  const h = src >= 0 ? taxed[src] : null
  useEffect(() => { if (h) { setAmount(Math.round(h.value!)); setQual(okiKind(h, ov[h.symbol]) !== 'niekwalifikowane') } }, [src])
  const exitTaxNow = h ? 0.19 * Math.max(0, h.gain ?? 0) * (amount / (h.value || 1)) : 0
  const rows = simulate({ amount, yearly, years, ret: ret / 100, div: div / 100, pitRate, okiQualified: qual, exitTaxNow })
  const z = rows.find(r => r.wrapper === 'Zwykły')!.net
  const num = (v: number, set: (x: number) => void, step = 1) => <input type="number" inputMode="decimal" step={step} value={v} onChange={e => set(e.target.value === '' ? 0 : +e.target.value)} />
  const over = (['IKE', 'IKZE'] as const).filter(w => amount > (limitFor(w, YEAR, jdg) ?? Infinity))
  return (
    <div className="card"><h3>Co jeśli zainwestuję w opakowaniu?</h3>
      <label>Skąd pieniądze<select value={src} onChange={e => setSrc(+e.target.value)}>
        <option value={-1}>Nowa kwota</option>
        {taxed.map((x, i) => <option key={i} value={i}>Przeniesienie: {symLabel(x.symbol)} – {x.label} ({zl(x.value)})</option>)}</select></label>
      <div className="three"><label>Kwota dziś (zł){num(amount, setAmount, 100)}</label><label>Dopłata co rok (zł){num(yearly, setYearly, 100)}</label><label>Lata{num(years, setYears)}</label></div>
      <div className="three"><label>Wzrost ceny % rocznie{num(ret, setRet, 0.5)}</label><label>Dywidenda % rocznie{num(div, setDiv, 0.5)}</label>
        <label>Kwalifikuje się do OKI<select value={qual ? '1' : '0'} onChange={e => setQual(e.target.value === '1')}><option value="1">Tak (aktywa PL w PLN)</option><option value="0">Nie</option></select></label></div>
      {h && <p className="small">Przeniesienie wymaga sprzedaży: podatek teraz ok. {zl(exitTaxNow)}, bo papierów nie przeniesiesz w naturze.</p>}
      <div className="scroll"><table className="t"><thead><tr><th>Typ rachunku</th><th>Netto po {years} latach</th><th>Różnica do zwykłego</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.wrapper}><td>{r.wrapper}<div className="muted small">{r.note}</div></td><td><b>{zl(r.net)}</b></td>
          <td className={sign(r.net - z)}>{r.wrapper === 'Zwykły' ? '—' : (r.net - z > 0 ? '+' : '') + zl(r.net - z)}</td></tr>)}</tbody></table></div>
      {over.length > 0 && <p className="small warn">Kwota przekracza roczny limit {over.join(' i ')} – w praktyce rozłożysz ją na kilka lat.</p>}
      <p className="small muted">Model uproszczony: stały zwrot, bez prowizji i inflacji, wypłata na końcu okresu (IKE po 60., IKZE po 65. roku życia).
        Zwrot z IKZE wg stawki z ustawień. Stawka podatku OKI jest potwierdzona tylko dla 2027 r. – dla kolejnych lat to założenie. Wynik zależy od Twoich założeń – to nie prognoza.</p>
    </div>
  )
}

function Allocator({ m, jdg }: { m: Model; jdg: boolean }) {
  const [y, setY] = useState(new Date().getMonth() === 11 ? YEAR + 1 : YEAR)
  const [total, setTotal] = useState(60000), [pl, setPl] = useState(30)
  const manual = useLive(() => getMeta<ManualPaid>('wrapperPaid', {})) ?? {}
  const paid = Object.fromEntries(contributions(m.engine, y, jdg, manual).map(r => [r.wrapper, r.paid]))
  const okiValue = m.holdings.filter(h => h.wrapper === 'OKI').reduce((s, h) => s + (h.value ?? 0), 0)
  const a = allocate(total, y, jdg, paid, pl / 100, okiValue)
  return (
    <div className="card"><h3>Gdzie wpłacać w {y}?</h3>
      <div className="three"><label>Rok<select value={y} onChange={e => setY(+e.target.value)}>{[YEAR, YEAR + 1].filter(x => LIMITS[x]).map(x => <option key={x}>{x}</option>)}</select></label>
        <label>Kwota na rok (zł)<input type="number" step={1000} value={total} onChange={e => setTotal(+e.target.value)} /></label>
        <label>Część polska %<input type="number" min={0} max={100} value={pl} onChange={e => setPl(+e.target.value)} /></label></div>
      <div className="list">{a.map((x, i) => <div key={x.wrapper} className="row"><div><b>{i + 1}. {x.wrapper}</b><div className="muted small">{x.why}</div></div><b>{zl(x.amount)}</b></div>)}</div>
      <p className="small muted">Kolejność według korzyści podatkowej, po odjęciu tego, co już wpłaciłeś w {y}. Do OKI trafia tylko część polska, do wolnego limitu {zl(OKI.exemptAvg)}.
        IKE i IKZE blokują środki do emerytury – zostaw poza nimi poduszkę finansową.</p>
    </div>
  )
}

function OkiCard({ m }: { m: Model }) {
  const ov = useOkiOverrides()
  const rows = m.holdings.filter(h => h.value !== null).map(h => ({ h, kind: okiKind(h, ov[h.symbol]) }))
  const sum = (k: OkiKind, onOki = false) => rows.filter(r => r.kind === k && (!onOki || r.h.wrapper === 'OKI')).reduce((s, r) => s + r.h.value!, 0)
  const onOki = { inwestycyjne: sum('inwestycyjne', true), bezpieczne: sum('bezpieczne', true), niekwalifikowane: sum('niekwalifikowane', true) }
  const t = okiTax(onOki)
  const syms = [...new Map(rows.map(r => [r.h.symbol, r])).values()]
  return (
    <div className="card"><h3>OKI: co się kwalifikuje</h3>
      <div className="kpis">
        <div className="kpi"><span>Kwalifikowane (wszystkie rachunki)</span><b>{zl(sum('inwestycyjne'))}</b></div>
        <div className="kpi"><span>Część bezpieczna</span><b>{zl(sum('bezpieczne'))}</b></div>
        <div className="kpi"><span>Niekwalifikowane</span><b>{zl(sum('niekwalifikowane'))}</b></div>
        <div className="kpi hl"><span title="Symulacja: bieżąca wartość zamiast średniej rocznej, stawka z 2027 r.">Podatek OKI rocznie – symulacja (obecne OKI)</span><b>{zl(t.tax)}</b></div>
      </div>
      <details className="small"><summary>Ustaw kwalifikację instrumentów ({syms.length})</summary>
        {syms.map(({ h, kind }) => <div key={h.symbol} className="row"><span>{symLabel(h.symbol)} <span className="muted">{h.region} · {h.exposure}</span></span>
          <select value={kind} onChange={e => setMeta('okiOverrides', { ...ov, [h.symbol]: e.target.value })}>{OKI_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>)}
      </details>
      <p className="small muted">Propozycja: polskie papiery w PLN = kwalifikowane, obligacje skarbowe = część bezpieczna. Ustawa wymaga spółki z kapitałem w PLN
        albo funduszu z co najmniej 70% takich aktywów – sprawdź i popraw. Podatek liczony od bieżącej wartości zamiast średniej rocznej; niekwalifikowane od całej wartości (założenie ostrożne).</p>
    </div>
  )
}
