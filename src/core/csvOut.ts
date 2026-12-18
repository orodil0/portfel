/**
 * A19: jedna funkcja zapisu pola dla wszystkich eksportów CSV.
 * – separator, cudzysłów i znak nowej linii w treści nie przesuwają kolumn (pole w cudzysłowach, cudzysłów podwojony);
 * – tekst, który arkusz kalkulacyjny potraktowałby jak formułę (początek =, +, -, −, @, tabulator, powrót karetki),
 *   dostaje z przodu apostrof. Liczby – także ujemne i zapisane po polsku („-1 234,56”) – zostają liczbami.
 */
const NUMERIC = /^[-+\u2212]?\d[\d \u00a0\u202f]*([.,]\d+)?%?$/
const FORMULA = /^[=+\-\u2212@\t\r]/

export function csvField(v: unknown, sep = ';'): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''
  let s = String(v)
  if (FORMULA.test(s) && !NUMERIC.test(s)) s = "'" + s
  return s.includes(sep) || /["\n\r]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s
}
export const csvLine = (cells: unknown[], sep = ';') => cells.map(c => csvField(c, sep)).join(sep)
/** Cały plik: BOM (polskie znaki w Excelu), nagłówek i wiersze. */
export const csvFile = (head: string[], rows: unknown[][], sep = ';') => '\ufeff' + [head, ...rows].map(r => csvLine(r, sep)).join('\n')
