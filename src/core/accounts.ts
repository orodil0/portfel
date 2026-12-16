import { qtyAfter, txOrder } from './lots'
import type { Account, Tx } from './types'

/** Ręczne rachunki i archiwum (plan B1). Czysta logika bez bazy. */

export const isArchived = (a: Account | undefined) => !!a?.archived
export const activeAccounts = (list: Iterable<Account>) => [...list].filter(a => !a.archived)

/** Klucz nowego rachunku: instytucja + numer, a bez numeru – unikalny znacznik. */
export function newAccountKey(broker: string, number: string, existing: Set<string>, now = Date.now()) {
  const b = broker.trim() || 'Własny'
  const n = number.trim() || 'R' + now.toString(36).toUpperCase()
  const key = `${b}|${n}`
  if (existing.has(key)) throw new Error(`Rachunek ${b} ${n} już istnieje.`)
  return { key, broker: b, number: n }
}

/** Co zostaje na rachunku według historii operacji: papiery z niezerową liczbą i gotówka per waluta. */
export function leftovers(tx: Tx[], account: string) {
  const qty = new Map<string, number>(), cash = new Map<string, number>()
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v)
  for (const t of [...tx].sort(txOrder)) {
    if (t.account !== account) continue
    if (t.type === 'BUY') { add(qty, t.symbol ?? '?', t.quantity); add(cash, t.currency, -(t.quantity * t.price + (t.fee ?? 0))) }
    else if (t.type === 'SELL') { add(qty, t.symbol ?? '?', -t.quantity); add(cash, t.currency, t.quantity * t.price - (t.fee ?? 0)) }
    else if (t.type === 'SPLIT') qty.set(t.symbol ?? '?', qtyAfter(qty.get(t.symbol ?? '?') ?? 0, t))
    else add(cash, t.currency, t.amount ?? 0)
  }
  return {
    positions: [...qty].filter(([, q]) => Math.abs(q) > 1e-6).map(([symbol, quantity]) => ({ symbol, quantity: +quantity.toFixed(6) })),
    cash: [...cash].filter(([, v]) => Math.abs(v) >= 0.01).map(([currency, amount]) => ({ currency, amount: +amount.toFixed(2) })),
  }
}
