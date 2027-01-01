/**
 * #301: ręczny koszt pozycji z raportu dotyczy składu, przy którym go wpisano (liczba sztuk i ISIN, bez wyceny). Skład leży
 * w ustawieniu `reportCostBasis` pod tym samym kluczem co koszt; format `reportCosts` się nie zmienia.
 */
import { db, getMeta } from './db'
import { compositionOf, costKey, doubtable, type CostBasis } from './core/reports'
import { reports } from './core/ledger'
import { SPLITS_KEY, paperAccountSettings, type SymbolSplits } from './core/symbolSplit'

export const BASIS_KEY = 'reportCostBasis'

/** Bieżące dane w widoku walorów: skład pozycji pod kluczem „rachunek§symbol” tak, jak widzi ją model. */
async function view() {
  const [snapshots, tx, splits] = await Promise.all([db.snapshots.toArray(), db.tx.toArray(), getMeta<SymbolSplits>(SPLITS_KEY, {})])
  const papers = reports(snapshots, { symbolSplits: splits })
  const at = (key: string) => {
    const shown = Object.keys(paperAccountSettings({ [key]: 0 }, tx, snapshots, splits))[0] ?? key
    const i = shown.lastIndexOf('§'), account = shown.slice(0, i), symbol = shown.slice(i + 1)
    return papers.find(s => s.account === account)?.positions.filter(p => p.symbol === symbol) ?? []
  }
  const of = (key: string): CostBasis => compositionOf(at(key))
  /** Czy pod kluczem stoi koszt przejęty z innego raportu – wpisana kwota go wtedy zastępuje. */
  const carried = (key: string) => at(key).some(doubtable)
  return { of, carried, splits, snapshots }
}

/**
 * Koszty zapisane przed tą zmianą (albo przywrócone ze starszej kopii) nie mają składu: zapisujemy bieżący, bez zmiany wyniku,
 * i od tej chwili go pilnujemy. Dotyczy też kwot odłożonych w rozdziale walorów.
 */
export async function ensureCostBasis(): Promise<void> {
  await db.transaction('rw', db.meta, db.snapshots, db.tx, async () => {
    const costs = await getMeta<Record<string, number>>('reportCosts', {}), basis = await getMeta<Record<string, CostBasis>>(BASIS_KEY, {})
    const missing = Object.keys(costs).filter(k => !Object.prototype.hasOwnProperty.call(basis, k))
    const stored = await getMeta<SymbolSplits>(SPLITS_KEY, {})
    const stashed = Object.values(stored).some(s => Object.values(s.grouped ?? {}).some(g => g.cost !== undefined && !g.of))
    if (!missing.length && !stashed) return
    const v = await view()
    if (missing.length) await db.meta.put({ key: BASIS_KEY, value: { ...basis, ...Object.fromEntries(missing.map(k => [k, v.of(k)])) } })
    if (!stashed) return
    const splits = Object.fromEntries(Object.entries(stored).map(([symbol, s]) => [symbol, !s.grouped ? s : { ...s, grouped: Object.fromEntries(Object.entries(s.grouped).map(([account, g]) =>
      [account, g.cost === undefined || g.of ? g : { ...g, of: compositionOf(v.snapshots.find(x => x.account === account)?.positions.filter(p => p.symbol === symbol) ?? []) }])) }]))
    await db.meta.put({ key: SPLITS_KEY, value: splits })
  })
}

/** Ręczny koszt pozycji (razem z jej składem); null usuwa. „Potwierdź” to ten sam zapis z poprzednią kwotą. */
export async function saveReportCost(account: string, symbol: string, total: number | null): Promise<void> {
  await db.transaction('rw', db.meta, db.snapshots, db.tx, async () => {
    const costs = { ...await getMeta<Record<string, number>>('reportCosts', {}) }, basis = { ...await getMeta<Record<string, CostBasis>>(BASIS_KEY, {}) }
    const key = costKey(account, symbol)
    if (total === null) { delete costs[key]; delete basis[key] } else { costs[key] = Math.round(total * 100) / 100; const v = await view(); basis[key] = { ...v.of(key), checked: true, ...(v.carried(key) ? { over: true } : {}) } }
    await db.meta.put({ key: 'reportCosts', value: costs })
    await db.meta.put({ key: BASIS_KEY, value: basis })
  })
}
