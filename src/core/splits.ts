/**
 * Podziały, scalenia akcji i nagłe skoki kursu. Liczbę sztuk zmienia wyłącznie operacja „Podział” potwierdzona przez użytkownika (typ SPLIT);
 * notowania służą tylko do ostrzeżenia. Dwa rodzaje serii:
 *  – surowe (archiwum GPW): kurs sprzed podziału jest w starych sztukach, w dniu podziału skacze o krotność;
 *  – skorygowane (Yahoo, z listą `splits`): kurs sprzed podziału jest już przeliczony na nowe sztuki.
 */
import { qtyAfter, txOrder } from './lots'
import type { Tx } from './types'

export interface SplitEvent { date: string; /** ile nowych sztuk za 1 starą */ ratio: number }
interface P { date: string; value: number }
const day = (s: string) => s.slice(0, 10)
const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5
/** Tyle dni może dzielić datę wpisaną przez użytkownika od daty w notowaniach. */
export const SPLIT_MATCH_DAYS = 7
const SAME = (a: SplitEvent, b: SplitEvent) => daysApart(a.date, b.date) <= SPLIT_MATCH_DAYS && Math.abs(a.ratio / b.ratio - 1) < 0.15

/** Podziały potwierdzone operacjami użytkownika dla symbolu (jedna pozycja na datę, niezależnie od liczby rachunków). */
export function confirmedSplits(tx: Tx[], symbol: string, keep: (account: string) => boolean = () => true): SplitEvent[] {
  const out: SplitEvent[] = []
  for (const t of tx) if (t.type === 'SPLIT' && t.symbol === symbol && keep(t.account) && t.quantity > 0) {
    const e = { date: day(t.date), ratio: t.quantity }
    if (!out.some(x => SAME(x, e))) out.push(e)
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}

const NICE = [2, 3, 4, 5, 10, 20, 25, 50, 100]
/** Od tej krotności zmiana kursu między kolejnymi notowaniami jest „nagłym skokiem”. */
const JUMP = 2
const near = (a: P, b: P) => daysApart(a.date, b.date) <= 10 && a.value > 0 && b.value > 0
const farFrom = (v: number, ref: number) => (v / ref >= JUMP ? 1 : v / ref <= 1 / JUMP ? -1 : 0)
/** Wyskok: kurs daleko od poprzedniego i od następnego (w tę samą stronę) – zaraz wraca, więc to nie podział. */
const isSpike = (ps: P[], i: number) => {
  const a = ps[i - 1], b = ps[i], c = ps[i + 1]
  if (!a || !b || !c || !near(a, b) || !near(b, c)) return false
  const d = farFrom(b.value, a.value)
  return d !== 0 && farFrom(b.value, c.value) === d
}

export interface Jump { date: string; value: number; prevDate: string; prev: number; /** następny kurs wrócił do poprzedniego poziomu */ returned: boolean }
/** Nagłe skoki kursu: co najmniej dwukrotna zmiana między kolejnymi notowaniami. Wyskok z powrotem to jedna pozycja. */
export function quoteJumps(points: P[]): Jump[] {
  const out: Jump[] = []
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!
    if (!near(a, b) || !farFrom(b.value, a.value)) continue
    const returned = isSpike(points, i)
    out.push({ date: b.date, value: b.value, prevDate: a.date, prev: a.value, returned })
    if (returned) i++ // powrót nie jest osobnym skokiem
  }
  return out
}

/** Skok kursu z dnia na dzień o okrągłą krotność (±8%) – możliwy podział albo scalenie. Seria surowa, rosnąco po dacie. */
export function priceJumps(points: P[]): SplitEvent[] {
  const out: SplitEvent[] = []
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    if (!(a.value > 0) || !(b.value > 0) || daysApart(a.date, b.date) > 10) continue
    if (isSpike(points, i) || isSpike(points, i - 1)) continue // wyskok i powrót z niego
    const down = a.value / b.value, up = b.value / a.value
    const n = NICE.find(k => Math.abs(down / k - 1) < 0.08), r = NICE.find(k => Math.abs(up / k - 1) < 0.08)
    if (n) out.push({ date: b.date, ratio: n }); else if (r) out.push({ date: b.date, ratio: 1 / r })
  }
  return out
}

export interface SplitViews {
  /** Kurs w sztukach z danego dnia – do mnożenia przez liczbę sztuk z historii (z operacjami „Podział”). */
  raw: P[]
  /** Kurs ciągły, w dzisiejszych sztukach – do zmiany ceny w okresie. */
  adjusted: P[]
  /** Podziały widoczne w notowaniach, których użytkownik nie potwierdził. */
  pending: SplitEvent[]
  /** Wszystkie podziały widoczne w notowaniach (potwierdzone i nie) – ostrzeżenia sprawdzamy osobno dla każdego rachunku. */
  events: SplitEvent[]
}

