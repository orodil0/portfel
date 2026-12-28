/**
 * Cienka warstwa między modelem aplikacji a interfejsem modułu (api-v1.d.ts). Jedyny plik w src/ext, który sięga do obliczeń
 * aplikacji: każda liczba pochodzi z istniejącej funkcji rdzenia, bez własnych wzorów. Zmiana obliczeń w rdzeniu przechodzi
 * do modułu sama; zmiana kształtu danych rdzenia kończy się tutaj i nie dociera do modułu.
 */
import type { Model } from '../model'
import { accountCurrency } from '../core/accounts'
import { classify, type Cls } from '../core/classify'
import { localDay } from '../core/day'
import { loansSummary } from '../core/loans'
import { netWorth } from '../core/netWorth'
import { propertiesSummary, rentMonths, type PriceIndex } from '../core/property'
import type { Price } from '../core/types'
import { savingsSummary, type WealthItem } from '../core/wealth'
import { FX } from '../core/fx'
import { performance } from '../core/performance'
import type { Series } from '../core/sources/types'
import { scopeKeep } from '../core/view'
import { OKI, contributionFlows, contributions, okiKind, okiRate, okiTax, type FlowMarks, type ManualPaid, type OkiKind } from '../core/wrappers'
import type { HostAccount, HostApi, HostCash, HostContribution, HostContributionAccount, HostContributions, HostFxRate, HostLoan, HostLot, HostOki, HostPosition, HostPriceSeries, HostProperty, HostQuote, HostSaving, HostStorage, HostTaxYear, HostWealth, HostWrapperLimit, PortfolioSnapshot, SaleSimulation } from './api-v1'
import { API_VERSION } from './version'

export type { PriceIndex }

