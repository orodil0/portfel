import type { Point } from './types'

/** Skumulowana zmiana % od pierwszego punktu, z przeliczeniem na PLN (fx: kurs waluty na dany dzień). */
export function cumulativePln(points: Point[], fx: (date: string) => number = () => 1): Point[] {
  if (!points.length) return []
  const base = points[0].value * fx(points[0].date)
  return points.map(p => ({ date: p.date, value: (p.value * fx(p.date) / base - 1) * 100 }))
}
/** Wycina okres [from, to] i liczy wynik względem pierwszego dnia okresu. */
export function periodReturn(points: Point[], from: string, to: string, fx?: (d: string) => number): number {
  const s = points.filter(p => p.date >= from && p.date <= to)
  if (s.length < 2) return NaN
  const c = cumulativePln(s, fx)
  return c[c.length - 1].value
}
