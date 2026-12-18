const nf0 = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 0 })
const nf2 = new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const zl = (v: number | null | undefined) => (v === null || v === undefined || isNaN(v) ? '—' : `${nf2.format(v)} zł`)
/** Kwota bez groszy – tylko tam, gdzie brakuje miejsca (np. małe kafle mapy). */
export const zl0 = (v: number | null | undefined) => (v === null || v === undefined || isNaN(v) ? '—' : `${nf0.format(v)} zł`)
export const n2 = (v: number | null | undefined) => (v === null || v === undefined || isNaN(v) ? '—' : nf2.format(v))
export const qty = (v: number) => new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 6 }).format(v)
export const pct = (v: number | null | undefined) => (v === null || v === undefined || isNaN(v) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2).replace('.', ',')}%`)
export const date = (s?: string | null) => (s ? s.slice(0, 10) : '—')
export const sign = (v: number | null | undefined) => (v === null || v === undefined ? '' : v < 0 ? 'neg' : v > 0 ? 'pos' : '')

/** Kwota w walucie obcej, np. „12 345,67 USD”. */
export const inCcy = (v: number | null | undefined, ccy: string) => (v === null || v === undefined || isNaN(v) ? '—' : `${nf2.format(v)} ${ccy}`)
