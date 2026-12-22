/** Odczyt wartości komórek według formatu wskazanego (albo wykrytego) dla całej kolumny. */
import { warsawInstant, warsawWall } from '../core/bookDay'
import { cellText } from './read'

export type Decimal = ',' | '.'
export type DateOrder = 'ymd' | 'dmy' | 'mdy'
export const DATE_ORDER_PL: Record<DateOrder, string> = { ymd: 'rok-miesiąc-dzień (2026-03-10)', dmy: 'dzień.miesiąc.rok (10.03.2026)', mdy: 'miesiąc/dzień/rok (03/10/2026)' }

/**
 * Liczba z komórki przy znanym separatorze dziesiętnym. Dopuszcza spacje, symbole i kody walut, nawiasy albo minus na końcu
 * jako liczbę ujemną oraz separator tysięcy (zawsze grupy po 3 cyfry). `null` = pusta komórka, `NaN` = nie da się odczytać.
 */
export function parseNumber(x: unknown, decimal: Decimal): number | null {
  if (typeof x === 'number') return Number.isFinite(x) ? x : NaN
  let s = cellText(x)
  if (!s) return null
  let neg = false
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1) }
  s = s.replace(/[\s\u00a0\u202f'’]/g, '').replace(/[−–]/g, '-')
  s = s.replace(/^[A-Za-złŁ$€£]+|[A-Za-złŁ$€£%]+$/g, '')
  if (/-$/.test(s)) { neg = !neg; s = s.slice(0, -1) }
  if (/^-/.test(s)) { neg = !neg; s = s.slice(1) } else if (/^\+/.test(s)) s = s.slice(1)
  const thousands = decimal === ',' ? '.' : ','
  const [int, frac, ...rest] = s.split(decimal)
  if (rest.length || int === undefined) return NaN
  if (int.includes(thousands) && !/^\d{1,3}(?:[.,]\d{3})+$/.test(int)) return NaN
  const digits = int.split(thousands).join('')
  if (!/^\d*$/.test(digits) || (frac !== undefined && !/^\d*$/.test(frac)) || (!digits && !frac)) return NaN
  const n = Number(`${digits || '0'}.${frac || '0'}`)
  return neg ? -n : n
}

/** Separator dziesiętny kolumn liczbowych: rozstrzygają wartości z oboma znakami albo z częścią po znaku inną niż 3 cyfry. */
export function detectDecimal(values: unknown[]): { decimal: Decimal; sure: boolean } {
  let comma = 0, dot = 0
  for (const v of values) {
    if (typeof v === 'number') continue
    const s = cellText(v).replace(/[^\d.,]/g, '')
    const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.')
    if (lc >= 0 && ld >= 0) { if (lc > ld) comma += 2; else dot += 2 }
    else if (lc >= 0) { if (s.split(',').length > 2) dot += 2; else if (s.length - lc - 1 !== 3) comma++ }
    else if (ld >= 0) { if (s.split('.').length > 2) comma += 2; else if (s.length - ld - 1 !== 3) dot++ }
  }
  return { decimal: dot > comma ? '.' : ',', sure: comma !== dot || (comma === 0 && values.every(v => typeof v === 'number' || !/[.,]/.test(cellText(v)))) }
}

export interface DateParts { y: number; mo: number; d: number; h?: number; mi?: number; s?: number }
const pad = (n: number) => String(n).padStart(2, '0')
/** Zapis jak w szablonie CSV aplikacji (czas polski): RRRR-MM-DD albo RRRR-MM-DD GG:MM:SS. */
export const dateText = (p: DateParts) => `${String(p.y).padStart(4, '0')}-${pad(p.mo)}-${pad(p.d)}${p.h === undefined ? '' : ` ${pad(p.h)}:${pad(p.mi ?? 0)}:${pad(p.s ?? 0)}`}`

const fromWall = (iso: string, time: boolean): DateParts => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(iso)!
  return time ? { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5], s: +m[6] } : { y: +m[1], mo: +m[2], d: +m[3] }
}

/**
 * Data z komórki. Tekst bez strefy to czas polski (jak w całej aplikacji); zapis ze strefą (…Z, +02:00) jest przeliczany na czas polski.
 * Komórka-data z arkusza niesie godzinę wprost. `null` = pusta, `undefined` = nie da się odczytać w tym układzie.
 */
