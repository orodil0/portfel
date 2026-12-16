/**
 * Wycena portfela w czasie i stopa zwrotu ważona czasem (TWR) – do porównań z benchmarkiem (etap 3).
 * Pozycje bez notowań wyceniane są po koszcie zakupu (płasko) – liczba takich pozycji trafia do wyniku.
 */
import type { Tx } from './types'
import type { FX } from './fx'
import type { Point } from './sources/types'

export type PriceAt = (symbol: string, date: string) => { value: number; currency: string } | null
export interface ValuePoint { date: string; value: number; flow: number
  /** Pojedyncze przepływy z datą operacji (zł) – do przeliczenia na inną walutę po kursie z dnia operacji (#65). */
  flows?: { date: string; amount: number }[] }

const day = (s: string) => s.slice(0, 10)
const addDays = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

/** Daty co `step` dni od `from` do `to` włącznie (ostatnia zawsze = `to`). */
export function sampleDates(from: string, to: string, step = 7): string[] {
  const out: string[] = []
  for (let d = day(from); d < day(to); d = addDays(d, step)) out.push(d)
  out.push(day(to))
  return out
}

/** Ostatnia wartość nie późniejsza niż `date`, najwyżej `maxAge` dni wstecz. Punkty posortowane rosnąco. */
export function pointAt(points: Point[], date: string, maxAge = 10): number | null {
  let lo = 0, hi = points.length - 1, best = -1
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (points[mid].date <= date) { best = mid; lo = mid + 1 } else hi = mid - 1 }
  if (best < 0) return null
  return (Date.parse(date) - Date.parse(points[best].date)) / 864e5 <= maxAge ? points[best].value : null
}

/**
 * #66: kontrola podziałów akcji. Kurs z pliku notowań sprzed podziału jest przeliczony na nowe sztuki, a liczba sztuk
 * w historii operacji sprzed podziału – nie. Dla waloru trzymanego przed podziałem notowania sprzed (ostatniego takiego) podziału
 * nie nadają się do mnożenia przez liczbę sztuk: zwracamy datę, od której seria jest uzgodniona (null = bez przerwy).
 */
export function splitBreak(splits: { date: string; ratio: number }[] | undefined, firstTrade: string | undefined): string | null {
  if (!splits?.length || !firstTrade) return null
  const after = splits.filter(s => s.date > firstTrade.slice(0, 10) && s.ratio !== 1).map(s => s.date).sort()
  return after.at(-1) ?? null
}

/**
 * Zmiana ceny waloru w okresie – ale nie wcześniej niż od pierwszego zakupu trzymanej pozycji.
 * Walor kupiony w trakcie okresu nie dostaje wyniku za czas, gdy go nie było w portfelu.
 * @param rate kurs waluty notowania na dzień (1 dla PLN). Zwraca % i faktyczny początek pomiaru.
 */
export function heldReturn(points: Point[], from: string, firstLot: string | undefined, rate: (d: string) => number = () => 1): { ret: number; since: string; line: Point[] } | null {
  const bought = firstLot?.slice(0, 10)
  const since = bought && bought > from ? bought : from
  const p0 = pointAt(points, since, 10), p1 = points.at(-1)
  if (!p0 || !p1 || p1.date < since) return null
  return { ret: ((p1.value * rate(p1.date)) / (p0 * rate(since)) - 1) * 100, since, line: points.filter(p => p.date >= since) }
}

/**
 * Wartość wybranych rachunków (papiery + gotówka, w PLN) w podanych dniach oraz przepływy zewnętrzne od poprzedniej daty.
 * Przepływ = wpłata/wypłata, bilans otwarcia (papiery wniesione), a gdy `whole` = false także przelew własny.
 */
export function valueSeries(tx: Tx[], keep: (a: string) => boolean, priceAt: PriceAt, fx: FX, dates: string[], whole: boolean,
  /** Ostatnia znana cena waloru bez notowań historycznych: wartość między zakupem a tą ceną rozkładamy liniowo (szacunek zamiast skoku w ostatnim dniu). */
  lastKnown?: (symbol: string) => { value: number; currency: string; date: string } | null) {
  const rates = new Map<string, number>()
  const rate = (c: string, d: string) => { const k = c + d; let r = rates.get(k); if (r === undefined) { r = fx.rate(c, d, false); rates.set(k, r) } return r }
  const sorted = tx.filter(t => keep(t.account)).sort((a, b) => a.date.localeCompare(b.date))
  const qty = new Map<string, number>(), cost = new Map<string, number>(), cash = new Map<string, number>()
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v)
  const atCost = new Set<string>()
  const firstBuy = new Map<string, string>()
  const out: ValuePoint[] = []
  let i = 0
  for (const d of dates) {
    let flow = 0
    const flows: { date: string; amount: number }[] = []
    const ext = (date: string, amount: number) => { flow += amount; flows.push({ date, amount }) }
    for (; i < sorted.length && day(sorted[i].date) <= d; i++) {
      const t = sorted[i], s = t.symbol ?? '?', r = rate(t.currency, day(t.date))
      if (t.type === 'BUY') {
        const v = (t.quantity * t.price + t.fee) * r
        add(qty, s, t.quantity); add(cost, s, v)
        if (!firstBuy.has(s) || (qty.get(s) ?? 0) - t.quantity < 1e-9) firstBuy.set(s, day(t.date))
        if (t.source === 'opening') ext(day(t.date), v); else add(cash, t.currency, -(t.quantity * t.price + t.fee))
      } else if (t.type === 'SELL') {
        const q = qty.get(s) ?? 0
        if (q > 1e-9) add(cost, s, -(cost.get(s) ?? 0) * Math.min(1, t.quantity / q))
        add(qty, s, -t.quantity); add(cash, t.currency, t.quantity * t.price - t.fee)
      } else {
        add(cash, t.currency, t.amount)
        if (t.type === 'DEPOSIT' || t.type === 'WITHDRAWAL' || (t.type === 'TRANSFER' && !whole)) ext(day(t.date), t.amount * r)
      }
    }
    let value = 0
    for (const [s, q] of qty) {
      if (Math.abs(q) < 1e-9) continue
      const p = priceAt(s, d)
      if (p) value += q * p.value * rate(p.currency, d)
      else {
        const c = cost.get(s) ?? 0, k = lastKnown?.(s), f = firstBuy.get(s)
        atCost.add(s)
        if (k && f && k.date > f && d > f) {
          const now = q * k.value * rate(k.currency, k.date)
          value += c + (now - c) * Math.min(1, (Date.parse(d) - Date.parse(f)) / (Date.parse(k.date) - Date.parse(f)))
        } else value += c
      }
    }
    for (const [c, v] of cash) if (Math.abs(v) > 0.005) value += v * rate(c, d)
    out.push({ date: d, value, flow, flows })
  }
  return { points: out, atCost: [...atCost] }
}

