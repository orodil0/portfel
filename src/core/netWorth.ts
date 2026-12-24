/**
 * Majątek netto (M4): inwestycje + oszczędności + nieruchomości − zobowiązania. Osobna miara: nie wchodzi do wyniku
 * inwestycji, TWR, XIRR ani podatku. Kwoty w złotych.
 */
import { round2 } from './wealthCommon'
import { savingsSummary, type WealthItem } from './wealth'
import { loansSummary } from './loans'
import { propertiesSummary, type PriceIndex } from './property'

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

/**
 * Od kiedy można porównywać majątek netto: nie wcześniej niż `from` i nie wcześniej niż dzień, od którego aplikacja zna każdy
 * składnik. Bez tego konto dopisane dziś z saldem 50 000 zł wyglądałoby jak przyrost o 50 000 zł od początku roku.
 */
export function historyStart(items: WealthItem[], from: string, reportedSince?: string): string {
  const known = items.map(w => w.kind === 'saving' ? w.balances.map(b => b.date).sort()[0] : w.kind === 'loan' ? w.start : undefined)
  return [from, reportedSince, ...known].filter((d): d is string => !!d).sort().at(-1)!
}

/** Punkty wykresu: początek, końce miesięcy po nim i dziś. */
export function monthPoints(from: string, today: string): string[] {
  if (from >= today) return [today]
  const out = [from]
  let y = +from.slice(0, 4), m = +from.slice(5, 7)
  for (;;) {
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
    if (end >= today) break
    if (end > from) out.push(end)
    if (++m > 12) { m = 1; y++ }
  }
  return [...out, today]
}

/** Majątek netto w dniu; null, gdy brakuje kursu którejś waluty (niepełnej kwoty nie porównujemy). */
export function netWorthAt(items: WealthItem[], investments: number, day: string, ix: PriceIndex | null, rate: (currency: string) => number | null): number | null {
  const savings = savingsSummary(items, day, rate), loans = loansSummary(items, day, rate)
  if (savings.unconverted.length || loans.unconverted.length) return null
  const props = propertiesSummary(items.filter(w => w.kind !== 'property' || w.bought <= day), ix, day)
  return round2(investments + savings.total + props.value - loans.total)
}
