/**
 * Stan jednego rachunku – ta sama odpowiedź dla widoku portfela i ostrzeżenia przy archiwizacji (#27, wariant B).
 * Liczony tymi samymi funkcjami co pulpit (pozycje z modelu, gotówka z `performance`), więc obejmuje też
 * pozycje i saldo znane tylko z raportu oraz bilans otwarcia wniesiony w papierach.
 */
import { performance } from './performance'
import type { FX } from './fx'
import type { Holding, TaxEngine } from './tax'
import type { Snapshot, Tx } from './types'

export interface AccountState {
  positions: { symbol: string; name: string; quantity: number; value: number | null; fromReport?: string }[]
  cash: { currency: string; amount: number; fromReport?: string }[]
  /** Rachunek znany tylko z raportu, w którym nie ma salda: gotówka nieznana (to nie zero). */
  cashUnknown: boolean
  /** Raport, z którego pochodzi stan rachunku bez historii operacji: data i źródło. */
  report?: { asOf: string; source: string }
  empty: boolean
}

export function accountState(m: { engine: TaxEngine; tx: Tx[]; holdings: Holding[]; fx: FX; reports: Snapshot[]; unpriced?: { account: string; items: { what: string; amount: number; currency: string | null }[] }[] }, account: string): AccountState {
  // rachunek wyłączony z przeliczenia (brak kursu, #57): znamy tylko kwoty źródłowe – na pewno nie jest „pusty”
  const u = m.unpriced?.find(x => x.account === account)
  if (u) return { positions: u.items.filter(x => x.currency === null).map(x => ({ symbol: x.what, name: x.what, quantity: x.amount, value: null })),
    cash: u.items.filter(x => x.what === 'wolne środki' && x.currency).map(x => ({ currency: x.currency!, amount: x.amount })), cashUnknown: false, empty: !u.items.length }
  const only = (a: string) => a === account
  const p = performance(m.engine, m.tx, m.holdings, m.fx, only, undefined, m.reports)
  const positions = m.holdings.filter(h => h.account === account && Math.abs(h.quantity) > 1e-6)
    .map(h => ({ symbol: h.symbol, name: h.name ?? h.symbol, quantity: +h.quantity.toFixed(6), value: h.value, ...(h.fromReport ? { fromReport: h.fromReport } : {}) }))
  const cash = p.cash.filter(c => Math.abs(c.amount) >= 0.005).map(c => ({ currency: c.currency, amount: +c.amount.toFixed(2), ...(c.fromReport ? { fromReport: c.fromReport } : {}) }))
  const rep = m.reports.find(r => r.account === account)
  const cashUnknown = !!rep && rep.cash === undefined
  return { positions, cash, cashUnknown, ...(rep ? { report: { asOf: rep.asOf, source: rep.manual ? 'wpis ręczny' : `raport ${rep.broker}` } } : {}),
    empty: !positions.length && !cash.length && !cashUnknown }
}
