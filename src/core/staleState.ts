/**
 * #314: zapisany stan rachunku starszy niż raport z nadal obowiązującego importu (dawne „Cofnij import” mogło go tak zostawić).
 * Liczy się tylko pewny związek: fakt z raportu w spisie walorów i import dotyczący wyłącznie tego rachunku. Sama późniejsza
 * operacja niczego nie dowodzi, a raport bez śladu w spisie zostaje niezauważony. Niczego nie zmieniamy.
 */
import type { JournalEntry } from './importJournal'
import type { Instruments } from './instruments'
import type { Snapshot } from './types'

/** Najpóźniejszy dzień raportu tego rachunku wśród podanych (niecofniętych) importów. */
export function reportDay(account: string, entries: JournalEntry[], registry: Instruments): string | undefined {
  const mine = new Set(entries.filter(e => !e.undone && e.accounts.length === 1 && e.accounts[0] === account).map(e => e.id))
  let day: string | undefined
  if (mine.size) for (const facts of Object.values(registry)) for (const f of facts)
    if (f.from === 'raport' && (!day || f.day > day) && f.imports.some(id => mine.has(id))) day = f.day
  return day
}

/** Rachunki, których stan jest starszy niż taki raport: dzień stanu i dzień raportu do ponownego wczytania. */
export function staleStates(snapshots: Snapshot[], entries: JournalEntry[], registry: Instruments): { account: string; have: string; day: string }[] {
  return snapshots.flatMap(s => {
    const day = reportDay(s.account, entries, registry), have = s.asOf.slice(0, 10)
    return day && have < day ? [{ account: s.account, have, day }] : []
  })
}
