import { useEffect, useState } from 'react'
import { db } from '../db'
import { zl, date } from '../fmt'
import { CARRY_YEARS, ONE_OFF_MAX, lossConflict, lossProblems, normLoss } from '../core/losses'
import type { Loss } from '../core/types'
import type { LossRow } from '../core/tax'
import type { Model } from '../model'
import { offerUndo } from './Undo'

/** Kwota wpisana po polsku („8 000,50”) albo z kropką; NaN, gdy to nie liczba. */
const amountOf = (s: string) => { const t = s.replace(/[\s\u00a0]/g, '').replace(',', '.'); return /^\d+(\.\d{1,2})?$/.test(t) ? +t : NaN }
const text = (v: number | undefined) => (v === undefined ? '' : String(v).replace('.', ','))

/** Zapis straty: sprawdzony tym samym walidatorem co kopia. Zwraca opis błędu albo null. */
async function saveLoss(l: Loss): Promise<string | null> {
  const bad = lossProblems(l)
  if (bad.length) return bad.join('; ')
  await db.losses.put(l)
  return null
}
export async function deleteLoss(year: number) {
  const row = await db.losses.get(year)
  if (!row) return
  await db.losses.delete(year)
  offerUndo(`Usunięto ustawienia straty za ${year} r.`, () => db.losses.put(row))
}

type Edit = { year: number; kind: 'amount' | 'oneOff' | 'filed' | 'settled' } | null
/** Lata, za które zeznanie mogło już objąć odliczenie tej straty (zeznanie za rok R można złożyć dopiero po jego zakończeniu). */
const filedYears = (lossYear: number) => Array.from({ length: CARRY_YEARS }, (_, i) => lossYear + 1 + i).filter(y => y < new Date().getFullYear())

/**
 * A02: karta „Straty z lat ubiegłych” w zakładce Podatek dla roku rozliczenia `year`.
 * Strata z historii obniża podatek dopiero po „Uwzględnij”; „Popraw kwotę” zapisuje kwotę z zeznania, która zastępuje wyliczenie.
 */
