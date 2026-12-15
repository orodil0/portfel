import { liveQuery } from 'dexie'
import { useEffect, useState } from 'react'
import { db, getMeta, setMeta } from './db'
import { FX, type FxCache } from './core/fx'
import { TaxEngine, type Holding } from './core/tax'
import { classify, type Cls } from './core/classify'
import type { Account, Snapshot, Tx } from './core/types'
import { asTaxable } from './core/wrappers'
import { reportHoldings } from './core/reports'

export function useLive<T>(fn: () => Promise<T>, deps: unknown[] = []): T | undefined {
  const [v, setV] = useState<T>()
  useEffect(() => { const s = liveQuery(fn).subscribe({ next: setV, error: console.error }); return () => s.unsubscribe() }, deps)
  return v
}

export interface Model {
  engine: TaxEngine
  /** Ten sam rejestr, ale wszystkie rachunki jako zwykłe – do porównania z IKE/IKZE/OKI. */
  hypo: TaxEngine
  accounts: Map<string, Account>
  holdings: (Holding & Cls)[]
  snapshots: Snapshot[]
  tx: Tx[]
  fxErrors: string[]
  fx: FX
  /** Rachunki bez historii operacji, znane tylko z raportu (np. PKO „wycena na dzień”): wartość i gotówka bez wpłat. */
  reports: Snapshot[]
}

/** Buduje silnik: pobiera brakujące kursy NBP (cache w IndexedDB), liczy FIFO. */
export async function buildModel(): Promise<Model> {
  const [tx, accs, prices, losses, snapshots] = await Promise.all([db.tx.toArray(), db.accounts.toArray(), db.prices.toArray(), db.losses.toArray(), db.snapshots.toArray()])
  const overrides = await getMeta<Record<string, Partial<Cls>>>('classOverrides', {})
  const cache = await getMeta<FxCache>('fx', {})
  const fallback = await getMeta<Record<string, number>>('fxFallback', {})
  const fx = new FX(cache, fallback)
  const today = new Date().toISOString()
  const ranges = new Map<string, [string, string]>()
  const add = (c: string, d: string) => { const r = ranges.get(c); ranges.set(c, r ? [d < r[0] ? d : r[0], d > r[1] ? d : r[1]] : [d, d]) }
  for (const t of tx) add(t.currency, t.date)
  for (const p of prices) add(p.currency, today)
  for (const [c, [a, b]] of ranges) await fx.ensure(c, a, b > today ? b : today)
  await setMeta('fx', fx.cache)
  const accounts = new Map(accs.map(a => [a.key, a]))
  const engine = new TaxEngine(tx, accounts, fx, new Map(prices.map(p => [p.symbol, p])), losses)
  const priceMap = new Map(prices.map(p => [p.symbol, p]))
  const hypo = new TaxEngine(tx, asTaxable(accounts), fx, priceMap, losses)
  const withTx = new Set(tx.map(t => t.account))
  const reports = snapshots.filter(s => !withTx.has(s.account) && accounts.has(s.account))
  for (const s of reports) for (const p of s.positions) if (p.valueCurrency !== 'PLN') await fx.ensure(p.valueCurrency, s.asOf, today)
  const holdings = [...engine.holdings(), ...reports.flatMap(s => reportHoldings(s, engine, fx))]
    .map(h => ({ ...h, ...classify(h.symbol, h.broker, h.priceCurrency ?? 'PLN', overrides) }))
  return { engine, hypo, fx, accounts, holdings, snapshots, tx, reports, fxErrors: [...new Set(fx.errors)].slice(0, 5) }
}

export function reconcile(m: Model) {
  const held = new Map(m.holdings.filter(h => !h.fromReport).map(h => [`${h.account}§${h.symbol}`, h.quantity]))
  const reportOnly = new Set(m.reports.map(s => s.account))
  const rows: { account: string; label: string; symbol: string; report: number; ledger: number; diff: number; value: number; cost: number | null; currency: string; asOf: string }[] = []
  for (const s of m.snapshots) {
    if (reportOnly.has(s.account)) continue // pokazujemy z raportu; bilans otwarcia dopiero gdy użytkownik go zechce
    const agg = new Map<string, { q: number; v: number; costs: (number | null)[]; c: string }>()
    for (const p of s.positions) {
      const a = agg.get(p.symbol) ?? { q: 0, v: 0, costs: [], c: p.valueCurrency }
      a.q += p.quantity; a.v += p.value; a.costs.push(p.cost); agg.set(p.symbol, a)
    }
    for (const [symbol, a] of agg) {
      const ledger = held.get(`${s.account}§${symbol}`) ?? 0
      rows.push({ account: s.account, label: m.engine.label(s.account), symbol, report: a.q, ledger, diff: a.q - ledger, value: a.v,
        cost: a.costs.some(c => c === null) ? null : a.costs.reduce((x, y) => x! + y!, 0), currency: a.c, asOf: s.asOf })
    }
  }
  return rows
}

export async function createOpening(rows: ReturnType<typeof reconcile>) {
  const add: Tx[] = rows.filter(r => r.diff > 1e-9).map(r => ({
    account: r.account, date: r.asOf, type: 'BUY', symbol: r.symbol, name: r.symbol, quantity: r.diff,
    price: (r.cost ?? r.value) / r.report, currency: r.currency, fee: 0, amount: 0, source: 'opening',
    note: r.cost === null ? 'bilans otwarcia – KOSZT = WYCENA, popraw cenę i datę zakupu' : 'bilans otwarcia z raportu' }))
  await db.tx.bulkAdd(add)
  return add.length
}