export interface HostDeps {
  /** Ostatni policzony model aplikacji. */
  model(): Model
  /** Ustawienie aplikacji (tabela meta) – tylko odczyt. */
  setting<T>(key: string, def: T): Promise<T>
  /** Notowania dzienne waloru z pliku notowań. */
  series(symbol: string): Promise<Series | null>
  /** Cena waloru zapisana w aplikacji (tabela cen); null, gdy jej nie ma. */
  price(symbol: string): Promise<Price | null>
  /** Majątek poza rachunkami: wpisy, bieżące kursy ich walut (null = brak kursu) i plik cen mieszkań (null = brak). */
  wealth(): Promise<{ items: WealthItem[]; rates: Record<string, number | null>; index: PriceIndex | null }>
  /** Dzień kalendarzowy użytkownika (RRRR-MM-DD); domyślnie według zegara urządzenia. */
  today?(): string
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
const FLOW_KIND = { 'wpłata': 'deposit', 'przelew': 'transfer', 'przeniesienie': 'moved', 'zwrot nadpłaty': 'refund', 'wypłata': 'withdrawal' } as const

export function createHost(deps: HostDeps): HostApi {
  const now = () => deps.now?.() ?? new Date().toISOString()
  // dzień użytkownika, nie dzień UTC: tuż po północy czasu lokalnego to już nowy dzień (i 1 stycznia nowy rok) – tak samo liczy ekran
  const today = () => localDay(new Date(now()))
  const yearNow = () => +today().slice(0, 4)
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
        const r = m.engine.simulateSale(rq.account, rq.symbol, rq.quantity, price, currency, rq.date ?? today(), today())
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
      async oki(year = Math.max(yearNow(), OKI.from)): Promise<HostOki> {
        const [overrides, refRate] = await Promise.all([deps.setting<Record<string, OkiKind>>('okiOverrides', {}), deps.setting<number>('okiRefRate', OKI.refRate)])
        // te same reguły co karta „OKI: co się kwalifikuje”: pozycje z ceną na rachunkach OKI według kwalifikacji z poprawkami użytkownika
        const on = { inwestycyjne: 0, bezpieczne: 0, niekwalifikowane: 0 }
        for (const h of deps.model().holdings) if (h.wrapper === 'OKI' && h.value !== null) on[okiKind(h, overrides[h.symbol])] += h.value
        const taxRate = okiRate(finite(year, 'Rok'), refRate), t = okiTax(on, taxRate)
        const safeIn = Math.min(Math.max(0, on.bezpieczne), OKI.safeAvg)
        return freeze({ year, active: year >= OKI.from, exemptLimit: OKI.exemptAvg, safeLimit: OKI.safeAvg, investment: on.inwestycyjne, safe: on.bezpieczne, nonQualifying: on.niekwalifikowane,
          freeInvestment: Math.max(0, OKI.exemptAvg - safeIn - on.inwestycyjne), freeSafe: Math.max(0, OKI.safeAvg - on.bezpieczne), taxRate, taxBase: t.base, tax: t.tax })
      },
      async contributions(wrapper): Promise<HostContributions> {
        if (wrapper !== 'IKE' && wrapper !== 'IKZE') throw new RangeError('Wpłaty są dostępne dla IKE i IKZE.')
        const [manual, marks] = await Promise.all([deps.setting<ManualPaid>('wrapperPaid', {}), deps.setting<FlowMarks>('wrapperFlows', {})])
        const m = deps.model(), raw = contributionFlows(m.engine, wrapper, marks)
        const fromReport = new Set(m.reports.map(s => s.account)), opened = new Set(m.tx.filter(t => t.source === 'opening').map(t => t.account)), skipped = new Set(m.unpriced.map(u => u.account))
        const accounts = [...m.accounts.values()].filter(a => a.wrapper === wrapper).map(a => {
          const mine = raw.filter(f => f.account === a.key), gaps: HostContributionAccount['gaps'][number][] = []
          // rachunek bez kursu waluty nie ma operacji w modelu – bez tego znaku wyglądałby jak rachunek bez wpłat
          if (skipped.has(a.key)) gaps.push('unpriced')
          if (fromReport.has(a.key)) gaps.push('report')
          if (opened.has(a.key)) gaps.push('opening')
          if (mine.some(f => f.kind === 'przeniesienie')) gaps.push('moved')
          if (mine.some(f => f.undecided)) gaps.push('undecided')
          return { account: a.key, label: m.engine.label(a.key), gaps }
        })
        const flows: HostContribution[] = raw.map(f => ({ account: f.account, date: f.date.slice(0, 10), pln: f.pln, kind: FLOW_KIND[f.kind], countedPln: f.counted, undecided: f.undecided }))
        return freeze({ wrapper, accounts, flows, manual: Object.entries(manual).filter(([k]) => k.startsWith(`${wrapper}|`)).map(([k, paidPln]) => ({ year: +k.slice(wrapper.length + 1), paidPln })).sort((a, b) => a.year - b.year) })
      },
    },
    prices: {
      async history(symbol, from): Promise<HostPriceSeries | null> {
        const s = await deps.series(symbol)
        if (!s || s.unit !== 'price') return null
        return freeze({ symbol, currency: s.currency ?? null, points: s.points.filter(p => !from || p.date >= from).map(p => ({ date: p.date, close: p.value })) })
      },
      async quote(symbol): Promise<HostQuote | null> {
        const [classes, oki] = await Promise.all([deps.setting<Record<string, Partial<Cls>>>('classOverrides', {}), deps.setting<Record<string, OkiKind>>('okiOverrides', {})])
        const make = (price: number, currency: string, asOf: string, source: HostQuote['source']): HostQuote => {
          const held = deps.model().holdings.find(h => h.symbol === symbol)
          const c = classify(symbol, held?.broker ?? '', currency, classes)
          return freeze({ symbol, price, currency, asOf, source, classification: { assetClass: c.assetClass, region: c.region, exposure: c.exposure, market: c.market ?? null, sector: c.sector ?? null }, okiKind: okiKind(c, oki[symbol]) })
        }
        const p = await deps.price(symbol)
        if (p && Number.isFinite(p.price) && p.currency) return make(p.price, p.currency, p.asOf, 'app')
        const s = await deps.series(symbol), last = s?.points[s.points.length - 1]
        return s && s.unit === 'price' && s.currency && last ? make(last.value, s.currency, last.date, 'feed') : null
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
    wealth: {
      async summary(): Promise<HostWealth> {
        const { items, rates, index } = await deps.wealth()
        const m = deps.model(), day = deps.today?.() ?? localDay(), rate = (c: string) => rates[c.toUpperCase()] ?? null
        const sv = savingsSummary(items, day, rate), ln = loansSummary(items, day, rate)
        const pr = propertiesSummary(items, index, day, id => ln.rows.filter(r => r.item.collateral === id).reduce((t, r) => t + (r.pln ?? 0), 0))
        // inwestycje: zawsze wszystkie rachunki, jak karta „Majątek netto”
        const perf = performance(m.engine, m.tx, m.holdings, m.fx, () => true, undefined, m.reports, m.capital, m.capitalConfirmed)
        const n = netWorth({ investments: perf.endValue, cash: perf.cash.reduce((t, c) => t + c.pln, 0), savings: sv, properties: pr.value, loans: ln.total })
        const savings: HostSaving[] = sv.rows.map(r => ({ id: r.item.id, name: r.item.name, type: r.item.type, bank: r.item.bank ?? null, currency: r.item.currency, amount: r.amount, asOf: r.asOf, pln: r.pln,
          locked: r.locked, until: r.item.until ?? null, ratePct: r.item.rate ?? null, interestNetYearPln: r.interestNet }))
        const loans: HostLoan[] = ln.rows.map(r => {
          const upcoming = r.state.rows.filter(x => x.date > day).slice(0, 12).map(x => ({ date: x.date, payment: x.payment, interest: x.interest, capital: x.capital }))
          // bieżąca stopa: z najbliższej raty harmonogramu, a bez harmonogramu – ostatnia zmiana stopy nie późniejsza niż dziś
          const past = [...r.item.rates].sort((a, b) => a.from.localeCompare(b.from)).filter(x => x.from <= day)
          const ratePct = r.state.next?.rate ?? past[past.length - 1]?.rate ?? r.item.rates[0]?.rate ?? null
          return { id: r.item.id, name: r.item.name, type: r.item.type, currency: r.item.currency, balance: r.state.balance, pln: r.pln, ratePct, upcoming, nextPaymentPln: r.paymentPln,
            end: r.state.end, interestYear: r.state.interestYear, collateral: r.item.collateral ?? null }
        })
        const properties: HostProperty[] = pr.rows.map(r => {
          const months = rentMonths(r.item, day), last = months[months.length - 1], t = r.item.rentTax
          return { id: r.item.id, name: r.item.name, city: r.item.city, sharePct: r.item.share, valuePln: r.value, valuationMethod: r.valuation.method, costPln: r.cost,
            rentYear: { income: r.rentYear.income, costs: r.rentYear.costs, tax: r.rentYear.tax, net: r.rentYear.net }, rentMonthlyIncome: last?.income ?? 0, rentMonthlyCosts: last?.costs ?? 0,
            rentTax: t.mode, rentTaxRatePct: t.mode === 'stawka' ? t.rate : null, debtPln: r.debt, ltv: r.ltv, taxFreeSaleFrom: r.taxFreeFrom }
        })
        return freeze({ asOf: day, savings, loans, properties,
          netWorth: { total: n.total, investments: perf.endValue, savings: sv.total, properties: pr.value, loans: ln.total, available: n.available, locked: n.locked },
          unconverted: [...sv.unconverted.map(r => r.item.id), ...ln.unconverted.map(r => r.item.id)], propertyPrices: index !== null })
      },
    },
    storage: deps.storage,
    ui: { onChange: l => deps.onChange(l), openView: () => deps.openView() },
  }
  return freeze(api)
}
