/** Zysk zrealizowany (pozycje zamknięte) i wpływ kursów walut na wartość portfela. */
import type { FX } from './fx'
import type { Holding, TaxEngine } from './tax'
import { lotKey, qtyAfter } from './lots'

export interface Closed {
  key: string; account: string; label: string; symbol: string; name: string
  quantity: number; revenue: number; cost: number; income: number; incomePct: number | null
  /** Dywidendy netto przypadające na sprzedane sztuki (część trzymana nadal ma swoje dywidendy w pozycjach otwartych). */
  dividends: number; first: string; last: string; sales: number
  /** Część papierów nadal jest w portfelu. */
  partial: boolean
  /** Waluta sprzedaży i zysk w niej (null – różne waluty albo partie kupione w innej walucie). */
  currency: string | null; incomeCcy: number | null
  /** Zysk w walucie × kurs NBP z dnia przed każdą sprzedażą (null jak wyżej). Różnica do `income` = wpływ zmiany kursu między zakupem a sprzedażą. */
  incomeAtSaleRate: number | null
  /** Szczegóły sprzedaży: data, zysk w walucie, kurs. */
  detail: { date: string; quantity: number; incomeCcy: number | null; rate: number; income: number }[]
}

/** Zysk zrealizowany na sprzedaży (po prowizjach, w zł po kursach NBP), zgrupowany po rachunku i walorze. Dywidendy osobno. */
/** `year` – tylko sprzedaże i dywidendy z tego roku (jak w PIT-38); bez roku – cały okres. */
export function closedPositions(engine: TaxEngine, keep: (a: string) => boolean, held: Set<string>, year?: number): Closed[] {
  const m = new Map<string, Closed>()
  for (const s of engine.sales) {
    if (!keep(s.account) || (year !== undefined && s.year !== year)) continue
    const key = `${s.account}§${s.symbol}`
    const c = m.get(key) ?? { key, account: s.account, label: engine.label(s.account), symbol: s.symbol, name: engine.names.get(s.symbol) ?? s.symbol,
      quantity: 0, revenue: 0, cost: 0, income: 0, incomePct: null, dividends: 0, first: s.firstLot ?? s.date, last: s.date, sales: 0, partial: held.has(key),
      currency: s.currency, incomeCcy: 0, incomeAtSaleRate: 0, detail: [] }
    if (c.currency !== s.currency || s.incomeCcy === null || c.incomeCcy === null) { c.currency = c.currency === s.currency ? c.currency : null; c.incomeCcy = null; c.incomeAtSaleRate = null }
    else { c.incomeCcy += s.incomeCcy; c.incomeAtSaleRate! += s.incomeCcy * s.rate }
    c.detail.push({ date: s.date, quantity: s.quantity, incomeCcy: s.incomeCcy, rate: s.rate, income: s.income })
    c.quantity += s.quantity; c.revenue += s.revenue; c.cost += s.cost; c.income += s.income; c.sales++
    if ((s.firstLot ?? s.date) < c.first) c.first = s.firstLot ?? s.date
    if (s.date > c.last) c.last = s.date
    m.set(key, c)
  }
  // dywidenda należy do sztuk trzymanych w dniu wypłaty: do pozycji zamkniętej trafia tylko część przypadająca na sztuki już sprzedane
  // (FIFO: w portfelu zostają najmłodsze partie, więc z trzymanych wtedy sztuk nadal otwarte są partie kupione do dnia wypłaty)
  const trades = new Map<string, ReturnType<TaxEngine['trades']>>()
  for (const t of engine.trades()) { const k = lotKey(t.account, t.symbol); if (m.has(k)) (trades.get(k) ?? trades.set(k, []).get(k)!).push(t) }
  const soldShare = (key: string, when: string) => {
    const d = when.slice(0, 10)
    let held = 0, later = 1
    for (const t of trades.get(key) ?? []) { if (t.date.slice(0, 10) <= d) held = qtyAfter(held, t); else if (t.type === 'SPLIT' && t.quantity > 0) later *= t.quantity }
    if (!(held > 1e-9)) return 1 // wypłata po sprzedaży całości (dzień ustalenia prawa był wcześniej)
    const still = (engine.lots.get(key) ?? []).filter(l => l.date.slice(0, 10) <= d).reduce((q, l) => q + l.qty, 0) / later
    return Math.min(1, Math.max(0, (held - still) / held))
  }
  for (const e of engine.cash) {
    if (!keep(e.account) || !e.symbol || (e.type !== 'DIVIDEND' && e.type !== 'WHT') || (year !== undefined && e.year !== year)) continue
    const c = m.get(`${e.account}§${e.symbol}`)
    if (c) c.dividends += e.pln * soldShare(c.key, e.date)
  }
  return [...m.values()].map(c => ({ ...c, incomePct: c.cost > 0 ? (c.income / c.cost) * 100 : null })).sort((a, b) => b.last.localeCompare(a.last))
}

export interface CurrencyRow {
  currency: string
  /** Wartość w zł narażona na kurs tej waluty (ekspozycja ekonomiczna: np. ETF na S&P 500 kupiony w zł to nadal USD). */
  value: number
  share: number
  /** Zmiana wartości portfela, gdy kurs waluty do złotego zmieni się o −10%. */
  minus10: number
}
/** #218: wpływ zmiany kursu od zakupu – grupowany według waluty, w której kupiono, niezależnie od ekspozycji. */
export interface BoughtRow { currency: string; sinceBuy: number }

/**
 * Ekspozycja walutowa i wpływ kursu.
 * - `rows`: wartość pozycji według waluty ekspozycji z klasyfikacji + wolne środki według waluty,
 * - `bought`: według waluty zakupu, dla pozycji kupionych w walucie obcej = koszt w walucie × (kurs dziś − kurs zakupu).
 */
export function currencyExposure(engine: TaxEngine, holdings: (Holding & { exposure: string })[], cash: { currency: string; pln: number }[], fx: FX, keep: (a: string) => boolean, today = new Date().toISOString()): { rows: CurrencyRow[]; bought: BoughtRow[] } {
  const val = new Map<string, number>(), since = new Map<string, number>()
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v)
  for (const h of holdings) if (keep(h.account) && h.value !== null) add(val, h.exposure || 'PLN', h.value)
  for (const c of cash) add(val, c.currency, c.pln)
  for (const [key, lots] of engine.lots) {
    if (!keep(key.split('§')[0])) continue
    for (const l of lots) {
      if (l.currency === 'PLN' || l.qty <= 0) continue
      let now: number
      try { now = fx.rate(l.currency, today, false) } catch { continue }
      add(since, l.currency, l.qty * l.unitCcy * now - l.qty * l.unitPln)
    }
  }
  const total = [...val.values()].reduce((s, v) => s + v, 0)
  return { rows: [...val].map(([currency, value]) => ({ currency, value, share: total ? (value / total) * 100 : 0, minus10: currency === 'PLN' ? 0 : -0.1 * value })).sort((a, b) => b.value - a.value),
    bought: [...since].map(([currency, sinceBuy]) => ({ currency, sinceBuy })).sort((a, b) => Math.abs(b.sinceBuy) - Math.abs(a.sinceBuy)) }
}
