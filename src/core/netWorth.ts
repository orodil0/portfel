/**
 * Majątek netto (M4): inwestycje + oszczędności + nieruchomości − zobowiązania. Osobna miara: nie wchodzi do wyniku
 * inwestycji, TWR, XIRR ani podatku. Kwoty w złotych.
 */
import { round2 } from './wealthCommon'

export interface NetWorthInput {
  /** Wartość wszystkich rachunków inwestycyjnych (pozycje z ceną i wolne środki). */
  investments: number
  /** Wolne środki na rachunkach inwestycyjnych (zawarte w `investments`). */
  cash: number
  savings: { available: number; locked: number; total: number }
  /** Wycena udziałów w nieruchomościach. */
  properties: number
  /** Saldo zobowiązań (dodatnie). */
  loans: number
}
export interface NetWorth {
  total: number
  /** Składniki w kolejności pokazywania; zobowiązania ze znakiem minus. Zerowe pomijamy. */
  parts: { id: 'investments' | 'savings' | 'properties' | 'loans'; value: number }[]
  /** Pieniądze dostępne od ręki: wolne środki na rachunkach + oszczędności bez lokat przed terminem. */
  available: number
  locked: number
}

export function netWorth(x: NetWorthInput): NetWorth {
  const parts: NetWorth['parts'] = [
    { id: 'investments', value: x.investments }, { id: 'savings', value: x.savings.total },
    { id: 'properties', value: x.properties }, { id: 'loans', value: -x.loans },
  ]
  return { total: round2(parts.reduce((s, p) => s + p.value, 0)), parts: parts.filter(p => Math.abs(p.value) >= 0.005),
    available: round2(x.cash + x.savings.available), locked: x.savings.locked }
}
