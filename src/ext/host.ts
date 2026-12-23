/**
 * Cienka warstwa między modelem aplikacji a interfejsem modułu (api-v1.d.ts). Jedyny plik w src/ext, który sięga do obliczeń
 * aplikacji: każda liczba pochodzi z istniejącej funkcji rdzenia, bez własnych wzorów. Zmiana obliczeń w rdzeniu przechodzi
 * do modułu sama; zmiana kształtu danych rdzenia kończy się tutaj i nie dociera do modułu.
 */
import type { Model } from '../model'
import { accountCurrency } from '../core/accounts'
import { FX } from '../core/fx'
import { performance } from '../core/performance'
import type { Series } from '../core/sources/types'
import { scopeKeep } from '../core/view'
import { contributions, type FlowMarks, type ManualPaid } from '../core/wrappers'
import type { HostAccount, HostApi, HostCash, HostFxRate, HostLot, HostPosition, HostPriceSeries, HostStorage, HostTaxYear, HostWrapperLimit, PortfolioSnapshot, SaleSimulation } from './api-v1'
import { API_VERSION } from './version'

export interface HostDeps {
  /** Ostatni policzony model aplikacji. */
  model(): Model
  /** Ustawienie aplikacji (tabela meta) – tylko odczyt. */
  setting<T>(key: string, def: T): Promise<T>
  /** Notowania dzienne waloru z pliku notowań. */
  series(symbol: string): Promise<Series | null>
  storage: HostStorage
  onChange(listener: () => void): () => void
  openView(): void
  now?(): string
}

function freeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) freeze(x) }
  return v
}

const TAXED = 'Zwykły'

