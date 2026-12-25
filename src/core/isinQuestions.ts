/**
 * #68, krok 1: dwa różne ISIN pod jednym symbolem, których nie widać w bieżących danych (jeden papier sprzedany, raport zastąpiony),
 * ale pamięta je spis walorów. Sama ta wiedza nic nie zmienia w wycenie – spółka może zmienić ISIN i to nadal ten sam papier.
 * Dopiero odpowiedź „dwa różne papiery” robi z symbolu konflikt. Czysta logika, bez bazy.
 */
import type { Instruments } from './instruments'
import { validIsin } from './instruments'
import type { SymbolConflict } from './identity'

export const ANSWERS_KEY = 'instrumentAnswers'
/** Symbol → odpowiedź użytkownika i ISIN-y, których dotyczyła (kolejny ISIN pyta ponownie). */
export type IsinAnswers = Record<string, { isins: string[]; different: boolean }>

export function validAnswers(v: unknown): v is IsinAnswers {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(a => !!a && typeof a === 'object' && typeof a.different === 'boolean'
    && Array.isArray(a.isins) && a.isins.length > 1 && a.isins.every((i: unknown) => typeof i === 'string' && validIsin(i)))
}

const isinsOf = (reg: Instruments, symbol: string) => [...new Set(reg[symbol]!.filter(f => f.field === 'isin').map(f => f.value))].sort()

/** ISIN-y symboli, które użytkownik uznał za dwa różne papiery – tylko te, które nadal są w danych (cofnięty import je zabiera). */
export function separatedIsins(facts: Instruments, answers: IsinAnswers): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [symbol, a] of Object.entries(answers)) {
    if (!a.different || !Object.prototype.hasOwnProperty.call(facts, symbol)) continue
    const present = isinsOf(facts, symbol).filter(i => a.isins.includes(i))
    if (present.length > 1) out[symbol] = present
  }
  return out
}

export interface IsinQuestion {
  symbol: string
  isins: string[]
  /** Skąd znamy każdy ISIN: dom i dzień najpóźniejszego pliku. */
  sources: { isin: string; broker: string; day: string }[]
  /** Dotychczasowa odpowiedź; `pending` – trzeba (ponownie) zapytać. */
  different?: boolean
  pending: boolean
}
/** `visible` – konflikty widoczne w samych operacjach i raportach: te działają jak dotąd i o nic nie pytamy. */
export function isinQuestions(facts: Instruments, visible: Map<string, SymbolConflict>, answers: IsinAnswers): IsinQuestion[] {
  return Object.keys(facts).sort().flatMap(symbol => {
    const isins = isinsOf(facts, symbol)
    if (isins.length < 2 || (visible.get(symbol)?.isins.length ?? 0) > 1) return []
    const sources = isins.map(isin => {
      const f = facts[symbol]!.filter(x => x.field === 'isin' && x.value === isin).sort((a, b) => a.day.localeCompare(b.day)).at(-1)!
      return { isin, broker: f.broker, day: f.day }
    })
    const a = Object.prototype.hasOwnProperty.call(answers, symbol) ? answers[symbol] : undefined
    return [{ symbol, isins, sources, ...(a ? { different: a.different } : {}), pending: !a || isins.some(i => !a.isins.includes(i)) }]
  })
}