/**
 * @param listed podziały podane przez źródło (Yahoo) – wtedy seria jest skorygowana; `undefined` = seria surowa
 */
export function splitViews(points: P[], listed: SplitEvent[] | undefined, confirmed: SplitEvent[]): SplitViews {
  const factor = (events: SplitEvent[], d: string) => events.reduce((f, e) => (e.date > d ? f * e.ratio : f), 1)
  if (listed !== undefined) {
    const real = listed.filter(e => e.ratio !== 1)
    const matched = real.filter(e => confirmed.some(c => SAME(c, e)))
    return { raw: matched.length ? points.map(p => ({ date: p.date, value: p.value * factor(matched, p.date) })) : points, adjusted: points, pending: real.filter(e => !matched.includes(e)), events: real }
  }
  // seria surowa: potwierdzony podział ustawiamy na dzień skoku w notowaniach (użytkownik mógł wpisać datę o kilka dni inną)
  const jumps = priceJumps(points)
  const at = confirmed.map(c => jumps.find(j => SAME(j, c)) ? { date: jumps.find(j => SAME(j, c))!.date, ratio: c.ratio } : c)
  return { raw: points, adjusted: at.length ? points.map(p => ({ date: p.date, value: p.value / factor(at, p.date) })) : points, pending: jumps.filter(j => !confirmed.some(c => SAME(c, j))), events: jumps }
}

export interface SplitHint extends SplitEvent { account: string; symbol: string; currency: string; /** sztuki w historii w dniu podziału */ held: number }
export const hintKey = (h: { account: string; symbol: string; date: string }) => `${h.account}§${h.symbol}§${h.date}`

/** Niepotwierdzone podziały na walorach trzymanych w tym dniu – do pokazania użytkownikowi z przyciskiem potwierdzenia. */
export function splitHints(tx: Tx[], symbol: string, pending: SplitEvent[], keep: (account: string) => boolean, dismissed: string[] = []): SplitHint[] {
  const out: SplitHint[] = []
  if (!pending.length) return out
  const mine = tx.filter(t => t.symbol === symbol && keep(t.account)).sort(txOrder)
  for (const account of new Set(mine.map(t => t.account))) for (const e of pending) {
    const before = mine.filter(t => t.account === account && day(t.date) < e.date)
    const held = before.reduce((q, t) => qtyAfter(q, t), 0)
    const own = mine.some(t => t.account === account && t.type === 'SPLIT' && SAME({ date: day(t.date), ratio: t.quantity }, e))
    const h = { account, symbol, currency: before.at(-1)?.currency ?? 'PLN', held, ...e }
    if (held > 1e-9 && !own && !dismissed.includes(hintKey(h))) out.push(h)
  }
  return out
}

/** Operacja do zapisania po potwierdzeniu ostrzeżenia. */
export function splitTx(h: SplitHint): Tx {
  return { account: h.account, date: `${h.date}T00:00:00.000Z`, type: 'SPLIT', symbol: h.symbol, name: h.symbol, quantity: h.ratio, price: 0, currency: h.currency, fee: 0, amount: 0,
    source: 'manual', note: `${FROM_WARNING} o skoku kursu (${ratioLabel(h.ratio)})` }
}
export const ratioLabel = (r: number) => (r >= 1 ? `1:${+r.toFixed(4)}` : `${+(1 / r).toFixed(4)}:1`)

const FROM_WARNING = 'Podział potwierdzony z ostrzeżenia'
/** Podziały dodane z ostrzeżenia, których notowania już nie pokazują (np. po poprawieniu błędnego kursu) – nadal mnożą sztuki. */
export function orphanSplits(tx: Tx[], views: Map<string, Pick<SplitViews, 'events' | 'raw'>>, keep: (account: string) => boolean): Tx[] {
  return tx.filter(t => {
    const v = t.type === 'SPLIT' && t.note?.startsWith(FROM_WARNING) && keep(t.account) && t.symbol ? views.get(t.symbol) : undefined
    if (!v) return false
    const e = { date: day(t.date), ratio: t.quantity }
    // tylko gdy seria obejmuje dni przed i po podziale – inaczej nic o nim nie wiemy
    return v.raw.some(p => p.date < e.date) && v.raw.some(p => p.date >= e.date) && !v.events.some(x => SAME(x, e))
  })
}