export function createHost(deps: HostDeps): HostApi {
  const now = () => deps.now?.() ?? new Date().toISOString()
  const yearNow = () => +now().slice(0, 4)
  // stan jest liczony raz na model i zakres – moduł może pytać przy każdym rysowaniu
  const cache = new WeakMap<Model, Map<string, PortfolioSnapshot>>()
  const rates = new WeakMap<Model, FX>()

  function snapshot(scope = '*'): PortfolioSnapshot {
    const m = deps.model()
    const hit = cache.get(m)?.get(scope)
    if (hit) return hit
    const asOf = now(), keep = scopeKeep(scope, m.accounts)
    const fromReport = new Set(m.reports.map(s => s.account))
    const accounts: HostAccount[] = [...m.accounts.values()].filter(a => keep(a.key)).map(a => ({
      key: a.key, label: m.engine.label(a.key), broker: a.broker, wrapper: a.wrapper, taxed: a.wrapper === TAXED,
      currency: accountCurrency(a, m.tx), archived: !!a.archived, source: fromReport.has(a.key) ? 'report' : 'history' }))
    const positions: HostPosition[] = m.holdings.filter(h => keep(h.account)).map(h => {
      const costBasis: HostPosition['costBasis'] = !h.fromReport ? 'history' : h.costManual ? 'manual' : h.costNominal ? 'nominal' : h.gain === null && h.value !== null ? 'unknown' : 'report'
      const lots: HostLot[] = h.fromReport ? [] : (m.engine.lots.get(`${h.account}§${h.symbol}`) ?? []).map(l => ({ date: l.date, quantity: l.qty, costPln: l.qty * l.unitPln }))
      return { account: h.account, symbol: h.symbol, name: h.name ?? null, quantity: h.quantity, valuePln: h.value, costPln: costBasis === 'unknown' ? null : h.cost, costBasis,
        price: h.price, priceCurrency: h.priceCurrency, priceAsOf: h.priceAsOf,
        classification: { assetClass: h.assetClass, region: h.region, exposure: h.exposure, market: h.market ?? null, sector: h.sector ?? null }, lots }
    })
    const cash: HostCash[] = performance(m.engine, m.tx, m.holdings, m.fx, keep, asOf, m.reports, m.capital, m.capitalConfirmed).cash
      .map(c => ({ account: c.account, currency: c.currency, amount: c.amount, pln: c.pln }))
    const excluded = m.unpriced.filter(u => keep(u.account)).map(u => ({ account: u.account, label: u.label, reason: u.reason }))
    const out = freeze<PortfolioSnapshot>({ asOf, scope, accounts, positions, cash, excluded })
    const perModel = cache.get(m) ?? new Map<string, PortfolioSnapshot>()
    perModel.set(scope, out); cache.set(m, perModel)
    return out
  }

  const finite = (v: unknown, what: string): number => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new RangeError(`${what} musi być liczbą.`); return v }

  const api: HostApi = {
    version: API_VERSION,
    snapshot,
    tax: {
      year(year = yearNow()): HostTaxYear {
        const p = deps.model().engine.pit38(finite(year, 'Rok'))
        return freeze({ year: p.year, income: p.income, lossDeduction: p.lossDeduction, base: p.base, taxSales: p.taxSales, taxDividends: p.taxDividends, taxTotal: p.taxTotal,
          complete: p.uncosted === 0 && p.dividendsToVerify === 0 && p.feesToVerify === 0 })
      },
      simulateSale(rq): SaleSimulation {
        const m = deps.model()
        const h = m.holdings.find(x => x.account === rq.account && x.symbol === rq.symbol)
        const price = rq.price ?? h?.price, currency = rq.currency ?? h?.priceCurrency
        if (price === null || price === undefined || !currency) throw new Error(`Brak ceny dla ${rq.symbol} – podaj cenę i walutę sprzedaży.`)
        const r = m.engine.simulateSale(rq.account, rq.symbol, rq.quantity, price, currency, rq.date ?? now())
        return freeze({ revenuePln: r.revenue, costPln: r.cost, gainPln: r.gain, taxDelta: r.taxDelta, taxed: r.wrapper === TAXED,
          lots: r.used.map(u => ({ date: u.date, quantity: u.qty, costPln: u.cost })), short: r.short, rate: r.fx.rate, rateSource: r.fx.source })
      },
      deltaForIncome(incomePln, year = yearNow()) {
        const e = deps.model().engine
        return e.pit38(finite(year, 'Rok'), finite(incomePln, 'Dochód')).taxTotal - e.pit38(year).taxTotal
      },
    },
    wrappers: {
      async limits(year = yearNow()): Promise<readonly HostWrapperLimit[]> {
        const [jdg, manual, marks] = await Promise.all([deps.setting('jdg', false), deps.setting<ManualPaid>('wrapperPaid', {}), deps.setting<FlowMarks>('wrapperFlows', {})])
        return freeze(contributions(deps.model().engine, finite(year, 'Rok'), jdg, manual, marks).map(r => ({ wrapper: r.wrapper, year: r.year, limit: r.limit, paid: r.paid, left: r.left })))
      },
    },
    prices: {
      async history(symbol, from): Promise<HostPriceSeries | null> {
        const s = await deps.series(symbol)
        if (!s || s.unit !== 'price') return null
        return freeze({ symbol, currency: s.currency ?? null, points: s.points.filter(p => !from || p.date >= from).map(p => ({ date: p.date, close: p.value })) })
      },
    },
    fx: {
      rate(currency, date = now(), purpose = 'valuation'): HostFxRate | null {
        // osobny odczyt na tych samych kursach: pytanie modułu nie dopisuje ostrzeżeń ani adnotacji do widoków aplikacji
        const m = deps.model()
        let fx = rates.get(m)
        if (!fx) { fx = new FX(m.fx.cache, m.fx.fallback, null); rates.set(m, fx) }
        try { const r = fx.lookup(currency, date, purpose === 'tax'); return freeze({ rate: r.rate, source: r.source, day: r.day ?? null }) } catch { return null }
      },
    },
    storage: deps.storage,
    ui: { onChange: l => deps.onChange(l), openView: () => deps.openView() },
  }
  return freeze(api)
}
