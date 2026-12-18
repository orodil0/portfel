/**
 * #52 (decyzja właściciela 18.12): dzień operacji liczymy w czasie polskim, z regułą osobno dla każdego źródła.
 *
 * Źródła zapisują czas na dwa sposoby:
 *  – XTB i bilans otwarcia: godzina z pliku/raportu zapisana wprost („czas ścienny” z literą Z) – dzień jest już poprawny;
 *  – mBank, CSV według szablonu i formularz: prawdziwa chwila w UTC – operacja z 1 stycznia 00:30 czasu polskiego
 *    ma zapis 31 grudnia 23:30Z i trafiała do poprzedniego dnia, a przy Nowym Roku do poprzedniego roku.
 *
 * Model pracuje na jednym zapisie: czas ścienny w Polsce. Dane w bazie i w kopii zostają bez zmian – przeliczenie
 * odbywa się przy odczycie, a prawdziwa chwila zostaje w polu `at` (formularze edycji pracują na niej).
 */
import type { Tx } from './types'

const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** Chwila (ISO) → czas ścienny w Polsce zapisany jak ISO z literą Z. Błędna data wraca bez zmian. */
export function warsawWall(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return iso
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map(x => [x.type, x.value]))
  const ms = String(new Date(t).getUTCMilliseconds()).padStart(3, '0')
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}:${p.second}.${ms}Z`
}

/** Źródła, których `date` jest prawdziwą chwilą UTC. Pozostałe (XTB, bilans otwarcia) niosą godzinę z pliku wprost. */
const INSTANT: ReadonlySet<Tx['source']> = new Set(['mbank', 'csv', 'manual'])

/** Operacje w zapisie modelu: `date` = czas ścienny w Polsce, `at` = oryginalny zapis z bazy (tylko gdy się różni). */
export function bookTx(tx: Tx[]): Tx[] {
  return tx.map(t => {
    if (!INSTANT.has(t.source)) return t
    const date = warsawWall(t.date)
    return date === t.date ? t : { ...t, date, at: t.date }
  })
}

/** Wpisy, którym reguła zmienia dzień (do pokazania użytkownikowi i do testów). */
export const movedDays = (tx: Tx[]) => bookTx(tx).filter(t => t.at && t.at.slice(0, 10) !== t.date.slice(0, 10))
