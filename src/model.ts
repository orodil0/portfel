import { liveQuery } from 'dexie'
import { useEffect, useState } from 'react'
import { db, getMeta, setMeta } from './db'
import { FX, type FxCache } from './core/fx'
import { TaxEngine, type Holding } from './core/tax'
import { classify, type Cls } from './core/classify'
import type { Account, Snapshot, Tx } from './core/types'
import { asTaxable } from './core/wrappers'
import { reportHoldings } from './core/reports'
import { gapsBefore, needsAutoOpening, openingChanges, type OpeningChanges } from './core/opening'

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

/** Korekta wpisu z importu, który przy ponownym imporcie jest odtwarzany (XTB) – trzymana po extId poza tabelą transakcji. */
export type TxEdit = Partial<Pick<Tx, 'date' | 'quantity' | 'price' | 'fee' | 'amount' | 'note'>>
export const applyTxEdits = (tx: Tx[], edits: Record<string, TxEdit>) =>
  tx.map(t => t.extId && edits[t.extId] ? { ...t, ...edits[t.extId], edited: true } : t)

/** Buduje silnik: pobiera brakujące kursy NBP (cache w IndexedDB), liczy FIFO. */
export async function buildModel(): Promise<Model> {
  const [rawTx, accs, prices, losses, snapshots] = await Promise.all([db.tx.toArray(), db.accounts.toArray(), db.prices.toArray(), db.losses.toArray(), db.snapshots.toArray()])
  const overrides = await getMeta<Record<string, Partial<Cls>>>('classOverrides', {})
  const reportCosts = await getMeta<Record<string, number>>('reportCosts', {})
  const reportDates = await getMeta<Record<string, string>>('reportDates', {})
  const tx = applyTxEdits(rawTx, await getMeta<Record<string, TxEdit>>('txEdits', {}))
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
  const holdings = [...engine.holdings(), ...reports.flatMap(s => reportHoldings(s, engine, fx, priceMap, today, reportCosts, reportDates))]
    .map(h => ({ ...h, ...classify(h.symbol, h.broker, h.priceCurrency ?? 'PLN', overrides) }))
  return { engine, hypo, fx, accounts, holdings, snapshots, tx, reports, fxErrors: [...new Set(fx.errors)].slice(0, 5) }
}

/** Uzgodnienie z raportem NA CHWILĘ RAPORTU (#3): ilość w raporcie vs historia z bilansem do daty raportu. */
export interface ReconRow { account: string; label: string; symbol: string | null; report: number; ledger: number; diff: number; asOf: string
  /** Historia zaczyna się od sprzedaży bez zakupu – stan początkowy, data i koszt do potwierdzenia. */
  gap?: boolean }
export function reconcile(m: Model): ReconRow[] {
  const reportOnly = new Set(m.reports.map(s => s.account))
  const rows: ReconRow[] = []
  for (const s of m.snapshots) {
    if (reportOnly.has(s.account)) continue // liczony wprost z raportu, dopóki nie ma operacji
    const label = m.engine.label(s.account)
    const qty = new Map<string, number>()
    let cash = 0
    for (const t of m.tx) {
      if (t.account !== s.account || t.date > s.asOf) continue
      if (t.type === 'BUY' || t.type === 'SELL') {
        qty.set(t.symbol!, (qty.get(t.symbol!) ?? 0) + (t.type === 'BUY' ? t.quantity : -t.quantity))
        if (t.currency === 'PLN' && t.source !== 'opening') cash += t.type === 'BUY' ? -(t.quantity * t.price + t.fee) : t.quantity * t.price - t.fee
      } else if (t.currency === 'PLN') cash += t.amount
    }
    const gaps = gapsBefore(m.tx, s.account, s.asOf)
    const rep = new Map<string, number>()
    for (const p of s.positions) rep.set(p.symbol, (rep.get(p.symbol) ?? 0) + p.quantity)
    for (const [symbol, q] of qty) if (q < -1e-9 && !rep.has(symbol)) rep.set(symbol, 0)
    for (const [symbol, q] of rep) {
      const ledger = qty.get(symbol) ?? 0
      rows.push({ account: s.account, label, symbol, report: q, ledger, diff: q - ledger, asOf: s.asOf, ...(gaps.has(symbol) && !m.tx.some(t => t.source === 'opening' && t.account === s.account && t.symbol === symbol) ? { gap: true } : {}) })
    }
    if (s.cash !== undefined && (s.cashCurrency ?? 'PLN') === 'PLN') rows.push({ account: s.account, label, symbol: null, report: s.cash, ledger: Math.round(cash * 100) / 100, diff: Math.round((s.cash - cash) * 100) / 100, asOf: s.asOf })
  }
  return rows
}
/** Różnice wymagające uwagi: brak papierów w historii, rozbieżność gotówki, sprzedaż bez zakupu. */
export const reconIssues = (rows: ReconRow[]) => rows.filter(r => r.symbol === null ? Math.abs(r.diff) >= 0.01 : r.diff > 1e-9 || r.gap || r.diff < -1e-9)

/** Zapisuje zmiany bilansu otwarcia. Zwraca liczbę zmienionych wpisów. */
async function applyOpening(c: OpeningChanges) {
  const n = c.add.length + c.update.length + c.remove.length
  if (!n) return 0
  await db.transaction('rw', db.tx, async () => {
    if (c.remove.length) await db.tx.bulkDelete(c.remove)
    for (const u of c.update) await db.tx.update(u.id, u.changes)
    for (const t of c.add) if (!(await db.tx.where('extId').equals(t.extId!).count())) await db.tx.add(t)
  })
  return n
}

/** Tworzy bilans otwarcia dla wskazanych rachunków (przycisk na banerze). */
export async function createOpening(accounts: string[]) {
  const [tx, snaps] = await Promise.all([db.tx.toArray(), db.snapshots.toArray()])
  let n = 0
  for (const s of snaps) if (accounts.includes(s.account)) n += await applyOpening(openingChanges(s, tx, true))
  return n
}

/** Po każdej zmianie danych: uzgadnia istniejące bilanse z raportem na chwilę raportu (np. po imporcie historii bilans maleje)
 *  oraz tworzy bilans, gdy na rachunku znanym tylko z raportu pojawia się pierwsza operacja. Idempotentne. */
export async function syncOpenings() {
  const [tx, snaps] = await Promise.all([db.tx.toArray(), db.snapshots.toArray()])
  let n = 0
  for (const s of snaps) n += await applyOpening(openingChanges(s, tx, needsAutoOpening(s, tx)))
  return n
}