export function LossCard({ m, year, losses, onDraft }: { m: Model; year: number; losses: Loss[]; onDraft: (open: boolean) => void }) {
  const rows = m.engine.lossTable(year)
  const p = m.engine.pit38(year)
  const saved = new Map(losses.map(normLoss).map(l => [l.year, l]))
  const [edit, setEdit] = useState<Edit>(null)
  const [err, setErr] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [val, setVal] = useState(''), [oy, setOy] = useState(year), [filed, setFiled] = useState<Record<number, string>>({})
  const [nyOwn, setNy] = useState<string | null>(null), [na, setNa] = useState('')
  const ny = nyOwn ?? String(year - 1)
  // #326: otwarty formularz albo zaczęty wpis straty – widok zostaje przy swoim roku
  const draft = edit !== null || nyOwn !== null || na.trim() !== ''
  useEffect(() => { onDraft(draft); return () => onDraft(false) }, [draft])
  /** Kwoty z zeznań sprzeczne z zapisywanym „w całości” – pokazane przed zapisem (#213). */
  const [clash, setClash] = useState<[number, number][] | null>(null)
  const done = (e: string | null) => { setErr(e); if (!e) { setEdit(null); setClash(null) } }
  const open = (r: LossRow, kind: NonNullable<Edit>['kind']) => {
    setErr(null); setClash(null); setEdit({ year: r.lossYear, kind })
    if (kind === 'amount') setVal(text(r.amount))
    if (kind === 'oneOff') { setVal(text(r.oneOff?.amount ?? Math.min(r.left + r.usedThisYear, ONE_OFF_MAX))); setOy(r.oneOff?.year ?? Math.min(Math.max(year, r.lossYear + 1), r.lossYear + CARRY_YEARS)) }
    // formularz jest pod tabelą – po kliknięciu w banerze przewijamy do niego
    if (kind === 'settled') setTimeout(() => document.querySelector(`[data-loss-settled-form="${r.lossYear}"]`)?.scrollIntoView({ block: 'center' }), 0)
    if (kind === 'settled') { setWhole(r.settledAll !== undefined || !r.usedUnknown); setSy(r.settledAll?.year !== undefined ? String(r.settledAll.year) : ''); setVal(text(r.usedUnknown)) }
    if (kind === 'filed') setFiled(Object.fromEntries(Object.entries(r.filed ?? {}).map(([y, v]) => [y, text(v)])))
  }
  /** Zapis z zachowaniem pozostałych ustawień straty (jednorazowe, kwoty z zeznań). */
  // „Już rozliczona…”: w całości albo kwota; rok zeznania opcjonalny ('' = wcześniej, lata nieznane)
  const [whole, setWhole] = useState(true), [sy, setSy] = useState('')
  const keep = (r: LossRow): Loss => saved.get(r.lossYear) ?? { year: r.lossYear, amount: r.amount, origin: r.origin }
  const confirm = (r: LossRow) => saveLoss({ ...keep(r), year: r.lossYear, amount: r.amount, origin: 'aplikacja', confirmedAmount: r.amount }).then(done)
  const unconfirm = async (r: LossRow) => { const { confirmedAmount: _, ...rest } = keep(r); await db.losses.put(rest); offerUndo(`Cofnięto uwzględnienie straty za ${r.lossYear} r.`, () => db.losses.put(keep(r))) }
  const saveAmount = (r: LossRow) => { const v = amountOf(val); if (!(v >= 1)) return setErr('Wpisz kwotę straty z zeznania, co najmniej 1 zł.'); const { confirmedAmount: _, ...rest } = keep(r); return saveLoss({ ...rest, amount: v, origin: 'zeznanie' }).then(done) }
  const saveOneOff = (r: LossRow) => { const v = amountOf(val); if (!(v > 0)) return setErr('Wpisz kwotę odliczenia jednorazowego.'); if (v > ONE_OFF_MAX) return setErr('Odliczenie jednorazowe to najwyżej 5 000 000,00 zł.'); return saveLoss({ ...keep(r), oneOff: { year: oy, amount: v } }).then(done) }
  const dropOneOff = (r: LossRow) => { const { oneOff: _, ...rest } = keep(r); return saveLoss(rest).then(done) }
  /**
   * Strata rozliczona już w złożonym zeznaniu. W całości: oznaczenie `settled` (nic nie zostaje, także po zmianie kwoty w historii).
   * W części: kwota przy roku zeznania (`filed`) albo – bez roku – jako odliczona wcześniej (`usedUnknown`).
   * Strata z historii zostaje przy tym uwzględniona: rozliczyć można było tylko stratę wykazaną w zeznaniu.
   */
  const saveSettled = (r: LossRow, onClash?: 'drop' | 'keep') => {
    const yr = sy ? +sy : undefined, old = keep(r)
    const base: Loss = { ...old, ...(r.origin === 'aplikacja' ? { origin: 'aplikacja' as const, amount: r.amount, confirmedAmount: r.amount } : {}) }
    if (whole) {
      // kwoty zapisane po roku pełnego rozliczenia (bez roku: wszystkie) nie mogły dotyczyć tej straty – decyzja przed zapisem
      const late = Object.entries(old.filed ?? {}).map(([y, v]) => [+y, v] as [number, number]).filter(([y, v]) => v > 0 && (yr === undefined || y > yr))
      if (late.length && !onClash) return setClash(late)
      const filedKept = onClash === 'drop' ? Object.fromEntries(Object.entries(old.filed ?? {}).filter(([y]) => !late.some(([ly]) => ly === +y))) : old.filed
      const { filed: _f, ...noFiled } = base
      return saveLoss({ ...noFiled, ...(filedKept && Object.keys(filedKept).length ? { filed: filedKept } : {}), settled: { all: true, ...(yr !== undefined ? { year: yr } : {}) } }).then(done)
    }
    const v = amountOf(val)
    if (!(v > 0)) return setErr('Wpisz kwotę już rozliczoną w zeznaniach albo wybierz „w całości”.')
    const filedOther = Object.entries(old.filed ?? {}).filter(([y]) => +y !== yr).reduce((a, [, x]) => a + x, 0)
    const room = Math.round((r.amount - filedOther - (yr !== undefined ? old.usedUnknown ?? 0 : 0)) * 100) / 100
    if (v > room + 0.005) return setErr(`Kwota przekracza stratę: najwyżej ${zl(Math.max(0, room))}. Jeśli rozliczono wszystko, wybierz „w całości”.`)
    const { settled: _, ...rest } = base
    return saveLoss(yr !== undefined ? { ...rest, filed: { ...(old.filed ?? {}), [yr]: v } } : { ...rest, usedUnknown: v }).then(done)
  }
  const clearSettled = async (r: LossRow) => {
    const old = keep(r), { settled: _s, usedUnknown: _u, filed: _f, ...rest } = old
    await db.losses.put(rest)
    offerUndo(`Cofnięto oznaczenie rozliczenia straty za ${r.lossYear} r.`, () => db.losses.put(old))
  }
  const saveFiled = (r: LossRow) => {
    const out: Record<number, number> = {}
    for (const [y, s] of Object.entries(filed)) { if (!s.trim()) continue; const v = amountOf(s); if (Number.isNaN(v)) return setErr(`Kwota za ${y} r. nie jest liczbą.`); out[+y] = v }
    const { filed: _, ...rest } = keep(r)
    const bad = lossConflict({ year: r.lossYear, amount: r.amount, filed: out, usedUnknown: rest.usedUnknown ?? 0, ...(rest.settled?.all ? { settledAll: { year: rest.settled.year } } : {}) })
    if (bad) return setErr(`Nie zapisano – ${bad.replace(/ Aplikacja liczy.*$/, '')} Zmień kwoty albo użyj „Cofnij rozliczenie”.`)
    return saveLoss({ ...rest, ...(Object.keys(out).length ? { filed: out } : {}) }).then(done)
  }
  const add = async () => {
    const y = +ny, v = amountOf(na)
    if (!Number.isInteger(y) || y < 2000 || y >= year) return setErr(`Rok straty musi być wcześniejszy niż ${year}.`)
    if (!(v >= 1)) return setErr('Wpisz kwotę straty z zeznania, co najmniej 1 zł.')
    // strata za ten rok już zapisana: zmienia się tylko kwota i źródło; wszystkie ustawienia zostają – także „rozliczona w całości”,
    // inaczej ponowne dodanie odliczałoby rozliczoną stratę drugi raz
    const old = saved.get(y)
    const { confirmedAmount: _c, ...kept } = old ?? ({} as Partial<Loss>)
    const e = await saveLoss({ ...kept, year: y, amount: v, origin: 'zeznanie' })
    if (e) return setErr(e)
    setNa(''); setNy(null)
    const marks = old ? [old.settled?.all && `rozliczona w całości${old.settled.year !== undefined ? ` w zeznaniu za ${old.settled.year} r.` : ' wcześniej'}`, old.usedUnknown && 'kwota rozliczona wcześniej', old.filed && Object.keys(old.filed).length && 'odliczenia z zeznań', old.oneOff && 'odliczenie jednorazowe'].filter(Boolean) : []
    setInfo(marks.length ? `Strata za ${y} r. była już zapisana: zmieniono kwotę na ${zl(v)}. Zostały jej ustawienia: ${marks.join(', ')}. Żeby je zmienić, użyj przycisków przy stracie.` : null)
    setErr(null)
  }
  const pending = rows.filter(r => !r.confirmed && !r.expired)
  return (
    <div className="card" id="straty">
      <h3>Straty z lat ubiegłych</h3>
      {pending.map(r => <div key={r.lossYear} className="small warn" data-loss-pending={r.lossYear} style={{ padding: 8, borderRadius: 8, marginBottom: 8 }}>
        <b>Strata z {r.lossYear} r.: {zl(r.amount)} z historii, {r.changedFrom !== undefined ? `zmieniona (potwierdzono ${zl(r.changedFrom)}) – potwierdź ponownie` : 'jeszcze nieuwzględniona'}.</b>{' '}
        {r.taxEffect ? `Po uwzględnieniu podatek za ${year} r. spadnie o ${zl(r.taxEffect)}.` : `Po uwzględnieniu podatek za ${year} r. się nie zmieni (brak dochodu do odliczenia).`}{' '}
        Odliczyć można stratę wykazaną w złożonym PIT-38 – porównaj kwotę z zeznaniem za {r.lossYear} r.
        {r.partialFrom && <div data-loss-partial>Historia od {date(r.partialFrom).split('-').reverse().join('.')} – strata może być niepełna.</div>}
        {r.incomplete && <div>W {r.lossYear} r. jest sprzedaż bez znanego kosztu – po uzupełnieniu zakupu strata będzie większa.</div>}
        {r.feesOnly && <div>Strata wynika z samych opłat, bez sprzedaży w roku – wykazanie jej w zeznaniu bywa kwestionowane.</div>}
        <div style={{ marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap' }}><button data-loss-confirm={r.lossYear} onClick={() => confirm(r)}>Uwzględnij</button><button onClick={() => open(r, 'amount')}>Popraw kwotę</button>{filedYears(r.lossYear).length > 0 && <button data-loss-settled-open={r.lossYear} onClick={() => open(r, 'settled')}>Już rozliczona…</button>}</div>
        {filedYears(r.lossYear).length > 0 && <div className="muted" style={{ marginTop: 4 }}>Jeśli tę stratę odliczono już w złożonym zeznaniu (w całości albo w części), wybierz „Już rozliczona…” – rozliczona część nie obniży podatku drugi raz.</div>}
      </div>)}
      {rows.length === 0 && <p className="small muted">Brak strat sprzed {year} r. Stratę z historii aplikacja pokaże tutaj sama; stratę z zeznania (np. obejmującego innego brokera) dodasz poniżej.</p>}
      {rows.length > 0 && <div className="scroll"><table className="t small" data-loss-table><thead><tr><th className="l">Rok</th><th className="r">Kwota</th><th className="l">Źródło</th><th className="r">Wykorzystano do teraz</th><th className="r">W {year} r.</th><th className="r">Zostało</th><th className="l">Wygasa</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.lossYear} data-loss-row={r.lossYear}>
          <td className="l">{r.lossYear}</td><td className="r">{zl(r.amount)}</td>
          <td className="l">{r.origin === 'aplikacja' ? 'z historii' : 'z zeznania'}{!r.confirmed && <span className="warn"> · {r.changedFrom !== undefined ? 'potwierdź ponownie' : 'nieuwzględniona'}</span>}{r.settledAll && <div className="muted" data-loss-settled={r.lossYear}>rozliczona w całości{r.settledAll.year !== undefined ? ` w zeznaniu za ${r.settledAll.year} r.` : ' wcześniej'}</div>}{!r.settledAll && r.usedUnknown ? <div className="muted" data-loss-settled={r.lossYear}>rozliczono wcześniej {zl(r.usedUnknown)}</div> : null}{Object.entries(r.filed ?? {}).map(([y, v]) => <div key={y} className="muted">w zeznaniu za {y} r. odliczono {zl(v)}</div>)}{r.conflict && <div className="warn" data-loss-conflict={r.lossYear}>sprzeczne wpisy – zob. „Do sprawdzenia”</div>}{r.oneOff && <div className="muted">jednorazowo {zl(r.oneOff.amount)} w {r.oneOff.year} r.</div>}</td>
          <td className="r">{r.confirmed ? zl(r.usedBefore) : '—'}</td><td className="r">{r.confirmed && !r.expired ? zl(r.usedThisYear) : '—'}</td><td className="r">{r.confirmed ? zl(r.left) : '—'}</td>
          <td className="l">{r.expired ? <span className="warn">wygasła po {r.expiresAfter}</span> : `po ${r.expiresAfter}`}</td></tr>)}</tbody></table></div>}
      {rows.map(r => <div key={r.lossYear} className="small" data-loss-actions={r.lossYear} style={{ marginTop: 8 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><b>{r.lossYear}:</b>
          {!r.confirmed && !r.expired && <button onClick={() => confirm(r)}>Uwzględnij</button>}
          <button onClick={() => open(r, 'amount')}>Popraw kwotę</button>
          {r.confirmed && !r.expired && !r.settledAll && <button onClick={() => open(r, 'oneOff')}>Odliczenie jednorazowe…</button>}
          {r.confirmed && (!r.settledAll || r.filed) && <button onClick={() => open(r, 'filed')}>Wpisz odliczenia z zeznań</button>}
          {!r.expired && filedYears(r.lossYear).length > 0 && <button onClick={() => open(r, 'settled')}>Już rozliczona…</button>}
          {(r.settledAll || r.usedUnknown || r.filed) && <button onClick={() => clearSettled(r)}>Cofnij rozliczenie</button>}
          {r.confirmed && r.origin === 'aplikacja' && !r.settledAll && <button onClick={() => unconfirm(r)}>Cofnij uwzględnienie</button>}
          {r.origin === 'zeznanie' && <button onClick={() => deleteLoss(r.lossYear)}>Usuń wpis z zeznania</button>}</div>
        {r.oneOffEffect !== undefined && <p className="muted" data-loss-oneoff-hint={r.lossYear} style={{ margin: '4px 0 0' }}>Jednorazowe odliczenie w {year} r. obniży podatek o {zl(r.oneOffEffect)}. Wybór należy do Ciebie – aplikacja nie robi go sama.</p>}
        {edit?.year === r.lossYear && edit.kind === 'amount' && <div className="two" style={{ marginTop: 6 }}>
          <label>Strata za {r.lossYear} r. z zeznania (zł)<input inputMode="decimal" data-loss-amount value={val} onChange={e => setVal(e.target.value)} /></label>
          <div style={{ alignSelf: 'end', display: 'flex', gap: 8 }}><button onClick={() => saveAmount(r)}>Zapisz kwotę z zeznania</button><button onClick={() => setEdit(null)}>Anuluj</button></div>
          <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>Kwota z zeznania zastępuje wyliczenie z historii i nie wymaga potwierdzania po każdym imporcie.</p></div>}
        {edit?.year === r.lossYear && edit.kind === 'oneOff' && <div className="three" style={{ marginTop: 6 }}>
          <label>Rok odliczenia<select data-loss-oneoff-year value={oy} onChange={e => setOy(+e.target.value)}>{Array.from({ length: CARRY_YEARS }, (_, i) => r.lossYear + 1 + i).map(y => <option key={y}>{y}</option>)}</select></label>
          <label>Kwota (zł, najwyżej 5 mln)<input inputMode="decimal" data-loss-oneoff-amount value={val} onChange={e => setVal(e.target.value)} /></label>
          <div style={{ alignSelf: 'end', display: 'flex', gap: 8, flexWrap: 'wrap' }}><button onClick={() => saveOneOff(r)}>Zapisz odliczenie jednorazowe</button>{r.oneOff && <button onClick={() => dropOneOff(r)}>Usuń wybór</button>}<button onClick={() => setEdit(null)}>Anuluj</button></div>
          <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>Jednorazowo można odliczyć do 5 000 000 zł w jednym z pięciu lat; resztę do 50% straty w pozostałych latach. Odliczenie nie przekroczy dochodu roku.</p></div>}
        {edit?.year === r.lossYear && edit.kind === 'settled' && <div data-loss-settled-form={r.lossYear} style={{ marginTop: 6 }}>
          <b>Strata za {r.lossYear} r. ({zl(r.amount)}) – ile odliczono już w złożonych zeznaniach?</b>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', margin: '6px 0' }}>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" name={`settled-${r.lossYear}`} checked={whole} onChange={() => setWhole(true)} />w całości</label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" name={`settled-${r.lossYear}`} checked={!whole} onChange={() => { setWhole(false); setClash(null) }} />w części</label></div>
          <div className="two">
            {!whole && <label>Kwota już rozliczona (zł)<input inputMode="decimal" data-loss-settled-amount value={val} onChange={e => setVal(e.target.value)} /></label>}
            <label>W zeznaniu za rok<select data-loss-settled-year value={sy} onChange={e => { setSy(e.target.value); setClash(null) }}><option value="">wcześniej – nie podaję roku</option>{filedYears(r.lossYear).map(y => <option key={y} value={y}>{y}</option>)}</select></label></div>
          <p className="muted" style={{ margin: '4px 0' }}>{whole ? 'Nic z tej straty nie zostanie do odliczenia w kolejnych latach.' : 'Do odliczenia zostanie tylko reszta straty.'} Rozliczona część nie obniża podatku w zakładce Podatek, w symulacji sprzedaży ani w optymalizacji. Rok podaj, jeśli chcesz, żeby rozliczenie tamtego roku w aplikacji pokazywało to odliczenie.</p>
          {clash && whole
            ? <div className="warn" data-loss-clash style={{ padding: 8, borderRadius: 8 }}>
              <b>Przy tej stracie są już zapisane odliczenia {sy ? `za lata po ${sy} r.` : 'z zeznań'}: {clash.map(([y, v]) => `${zl(v)} za ${y} r.`).join(', ')}</b>{' '}
              Jeśli stratę rozliczono w całości {sy ? `w zeznaniu za ${sy} r.` : 'wcześniej'}, te kwoty nie mogły jej dotyczyć. Aplikacja nie policzy z jednej straty więcej, niż ona wynosi.
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}><button data-loss-clash-drop onClick={() => saveSettled(r, 'drop')}>Usuń te kwoty i zapisz</button><button data-loss-clash-keep onClick={() => saveSettled(r, 'keep')}>Zapisz, kwoty zostaw do wyjaśnienia</button><button data-loss-clash-cancel onClick={() => { setClash(null); setEdit(null) }}>Anuluj</button></div></div>
            : <div style={{ display: 'flex', gap: 8 }}><button data-loss-settled-save onClick={() => saveSettled(r)}>Zapisz rozliczenie</button><button onClick={() => setEdit(null)}>Anuluj</button></div>}</div>}
        {edit?.year === r.lossYear && edit.kind === 'filed' && <div style={{ marginTop: 6 }}>
          <div className="three">{Array.from({ length: CARRY_YEARS }, (_, i) => r.lossYear + 1 + i).map(y => <label key={y}>Odliczono w PIT-38 za {y} r.<input inputMode="decimal" data-loss-filed={y} value={filed[y] ?? ''} placeholder="wylicza aplikacja" onChange={e => setFiled({ ...filed, [y]: e.target.value })} /></label>)}</div>
          <p className="muted" style={{ margin: '4px 0' }}>Wpisz kwoty faktycznie odliczone w złożonych zeznaniach – mają pierwszeństwo przed wyliczeniem. Puste pole = liczy aplikacja. Pozostałe straty w tym roku aplikacja liczy z dochodu, który po tych kwotach został.</p>
          <div style={{ display: 'flex', gap: 8 }}><button onClick={() => saveFiled(r)}>Zapisz odliczenia z zeznań</button><button onClick={() => setEdit(null)}>Anuluj</button></div></div>}
      </div>)}
      {p.lossWarnings.length > 0 && <div className="small warn" data-loss-warnings style={{ marginTop: 8 }}><b>Do sprawdzenia:</b><ul style={{ margin: '4px 0', paddingLeft: 18 }}>{p.lossWarnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
      {err && <p className="small warn" role="alert" data-loss-error>{err}</p>}
      {info && <p className="small" role="status" data-loss-info>{info}</p>}
      <div className="three" style={{ marginTop: 10 }}>
        <label>Rok straty<input inputMode="numeric" data-loss-new-year value={ny} onChange={e => setNy(e.target.value)} /></label>
        <label>Strata z zeznania (zł)<input inputMode="decimal" data-loss-new-amount value={na} onChange={e => setNa(e.target.value)} /></label>
        <div style={{ alignSelf: 'end' }}><button onClick={add}>Dodaj stratę z zeznania</button></div></div>
      <p className="small muted">Stratę odlicza się w 5 kolejnych latach: do 50% straty w roku albo jednorazowo do 5 mln zł w jednym z tych lat, a resztę do 50% w pozostałych (art. 9 ust. 3 ustawy o PIT). Odliczenie obniża tylko dochód ze zbycia, nie dywidendy, i nie przekracza dochodu roku. Szacunek, nie doradztwo podatkowe.</p>
    </div>)
}
