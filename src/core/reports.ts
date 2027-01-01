import type { Price, Snapshot } from './types'
import { BOND_NOMINAL, bondInfo } from './bonds'
import type { FX } from './fx'
import type { Holding, TaxEngine } from './tax'

/** Pozycje rachunku znanego tylko z raportu. Koszt z raportu, gdy jest; bez niego wynik na pozycji jest nieznany.
 *  Pozycja bez ceny w raporcie bierze cenę z tabeli cen (np. wpisaną ręcznie), gdy jest podana. */
export const costKey = (account: string, symbol: string) => `${account}§${symbol}`

/** Koszt, który może wymagać potwierdzenia: przejęty z innego raportu albo własny, sprzeczny z raportem z tej samej chwili. */
export const doubtable = (p: { costCarried?: boolean; costUncertain?: boolean }) => !!(p.costCarried || p.costUncertain)

/** #301: skład pozycji, którego dotyczy ręczny koszt: liczba sztuk łącznie i na ISIN. Wycena do niego nie należy. */
export interface CostBasis { quantity: number; isins: Record<string, number>; /** użytkownik wpisał albo potwierdził kwotę (skład dopisany przez aplikację tego nie ma) */ checked?: boolean; /** kwota wpisana w miejsce przejętej z innego raportu – zastępuje ją */ over?: boolean }
export function compositionOf(positions: { quantity: number; isin?: string }[]): CostBasis {
  const out: CostBasis = { quantity: 0, isins: {} }
  for (const p of positions) {
    out.quantity += p.quantity
    const isin = (p.isin ?? '').trim().toUpperCase()
    if (isin) out.isins[isin] = (out.isins[isin] ?? 0) + p.quantity
  }
  return out
}
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6
/** Ten sam skład? Raport bez numerów ISIN nie unieważnia składu zapisanego z numerami (i odwrotnie). */
export function sameBasis(a: CostBasis, b: CostBasis): boolean {
  const x = Object.keys(a.isins), y = Object.keys(b.isins)
  return near(a.quantity, b.quantity) && (!x.length || !y.length || (x.length === y.length && x.every(i => near(a.isins[i]!, b.isins[i] ?? NaN))))
}

/** Kategoria aktywa wpisanego kwotą w stanie ręcznym. */
export const AMOUNT_ASSET = 'Aktywo (kwota)'