/**
 * Wartość i „wpłacone netto” w walucie widoku (#65). Wartość przeliczamy po kursie z dnia próbki, a kapitał tak:
 * wartość z początku okresu zamrożona po kursie z pierwszego dnia, każdy przepływ po kursie z dnia operacji.
 * Dzięki temu sama zmiana kursu jest wynikiem, a nie „wypłatą”. `rate(d)` = ile zł za jednostkę waluty w dniu d.
 */
export function inCurrency(points: ValuePoint[], rate: (date: string) => number): { value: Point[]; paid: Point[] } {
  const value: Point[] = [], paid: Point[] = []
  let p = 0
  points.forEach((pt, i) => {
    if (!i) p = pt.value / rate(pt.date)
    else for (const f of pt.flows ?? [{ date: pt.date, amount: pt.flow }]) p += f.amount / rate(f.date)
    value.push({ date: pt.date, value: pt.value / rate(pt.date) }); paid.push({ date: pt.date, value: p })
  })
  return { value, paid }
}

/**
 * Rachunki znane tylko z raportów brokera (bez historii operacji): wartość w podanych dniach = wycena z raportu,
 * a między raportami – liniowo między sąsiednimi wycenami (szacunek). Historia wpłat jest nieznana, więc pierwsze pojawienie się rachunku w okresie liczymy
 * jak wpłatę (inaczej cała jego wartość wyglądałaby na zysk); późniejsze zmiany wyceny trafiają do wyniku.
 */
export function reportedSeries(accounts: { points: Point[] }[], dates: string[]): ValuePoint[] {
  const out: ValuePoint[] = dates.map(date => ({ date, value: 0, flow: 0, flows: [] }))
  for (const a of accounts) {
    const pts = [...a.points].sort((x, y) => x.date.localeCompare(y.date))
    if (!pts.length) continue
    let j = -1, seen = false
    dates.forEach((d, i) => {
      while (j + 1 < pts.length && pts[j + 1].date <= d) j++
      if (j < 0) return
      // między dwoma raportami wartość rozkładamy liniowo – bez tego cała zmiana z miesięcy wyglądałaby jak skok w dniu raportu
      const a0 = pts[j], a1 = pts[j + 1]
      const k = a1 ? (Date.parse(d) - Date.parse(a0.date)) / (Date.parse(a1.date) - Date.parse(a0.date)) : 0
      out[i].value += a0.value + (a1 ? (a1.value - a0.value) * k : 0)
      if (!seen && i > 0) { const first = pts[0]; out[i].flow += first.value; out[i].flows!.push({ date: first.date, amount: first.value }) }
      seen = true
    })
  }
  return out
}
/** Suma dwóch szeregów na tych samych datach (operacje + rachunki z raportów). */
export const addSeries = (a: ValuePoint[], b: ValuePoint[]): ValuePoint[] =>
  a.map((p, i) => ({ date: p.date, value: p.value + (b[i]?.value ?? 0), flow: p.flow + (b[i]?.flow ?? 0), flows: [...(p.flows ?? []), ...(b[i]?.flows ?? [])] }))

/** TWR: przepływ traktowany jak wniesiony na początku okresu. Zwraca skumulowany wynik w % dla każdej daty. */
export function twr(points: ValuePoint[]): Point[] {
  const out: Point[] = []
  let acc = 1
  points.forEach((p, i) => {
    if (i > 0) { const base = points[i - 1].value + p.flow; if (base > 1e-6 && p.value >= 0) acc *= p.value / base }
    out.push({ date: p.date, value: (acc - 1) * 100 })
  })
  return out
}

/** Zysk w zł w okresie: wartość końcowa − początkowa − przepływy w trakcie. */
export function periodGain(points: ValuePoint[]): number {
  if (points.length < 2) return 0
  return points[points.length - 1].value - points[0].value - points.slice(1).reduce((s, p) => s + p.flow, 0)
}
