import type { Price, Snapshot } from './types'
import type { FX } from './fx'
import type { Holding, TaxEngine } from './tax'

/** Pozycje rachunku znanego tylko z raportu. Koszt z raportu, gdy jest; bez niego wynik na pozycji jest nieznany.
 *  Pozycja bez ceny w raporcie bierze cenę z tabeli cen (np. wpisaną ręcznie), gdy jest podana. */
export function reportHoldings(s: Snapshot, engine: TaxEngine, fx: FX, prices?: Map<string, Price>, today = new Date().toISOString()): Holding[] {
  const agg = new Map<string, Holding>()
  for (const p of s.positions) {
    const rate = p.valueCurrency === 'PLN' ? 1 : fx.rate(p.valueCurrency, s.asOf, false)
    const h = agg.get(p.symbol) ?? { account: s.account, broker: engine.broker(s.account), label: engine.label(s.account), wrapper: engine.wrapper(s.account),
      symbol: p.symbol, name: p.name, quantity: 0, cost: 0, value: 0, price: null, priceCurrency: p.currency, priceAsOf: s.asOf, firstLot: s.asOf,
      gain: 0, gainPct: null, fromReport: s.asOf, category: p.category }
    h.quantity += p.quantity; h.value! += p.value * rate
    if (p.noPrice) (h as any).noPrice = true
    if (p.cost === null || h.gain === null) { h.gain = null; h.cost += p.value * rate } else h.cost += p.cost
    agg.set(p.symbol, h)
  }
  return [...agg.values()].map(h => {
    if ((h as any).noPrice) {
      delete (h as any).noPrice
      const pr = prices?.get(h.symbol)
      if (!pr) { h.value = null; h.price = null; h.gain = null; h.gainPct = null; return h }
      h.price = pr.price; h.priceCurrency = pr.currency; h.priceAsOf = pr.asOf
      h.value = h.quantity * pr.price * (pr.currency === 'PLN' ? 1 : fx.rate(pr.currency, today, false))
      if (h.gain !== null) { h.gain = h.value - h.cost; h.gainPct = h.cost ? (h.gain / h.cost) * 100 : null }
      return h
    }
    h.price = h.quantity ? h.value! / h.quantity : null
    if (h.gain !== null) { h.gain = h.value! - h.cost; h.gainPct = h.cost ? (h.gain / h.cost) * 100 : null }
    return h
  })
}

/** Stan rachunku z raportu na jego datę, w zł: papiery, gotówka, razem (#9 B). null = nieznane (brak salda albo ceny). */
export function reportState(s: Snapshot, engine: TaxEngine, fx: FX) {
  const hs = reportHoldings(s, engine, fx)
  const securitiesKnown = hs.reduce((t, h) => t + (h.value ?? 0), 0)
  const securities = hs.some(h => h.value === null) ? null : securitiesKnown
  const c = s.cashCurrency ?? 'PLN'
  const cash = s.cash === undefined ? null : c === 'PLN' ? s.cash : s.cash * fx.rate(c, s.asOf, false)
  return { securities, securitiesKnown, cash, total: securities === null || cash === null ? null : securities + cash }
}
