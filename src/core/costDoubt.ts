/**
 * #301: przed #304 koszt mógł przejść z jednego papieru na drugi pod tym samym symbolem (dwa różne ISIN). Po samym koszcie
 * tego nie widać, więc przejęty koszt jest „do sprawdzenia”, gdy spis walorów zna pod symbolem u tego brokera więcej niż jeden ISIN.
 */
import { instrumentFacts, type Instruments } from './instruments'
import type { IsinAnswers } from './isinQuestions'
import type { Snapshot, Tx } from './types'

/** Zwraca test „ten symbol u tego brokera ma więcej niż jeden ISIN i użytkownik nie uznał ich za jeden papier”. */
export function carriedDoubt(registry: Instruments, tx: Tx[], snapshots: Snapshot[], answers: IsinAnswers): (broker: string, symbol: string) => boolean {
  const facts = instrumentFacts(registry, tx, snapshots)
  return (broker, symbol) => {
    const own = <T,>(o: Record<string, T>) => (Object.prototype.hasOwnProperty.call(o, symbol) ? o[symbol] : undefined)
    const isins = new Set((own(facts) ?? []).filter(f => f.field === 'isin' && f.broker === broker).map(f => f.value))
    if (isins.size < 2) return false
    const same = own(answers)
    return !(same && !same.different && [...isins].every(i => same.isins.includes(i)))
  }
}
