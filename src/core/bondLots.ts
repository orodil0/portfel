/**
 * Obligacje detaliczne na rachunku znanym tylko z raportów (zgłoszenie właściciela 18.12).
 * Raport nie podaje zakupów, ale nazwa serii mówi, kiedy obligację kupiono (wykup − okres) i po ile (100 zł).
 * Gdy użytkownik nie potwierdził wpłat na rachunek, te dane wystarczą, żeby obligacje weszły do wyniku w czasie:
 * zakup jako wniesienie kapitału w miesiącu z nazwy serii, a wartość między zakupem a dziś rozłożona równomiernie
 * (obligacje oszczędnościowe naliczają odsetki stopniowo, bez notowań). Reszta rachunku zostaje poza wynikiem.
 */
import { bondInfo } from './bonds'
import type { Holding } from './tax'
import type { Tx } from './types'

export interface BondLot { account: string; symbol: string; /** Dzień zakupu (RRRR-MM-DD): z nazwy serii albo wpisany przez użytkownika. */ bought: string; quantity: number; cost: number; value: number }

/** Pozycje obligacji z raportu, dla których znamy koszt, datę i dzisiejszą wartość. `accounts` – rachunki bez potwierdzonych wpłat. */
export function reportBondLots(holdings: Holding[], accounts: Set<string>, today: string): BondLot[] {
  return holdings.filter(h => h.fromReport && accounts.has(h.account) && bondInfo(h.symbol) && h.value !== null && h.gain !== null && h.cost > 0 && h.quantity > 0 && h.firstLot.slice(0, 10) < today)
    .map(h => ({ account: h.account, symbol: h.symbol, bought: h.firstLot.slice(0, 10), quantity: h.quantity, cost: h.cost, value: h.value! }))
}

/** Zakupy do serii wartości: papiery wniesione w dniu zakupu po koszcie (przepływ zewnętrzny, bez gotówki). Tylko do wyliczeń – nie do zapisu. */
export const bondTx = (lots: BondLot[]): Tx[] => lots.map(l => ({ account: l.account, date: `${l.bought}T12:00:00.000Z`, type: 'BUY', symbol: l.symbol, quantity: l.quantity,
  price: l.cost / l.quantity, currency: 'PLN', fee: 0, amount: 0, source: 'opening' }))

/** Szacowana wartość obligacji rachunku w danym dniu: od kosztu w dniu zakupu równomiernie do dzisiejszej wartości; przed zakupem 0. */
export function bondValueAt(lots: BondLot[], account: string, day: string, today: string): number {
  let v = 0
  for (const l of lots) {
    if (l.account !== account || day < l.bought) continue
    const span = Date.parse(today) - Date.parse(l.bought)
    v += l.cost + (l.value - l.cost) * (span > 0 ? Math.min(1, (Date.parse(day) - Date.parse(l.bought)) / span) : 1)
  }
  return v
}
