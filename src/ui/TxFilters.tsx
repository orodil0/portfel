/** #02: rozbudowane filtry historii i chipy aktywnych filtrów. */
import { TX_PL, WRAPPERS, type Tx } from '../core/types'
import { NO_FILTERS, SOURCE_PL, type Filters } from '../core/txSearch'
import { date } from '../fmt'
import { localDay } from '../core/day'

type Set = (patch: Partial<Filters>) => void
const PERIODS: [string, (y: number, today: string) => [string, string]][] = [
  ['ten rok', y => [`${y}-01-01`, '']], ['poprzedni rok', y => [`${y - 1}-01-01`, `${y - 1}-12-31`]],
  ['12 mies.', (y, today) => [`${y - 1}${today.slice(4)}`, '']],
]
const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, 'pl'))

export function TxFilters({ f, set, tx, classes, count, wide }: { f: Filters; set: Set; tx: Tx[]; classes: string[]; count: number; /** 17b: w kolumnie obok listy filtry są stale rozwinięte */ wide?: boolean }) {
  const today = localDay()
  const select = (label: string, value: string, options: [string, string][], key: keyof Filters) => (
    <label>{label}<select value={value} onChange={e => set({ [key]: e.target.value })}><option value="">wszystkie</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>)
  return (
    <details className="card" id="tx-filtry" open={wide ? true : undefined}><summary>Filtry{count > 0 ? ` (${count})` : ''}</summary>
      <label>Tytuł lub nazwa waloru<input list="tx-walory" value={f.name} onChange={e => set({ name: e.target.value })} /></label>
      <datalist id="tx-walory">{uniq(tx.flatMap(t => [t.symbol, t.name])).map(s => <option key={s} value={s} />)}</datalist>
      <div className="two">
        {select('Klasa aktywów', f.cls, classes.map(c => [c, c]), 'cls')}
        {select('Rodzaj operacji', f.type, uniq(tx.map(t => t.type)).map(t => [t, TX_PL[t as Tx['type']]]), 'type')}
        {select('Typ rachunku', f.wrapper, WRAPPERS.map(w => [w, w]), 'wrapper')}
        {select('Waluta', f.currency, uniq(tx.map(t => t.currency)).map(c => [c, c]), 'currency')}
        {select('Źródło', f.source, uniq(tx.map(t => t.source)).map(s => [s, SOURCE_PL[s as Tx['source']]]), 'source')}
        <label>Kolejność<select value={f.oldest ? 'old' : 'new'} onChange={e => set({ oldest: e.target.value === 'old' })}><option value="new">od najnowszych</option><option value="old">od najstarszych</option></select></label>
      </div>
      <div className="seg" role="group" aria-label="Okres operacji">{PERIODS.map(([l, range]) => { const [from, to] = range(+today.slice(0, 4), today); const on = f.from === from && f.to === to; return (
        <button key={l} className={on ? 'on' : ''} aria-pressed={on} onClick={() => set(on ? { from: '', to: '' } : { from, to })}>{l}</button>) })}</div>
      <div className="two">
        <label>Data od<input type="date" value={f.from} onChange={e => set({ from: e.target.value })} /></label>
        <label>Data do<input type="date" value={f.to} onChange={e => set({ to: e.target.value })} /></label>
        <label>Kwota od<input inputMode="decimal" value={f.min} onChange={e => set({ min: e.target.value })} /></label>
        <label>Kwota do<input inputMode="decimal" value={f.max} onChange={e => set({ max: e.target.value })} /></label>
      </div>
    </details>)
}

/** Aktywne filtry (poza polem wyszukiwania) – każdy do zdjęcia osobno i „Wyczyść wszystko”. */
export function activeChips(f: Filters, accountLabel: (a: string) => string): [string, Partial<Filters>][] {
  const out: [string, Partial<Filters>][] = []
  if (f.account) out.push([`Rachunek: ${accountLabel(f.account)}`, { account: '' }])
  if (f.name) out.push([`Walor: ${f.name}`, { name: '' }])
  if (f.cls) out.push([`Klasa: ${f.cls}`, { cls: '' }])
  if (f.type) out.push([`Rodzaj: ${TX_PL[f.type as Tx['type']]}`, { type: '' }])
  if (f.wrapper) out.push([`Typ: ${f.wrapper}`, { wrapper: '' }])
  if (f.currency) out.push([`Waluta: ${f.currency}`, { currency: '' }])
  if (f.source) out.push([`Źródło: ${SOURCE_PL[f.source as Tx['source']]}`, { source: '' }])
  if (f.from) out.push([`Od ${date(f.from)}`, { from: '' }])
  if (f.to) out.push([`Do ${date(f.to)}`, { to: '' }])
  if (f.min) out.push([`Kwota od ${f.min}`, { min: '' }])
  if (f.max) out.push([`Kwota do ${f.max}`, { max: '' }])
  return out
}
export const clearFilters = (): Filters => ({ ...NO_FILTERS })
