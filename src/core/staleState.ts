/**
 * #314: zapisany stan rachunku starszy niż raport z nadal obowiązującego importu (dawne „Cofnij import” mogło go tak zostawić).
 * Liczy się tylko pewny związek: para [rachunek, chwila raportu] z dziennika albo fakt z raportu w spisie walorów i import
 * dotyczący wyłącznie tego rachunku. Sama późniejsza operacja niczego nie dowodzi. Niczego nie zmieniamy.
 */
import type { JournalEntry } from './importJournal'
import type { Instruments } from './instruments'
import type { Snapshot } from './types'

/** Najpóźniejszy dzień raportu tego rachunku wśród podanych (niecofniętych) importów. */
export function reportDay(account: string, entries: JournalEntry[], registry: Instruments): string | undefined {
  const live = entries.filter(e => !e.undone)
  const mine = new Set(live.filter(e => e.accounts.length === 1 && e.accounts[0] === account).map(e => e.id))
  let day: string | undefined
  // #314: dziennik nazywa rachunek i chwilę raportu wprost – także przy imporcie kilku rachunków i bez śladu w spisie
  for (const e of live) {
    const [of, asOf] = e.report ?? [], d = typeof asOf === 'string' && /^\d{4}-\d{2}-\d{2}/.test(asOf) && !Number.isNaN(Date.parse(asOf)) ? asOf.slice(0, 10) : ''
    if (of === account && d && (!day || d > day)) day = d
  }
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
