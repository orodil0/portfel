/** #02: wyszukiwanie i filtry historii operacji. Czysta logika bez bazy i ekranu. */
import { BROKER_SOURCE_LABEL } from '../brokers/info'
import { TX_PL, type Tx } from './types'

export const SOURCE_PL: Record<Tx['source'], string> = { xtb: 'XTB', csv: 'CSV', manual: 'Ręcznie', opening: 'bilans otwarcia', ...BROKER_SOURCE_LABEL } as Record<Tx['source'], string>

/** Małe litery bez polskich znaków, jeden rodzaj minusa, liczby bez spacji między cyframi. */
export const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l').replace(/−/g, '-')
  .replace(/(\d)[\s\u00a0\u202f](?=\d)/g, '$1')

const num = (n: number | undefined) => (!n ? [] : [String(n), n.toFixed(2), n.toFixed(2).replace('.', ','), String(n).replace('.', ',')])

/** Kwota operacji: wartość transakcji dla kupna i sprzedaży, w pozostałych kwota na rachunku. */
export const txValue = (t: Tx) => (t.type === 'BUY' || t.type === 'SELL' ? t.quantity * t.price : t.amount)

export interface Meta { accountLabel: string; wrapper: string; cls: string }
export interface Indexed extends Meta { t: Tx; text: string }

export function buildIndex(tx: Tx[], meta: (t: Tx) => Meta): Indexed[] {
  return tx.map(t => {
    const m = meta(t), d = t.date.slice(0, 10)
    const parts = [TX_PL[t.type], t.type, t.symbol, t.name, t.isin, t.note, t.source, SOURCE_PL[t.source], m.accountLabel, m.wrapper, m.cls, t.currency,
      d, `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`, ...num(t.amount), ...num(t.quantity), ...num(t.price), ...num(txValue(t))]
    return { ...m, t, text: normalize(parts.filter(Boolean).join(' | ')) }
  })
}

export interface Filters {
  q: string; name: string; cls: string; type: string; from: string; to: string; account: string; wrapper: string; currency: string; source: string; min: string; max: string; oldest: boolean
}
export const NO_FILTERS: Filters = { q: '', name: '', cls: '', type: '', from: '', to: '', account: '', wrapper: '', currency: '', source: '', min: '', max: '', oldest: false }

const amount = (s: string) => { const v = Number(s.replace(/\s/g, '').replace(',', '.')); return s.trim() === '' || !Number.isFinite(v) ? null : Math.abs(v) }

/** Wszystkie warunki łącznie (AND); słowa wyszukiwania też. Kolejność: data malejąco (albo rosnąco), przy równej dacie nowszy wpis pierwszy. */
export function search(index: Indexed[], f: Filters): Tx[] {
  const words = normalize(f.q).split(/\s+/).filter(Boolean), name = normalize(f.name.trim())
  // odwrócony zakres dat zamieniamy miejscami zamiast pokazywać pustą listę
  const [from, to] = f.from && f.to && f.from > f.to ? [f.to, f.from] : [f.from, f.to]
  const min = amount(f.min), max = amount(f.max)
  return index.filter(x => {
    const { t } = x, d = t.date.slice(0, 10), v = Math.abs(txValue(t))
    return (!f.account || t.account === f.account) && (!f.type || t.type === f.type) && (!f.cls || x.cls === f.cls) && (!f.wrapper || x.wrapper === f.wrapper)
      && (!f.currency || t.currency === f.currency) && (!f.source || t.source === f.source) && (!from || d >= from) && (!to || d <= to)
      && (min === null || v >= min) && (max === null || v <= max)
      && (!name || normalize(`${t.symbol ?? ''} ${t.name ?? ''}`).includes(name)) && words.every(w => x.text.includes(w))
  }).map(x => x.t).sort((a, b) => (f.oldest ? 1 : -1) * a.date.localeCompare(b.date) || (b.id ?? 0) - (a.id ?? 0))
}