export function reportHoldings(s: Snapshot, engine: TaxEngine, fx: FX, prices?: Map<string, Price>, today = new Date().toISOString(), costs?: Record<string, number>, dates?: Record<string, string>, bases?: Record<string, CostBasis>, doubt?: (broker: string, symbol: string) => boolean): Holding[] {
  const agg = new Map<string, Holding>()
  /** Wartość pozycji w walucie raportu – cena jednostkowa ma tę samą walutę co etykieta (#55). */
  const ccyValue = new Map<string, number>(), mixed = new Set<string>()
  for (const p of s.positions) {
    const rate = p.valueCurrency === 'PLN' ? 1 : fx.rate(p.valueCurrency, s.asOf, false)
    const h = agg.get(p.symbol) ?? { account: s.account, broker: engine.broker(s.account), label: engine.label(s.account), wrapper: engine.wrapper(s.account),
      symbol: p.symbol, name: p.name, quantity: 0, cost: 0, value: 0, price: null, priceCurrency: p.currency, priceAsOf: s.asOf, firstLot: s.asOf,
      gain: 0, gainPct: null, fromReport: s.asOf, category: p.category }
    if (!agg.has(p.symbol)) h.priceCurrency = p.valueCurrency
    h.quantity += p.quantity; h.value! += p.value * rate
    ccyValue.set(p.symbol, (ccyValue.get(p.symbol) ?? 0) + p.value); if (p.valueCurrency !== h.priceCurrency) mixed.add(p.symbol)
    if (p.noPrice) (h as any).noPrice = true
    // obligacje detaliczne bez kosztu w raporcie: koszt = liczba × 100 zł (cena emisyjna), zakup = wykup − okres serii
    const bond = p.cost === null && p.valueCurrency === 'PLN' ? bondInfo(p.symbol) : null
    const cost = bond ? p.quantity * BOND_NOMINAL : p.cost
    if (bond) { h.costNominal = true; if (h.firstLot === s.asOf || bond.bought < h.firstLot) h.firstLot = bond.bought }
    if (cost === null || h.gain === null) { h.gain = null; h.costUnknown = true; h.cost += p.value * rate } else h.cost += cost
    agg.set(p.symbol, h)
  }
  return [...agg.values()].map(h => {
    // koszt wpisany przez użytkownika (raport go nie podaje): łącznie w zł dla pozycji na tym rachunku
    const d = dates?.[costKey(h.account, h.symbol)]
    if (d) h.firstLot = d // data zakupu wpisana przez użytkownika
    const manual = costs?.[costKey(h.account, h.symbol)]
    const of = bases?.[costKey(h.account, h.symbol)]
    // #301: koszt przejęty z innego raportu ustępuje kwocie wpisanej w jego miejsce (`over`); `doubt` decyduje tylko o oznaczeniu
    const mine = s.positions.filter(p => p.symbol === h.symbol), carried = mine.some(doubtable)
    const unknown = h.gain === null || h.costNominal
    // pewne pochodzenie: koszt przejęty z pliku z tym samym ISIN, który pozycja ma z własnego pliku
    const sure = mine.every(p => !doubtable(p) || (!p.costUncertain && !!p.costIsin && !p.isinCarried && p.costIsin === p.isin))
    const replaces = manual !== undefined && !unknown && carried && !!of?.over && sameBasis(of, compositionOf(mine))
    // inny skład niż przy wpisaniu – kwoty nie liczymy (i nie usuwamy), aplikacja prosi o potwierdzenie
    if (manual !== undefined && unknown && of && !sameBasis(of, compositionOf(mine))) h.costStale = manual
    else if (manual !== undefined && (unknown || replaces)) {
      if (of && !of.checked) h.costUnchecked = true
      h.cost = manual; if (h.gain === null) h.gain = 0; h.costManual = true; h.costNominal = false; delete h.costUnknown
    } else if (carried && h.gain !== null && !h.costNominal && !sure && (mine.some(p => p.costUncertain) || doubt?.(s.broker, h.symbol))) { h.costUnchecked = true; h.costDoubt = true; if (mine.some(p => p.costUncertain && !p.costCarried)) h.costClash = true }
    if ((h as any).noPrice) {
      delete (h as any).noPrice
      // #106: aktywo wyceniane kwotą bez wpisanej kwoty nie bierze wspólnej ceny symbolu (to cena jednej sztuki innego papieru) – zostaje bez wyceny
      const pr = prices?.get(costKey(h.account, h.symbol)) ?? (h.category === AMOUNT_ASSET ? undefined : prices?.get(h.symbol))
      if (!pr) { h.value = null; h.price = null; h.gain = null; h.gainPct = null; return h }
      h.price = pr.price; h.priceCurrency = pr.currency; h.priceAsOf = pr.asOf
      h.value = h.quantity * pr.price * (pr.currency === 'PLN' ? 1 : fx.rate(pr.currency, today, false))
      if (h.gain !== null) { h.gain = h.value - h.cost; h.gainPct = h.cost > 0 ? (h.gain / h.cost) * 100 : null }
      return h
    }
    // #9: notowanie nowsze niż raport daje wycenę bieżącą (stan z raportu pokazuje osobno `reportState`).
    // Aktywa wyceniane kwotą (lokata, nieruchomość) nie mają notowań – zostają przy kwocie z raportu.
    const cur = h.category === AMOUNT_ASSET ? undefined : prices?.get(costKey(h.account, h.symbol)) ?? prices?.get(h.symbol)
    if (cur && cur.asOf.slice(0, 10) > s.asOf.slice(0, 10)) {
      h.price = cur.price; h.priceCurrency = cur.currency; h.priceAsOf = cur.asOf
      h.value = h.quantity * cur.price * (cur.currency === 'PLN' ? 1 : fx.rate(cur.currency, today, false))
      if (h.gain !== null) { h.gain = h.value - h.cost; h.gainPct = h.cost > 0 ? (h.gain / h.cost) * 100 : null }
      return h
    }
    // cena w walucie wyceny z raportu (np. 10 EUR), a przy mieszanych walutach – jednoznacznie w zł
    if (mixed.has(h.symbol)) { h.price = h.quantity ? h.value! / h.quantity : null; h.priceCurrency = 'PLN' }
    else h.price = h.quantity ? ccyValue.get(h.symbol)! / h.quantity : null
    if (h.gain !== null) { h.gain = h.value! - h.cost; h.gainPct = h.cost > 0 ? (h.gain / h.cost) * 100 : null }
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
