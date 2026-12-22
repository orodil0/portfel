import { useState } from 'react'
import { db } from '../db'
import { zl, date } from '../fmt'
import { CARRY_YEARS, ONE_OFF_MAX, lossProblems, normLoss } from '../core/losses'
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

type Edit = { year: number; kind: 'amount' | 'oneOff' | 'filed' } | null

/**
 * A02: karta „Straty z lat ubiegłych” w zakładce Podatek dla roku rozliczenia `year`.
 * Strata z historii obniża podatek dopiero po „Uwzględnij”; „Popraw kwotę” zapisuje kwotę z zeznania, która zastępuje wyliczenie.
 */
export function LossCard({ m, year, losses }: { m: Model; year: number; losses: Loss[] }) {
  const rows = m.engine.lossTable(year)
  const p = m.engine.pit38(year)
  const saved = new Map(losses.map(normLoss).map(l => [l.year, l]))
  const [edit, setEdit] = useState<Edit>(null)
  const [err, setErr] = useState<string | null>(null)
  const [val, setVal] = useState(''), [oy, setOy] = useState(year), [filed, setFiled] = useState<Record<number, string>>({})
  const [ny, setNy] = useState(String(year - 1)), [na, setNa] = useState('')
  const done = (e: string | null) => { setErr(e); if (!e) setEdit(null) }
  const open = (r: LossRow, kind: NonNullable<Edit>['kind']) => {
    setErr(null); setEdit({ year: r.lossYear, kind })
    if (kind === 'amount') setVal(text(r.amount))
    if (kind === 'oneOff') { setVal(text(r.oneOff?.amount ?? Math.min(r.left + r.usedThisYear, ONE_OFF_MAX))); setOy(r.oneOff?.year ?? Math.min(Math.max(year, r.lossYear + 1), r.lossYear + CARRY_YEARS)) }
    if (kind === 'filed') setFiled(Object.fromEntries(Object.entries(r.filed ?? {}).map(([y, v]) => [y, text(v)])))
  }
  /** Zapis z zachowaniem pozostałych ustawień straty (jednorazowe, kwoty z zeznań). */
  const keep = (r: LossRow): Loss => saved.get(r.lossYear) ?? { year: r.lossYear, amount: r.amount, origin: r.origin }
  const confirm = (r: LossRow) => saveLoss({ ...keep(r), year: r.lossYear, amount: r.amount, origin: 'aplikacja', confirmedAmount: r.amount }).then(done)
  const unconfirm = async (r: LossRow) => { const { confirmedAmount: _, ...rest } = keep(r); await db.losses.put(rest); offerUndo(`Cofnięto uwzględnienie straty za ${r.lossYear} r.`, () => db.losses.put(keep(r))) }
  const saveAmount = (r: LossRow) => { const v = amountOf(val); if (!(v >= 1)) return setErr('Wpisz kwotę straty z zeznania, co najmniej 1 zł.'); const { confirmedAmount: _, ...rest } = keep(r); return saveLoss({ ...rest, amount: v, origin: 'zeznanie' }).then(done) }
  const saveOneOff = (r: LossRow) => { const v = amountOf(val); if (!(v > 0)) return setErr('Wpisz kwotę odliczenia jednorazowego.'); if (v > ONE_OFF_MAX) return setErr('Odliczenie jednorazowe to najwyżej 5 000 000,00 zł.'); return saveLoss({ ...keep(r), oneOff: { year: oy, amount: v } }).then(done) }
  const dropOneOff = (r: LossRow) => { const { oneOff: _, ...rest } = keep(r); return saveLoss(rest).then(done) }
  const saveFiled = (r: LossRow) => {
    const out: Record<number, number> = {}
    for (const [y, s] of Object.entries(filed)) { if (!s.trim()) continue; const v = amountOf(s); if (Number.isNaN(v)) return setErr(`Kwota za ${y} r. nie jest liczbą.`); out[+y] = v }
    const { filed: _, ...rest } = keep(r)
    return saveLoss({ ...rest, ...(Object.keys(out).length ? { filed: out } : {}) }).then(done)
  }
  const add = async () => {
    const y = +ny, v = amountOf(na)
    if (!Number.isInteger(y) || y < 2000 || y >= year) return setErr(`Rok straty musi być wcześniejszy niż ${year}.`)
    if (!(v >= 1)) return setErr('Wpisz kwotę straty z zeznania, co najmniej 1 zł.')
    const old = saved.get(y)
    const e = await saveLoss({ ...(old ? { oneOff: old.oneOff, filed: old.filed, usedUnknown: old.usedUnknown } : {}), year: y, amount: v, origin: 'zeznanie' })
    setErr(e); if (!e) setNa('')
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
        <div style={{ marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap' }}><button data-loss-confirm={r.lossYear} onClick={() => confirm(r)}>Uwzględnij</button><button onClick={() => open(r, 'amount')}>Popraw kwotę</button></div>
      </div>)}
      {rows.length === 0 && <p className="small muted">Brak strat sprzed {year} r. Stratę z historii aplikacja pokaże tutaj sama; stratę z zeznania (np. obejmującego innego brokera) dodasz poniżej.</p>}
      {rows.length > 0 && <div className="scroll"><table className="t small" data-loss-table><thead><tr><th className="l">Rok</th><th className="r">Kwota</th><th className="l">Źródło</th><th className="r">Wykorzystano do teraz</th><th className="r">W {year} r.</th><th className="r">Zostało</th><th className="l">Wygasa</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.lossYear} data-loss-row={r.lossYear}>
          <td className="l">{r.lossYear}</td><td className="r">{zl(r.amount)}</td>
          <td className="l">{r.origin === 'aplikacja' ? 'z historii' : 'z zeznania'}{!r.confirmed && <span className="warn"> · {r.changedFrom !== undefined ? 'potwierdź ponownie' : 'nieuwzględniona'}</span>}{r.oneOff && <div className="muted">jednorazowo {zl(r.oneOff.amount)} w {r.oneOff.year} r.</div>}</td>
          <td className="r">{r.confirmed ? zl(r.usedBefore) : '—'}</td><td className="r">{r.confirmed && !r.expired ? zl(r.usedThisYear) : '—'}</td><td className="r">{r.confirmed ? zl(r.left) : '—'}</td>
          <td className="l">{r.expired ? <span className="warn">wygasła po {r.expiresAfter}</span> : `po ${r.expiresAfter}`}</td></tr>)}</tbody></table></div>}
      {rows.map(r => <div key={r.lossYear} className="small" data-loss-actions={r.lossYear} style={{ marginTop: 8 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><b>{r.lossYear}:</b>
          {!r.confirmed && !r.expired && <button onClick={() => confirm(r)}>Uwzględnij</button>}
          <button onClick={() => open(r, 'amount')}>Popraw kwotę</button>
          {r.confirmed && !r.expired && <button onClick={() => open(r, 'oneOff')}>Odliczenie jednorazowe…</button>}
          {r.confirmed && <button onClick={() => open(r, 'filed')}>Wpisz odliczenia z zeznań</button>}
          {r.confirmed && r.origin === 'aplikacja' && <button onClick={() => unconfirm(r)}>Cofnij uwzględnienie</button>}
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
        {edit?.year === r.lossYear && edit.kind === 'filed' && <div style={{ marginTop: 6 }}>
          <div className="three">{Array.from({ length: CARRY_YEARS }, (_, i) => r.lossYear + 1 + i).map(y => <label key={y}>Odliczono w PIT-38 za {y} r.<input inputMode="decimal" data-loss-filed={y} value={filed[y] ?? ''} placeholder="wylicza aplikacja" onChange={e => setFiled({ ...filed, [y]: e.target.value })} /></label>)}</div>
          <p className="muted" style={{ margin: '4px 0' }}>Wpisz kwoty faktycznie odliczone w złożonych zeznaniach – mają pierwszeństwo przed wyliczeniem. Puste pole = liczy aplikacja. Gdy wpiszesz kwotę za dany rok dla jednej straty, pozostałe straty w tym roku liczą się jako nieodliczone, dopóki nie wpiszesz ich kwot.</p>
          <div style={{ display: 'flex', gap: 8 }}><button onClick={() => saveFiled(r)}>Zapisz odliczenia z zeznań</button><button onClick={() => setEdit(null)}>Anuluj</button></div></div>}
      </div>)}
      {p.lossWarnings.length > 0 && <div className="small warn" data-loss-warnings style={{ marginTop: 8 }}><b>Do sprawdzenia:</b><ul style={{ margin: '4px 0', paddingLeft: 18 }}>{p.lossWarnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
      {err && <p className="small warn" role="alert" data-loss-error>{err}</p>}
      <div className="three" style={{ marginTop: 10 }}>
        <label>Rok straty<input inputMode="numeric" data-loss-new-year value={ny} onChange={e => setNy(e.target.value)} /></label>
        <label>Strata z zeznania (zł)<input inputMode="decimal" data-loss-new-amount value={na} onChange={e => setNa(e.target.value)} /></label>
        <div style={{ alignSelf: 'end' }}><button onClick={add}>Dodaj stratę z zeznania</button></div></div>
      <p className="small muted">Stratę odlicza się w 5 kolejnych latach: do 50% straty w roku albo jednorazowo do 5 mln zł w jednym z tych lat, a resztę do 50% w pozostałych (art. 9 ust. 3 ustawy o PIT). Odliczenie obniża tylko dochód ze zbycia, nie dywidendy, i nie przekracza dochodu roku. Szacunek, nie doradztwo podatkowe.</p>
    </div>)
}
