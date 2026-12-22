/** Kontrola gotówki przy ręcznym zakupie (np. obligacji skarbowych): zakup nie może wyjść ponad wolne środki rachunku w walucie zakupu. */
import type { Tx } from './types'

export interface Shortfall { need: number; have: number; missing: number; currency: string }

/**
 * @param t nowy zakup (BUY); inne operacje i zakup bez ilości lub ceny nie są kontrolowane
 * @param cash wolne środki rachunku według walut (z `accountState`)
 * @param cashUnknown raport brokera nie podaje salda – nie wiemy, ile jest gotówki, więc nie blokujemy i nie zgadujemy
 * @returns null, gdy środków wystarcza albo nie da się ocenić; inaczej brakująca kwota w walucie zakupu (do groszy)
 */
export function purchaseShortfall(t: Pick<Tx, 'type' | 'quantity' | 'price' | 'fee' | 'currency'>, cash: { currency: string; amount: number }[], cashUnknown = false): Shortfall | null {
  if (t.type !== 'BUY' || cashUnknown) return null
  const need = Math.round((t.quantity * t.price + (t.fee || 0)) * 100) / 100
  if (!Number.isFinite(need) || need <= 0) return null
  const have = Math.round((cash.find(c => c.currency === t.currency)?.amount ?? 0) * 100) / 100
  const missing = Math.round((need - have) * 100) / 100
  return missing > 0.004 ? { need, have, missing, currency: t.currency } : null
}
