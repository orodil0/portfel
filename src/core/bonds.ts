import { fileSymbol } from './paperId'
/** Detaliczne obligacje skarbowe (seria = typ + MMRR wykupu). Cena emisyjna 100 zł, okres wg typu. */
export const BOND_TERM_MONTHS: Record<string, number> = { OTS: 3, ROR: 12, DOR: 24, DOS: 24, TOS: 36, COI: 48, ROS: 72, EDO: 120, ROD: 144 }
export const BOND_NOMINAL = 100
const SERIES = /^(OTS|ROR|DOR|DOS|TOS|COI|ROS|EDO|ROD)(\d{2})(\d{2})$/

/** Typ, miesiąc wykupu i szacowany miesiąc zakupu (wykup − okres). null, gdy to nie seria obligacji detalicznych. */
export function bondInfo(symbol: string): { type: string; maturity: string; bought: string } | null {
  const m = SERIES.exec(fileSymbol(symbol).toUpperCase().trim())
  if (!m) return null
  const [, type, mm, yy] = m
  const total = (2000 + +yy) * 12 + (+mm - 1) - BOND_TERM_MONTHS[type]
  const ym = (t: number) => `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`
  return { type, maturity: ym((2000 + +yy) * 12 + (+mm - 1)), bought: `${ym(total)}-01` }
}

/** Średni wynik roczny (składany) od daty zakupu; null, gdy brak danych lub < 30 dni. */
export function annualized(value: number, cost: number, from: string, to = new Date().toISOString()): number | null {
  const days = (Date.parse(to) - Date.parse(from)) / 864e5
  if (!(cost > 0) || !(value > 0) || !(days >= 30)) return null
  return (Math.pow(value / cost, 365 / days) - 1) * 100
}