export function parseDate(x: unknown, order: DateOrder): DateParts | null | undefined {
  if (x instanceof Date) {
    if (isNaN(x.getTime())) return undefined
    const time = !!(x.getUTCHours() || x.getUTCMinutes() || x.getUTCSeconds())
    return fromWall(x.toISOString(), time)
  }
  // liczba w kolumnie dat arkusza = numer dnia Excela (1900-01-01 = 1)
  if (typeof x === 'number') {
    if (!(x > 20000 && x < 80000)) return undefined
    const ms = Math.round((x - 25569) * 86_400_000)
    return fromWall(new Date(ms).toISOString(), x % 1 !== 0)
  }
  const s = cellText(x)
  if (!s) return null
  const zoned = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.exec(s)
  if (zoned) {
    if (order !== 'ymd') return undefined
    const t = Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
    return Number.isFinite(t) ? fromWall(warsawWall(new Date(t).toISOString()), true) : undefined
  }
  let a: string, b: string, c: string, rest: string
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(s)
  if (compact) { if (order !== 'ymd') return undefined; [, a, b, c] = compact; rest = '' }
  else {
    const m = /^(\d{1,4})([.\-/])(\d{1,2})\2(\d{1,4})\.?(?:[ T,]+(.*))?$/.exec(s)
    if (!m) return undefined
    a = m[1]; b = m[3]; c = m[4]; rest = (m[5] ?? '').trim()
  }
  let y: number, mo: number, d: number
  if (order === 'ymd') { if (a.length !== 4) return undefined; y = +a; mo = +b; d = +c }
  else {
    if (a.length > 2 || (c.length !== 4 && c.length !== 2)) return undefined
    y = c.length === 2 ? 2000 + +c : +c
    if (order === 'dmy') { d = +a; mo = +b } else { mo = +a; d = +b }
  }
  const out: DateParts = { y, mo, d }
  if (rest) {
    const t = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?\s*(am|pm)?$/i.exec(rest)
    if (!t) return undefined
    let h = +t[1]
    if (t[4]) { if (h < 1 || h > 12) return undefined; h = (h % 12) + (t[4].toLowerCase() === 'pm' ? 12 : 0) }
    out.h = h; out.mi = +t[2]; out.s = +(t[3] ?? 0)
  }
  // data i godzina muszą istnieć w czasie polskim (30 lutego, godzina 25, noc zmiany czasu na letni)
  return warsawInstant(out.y, out.mo, out.d, out.h ?? 12, out.mi ?? 0, out.s ?? 0) ? out : undefined
}

/** Układ daty, w którym da się odczytać najwięcej wartości. `ambiguous` – dzień i miesiąc można zamienić miejscami bez błędu. */
export function detectDateOrder(values: unknown[]): { order: DateOrder; ambiguous: boolean; readable: number; total: number } {
  const vals = values.filter(v => cellText(v) !== '')
  const count = (o: DateOrder) => vals.filter(v => parseDate(v, o)).length
  const n = { ymd: count('ymd'), dmy: count('dmy'), mdy: count('mdy') }
  const order: DateOrder = n.ymd >= n.dmy && n.ymd >= n.mdy ? 'ymd' : n.dmy >= n.mdy ? 'dmy' : 'mdy'
  const texts = vals.filter(v => typeof v === 'string')
  const ambiguous = order !== 'ymd' && n.dmy === n.mdy && texts.length > 0
  return { order, ambiguous, readable: n[order], total: vals.length }
}

const SYMBOL: Record<string, string> = { 'zł': 'PLN', 'zl': 'PLN', '$': 'USD', '€': 'EUR', '£': 'GBP' }
/** Kod waluty z komórki: „PLN”, „pln”, „zł” albo kwota z walutą („12,40 EUR”, „$5”). */
export function parseCurrency(x: unknown): string | null {
  const s = cellText(x)
  if (!s) return null
  const sym = Object.keys(SYMBOL).find(k => s.toLowerCase().includes(k))
  if (/^[A-Za-z]{3}$/.test(s)) return s.toUpperCase()
  const code = /(?:^|[^A-Za-z])([A-Z]{3})(?:$|[^A-Za-z])/.exec(s)
  if (code) return code[1]
  return sym ? SYMBOL[sym] : null
}
