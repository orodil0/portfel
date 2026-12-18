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

/** Waluta rachunku: wpisana przy rachunku ręcznym albo jedyna waluta wpłat, wypłat i przelewów w historii (np. rachunek XTB USD). null = nie da się ustalić. */
export function accountCurrency(a: Account | undefined, tx: Tx[]): string | null {
  if (a?.currency) return a.currency
  const key = a?.key, cs = new Set<string>()
  for (const t of tx) if (t.account === key && (t.type === 'DEPOSIT' || t.type === 'WITHDRAWAL' || t.type === 'TRANSFER')) cs.add(t.currency)
  return cs.size === 1 ? [...cs][0] : null
}
/** Wspólna waluta obca widoku: wszystkie rachunki z ustaloną walutą mają tę samą, inną niż złoty. null = widok mieszany albo złotowy. */
export function viewCurrency(accounts: Iterable<Account>, tx: Tx[], keep: (account: string) => boolean): string | null {
  const cs = new Set<string | null>()
  for (const a of accounts) if (keep(a.key)) cs.add(accountCurrency(a, tx))
  const c = cs.size === 1 ? [...cs][0] : null
  return c && c !== 'PLN' ? c : null
}
