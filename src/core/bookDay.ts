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
import type { Snapshot, Tx } from './types'

const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** Chwila (ISO) → czas ścienny w Polsce zapisany jak ISO z literą Z. Błędna data wraca bez zmian. */
export function warsawWall(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return iso
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map(x => [x.type, x.value]))
  const ms = String(new Date(t).getUTCMilliseconds()).padStart(3, '0')
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}:${p.second}.${ms}Z`
}

/**
 * Chwila raportu w zegarze operacji z modelu (`bookTx`). Raport niesie chwilę UTC, a operacje z plików i wpisane ręcznie są w modelu
 * w czasie polskim – porównanie wprost liczyło operację z ostatnich 1–2 godzin przed raportem jako późniejszą niż raport.
 * Raport XTB (godzina z pliku wprost, jak jego operacje) i stan wpisany ręcznie (koniec dnia) zostają bez zmian.
 * Do porównań z datami operacji; `asOf` w bazie i na ekranie się nie zmienia.
 */
export const reportCut = (s: Pick<Snapshot, 'asOf' | 'broker' | 'manual'>): string =>
  (s.manual || s.broker === 'XTB' || !s.asOf.endsWith('Z') ? s.asOf : warsawWall(s.asOf))

const pad = (n: number) => String(n).padStart(2, '0')
/**
 * Czas ścienny w Polsce → chwila UTC (ISO), niezależnie od strefy urządzenia (#52).
 * `null`, gdy takiej daty albo godziny w Polsce nie ma (30 lutego, godzina 25, noc przejścia na czas letni 02:00–02:59).
 * Godzina powtórzona przy powrocie do czasu zimowego (ostatnia niedziela października, 02:00–02:59) = pierwsze wystąpienie, czyli czas letni.
 */
export function warsawInstant(y: number, mo: number, d: number, h = 12, mi = 0, s = 0): string | null {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s)
  if (!Number.isFinite(guess)) return null
  const wall = `${String(y).padStart(4, '0')}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}.000Z`
  if (new Date(guess).toISOString() !== wall) return null
  for (const offset of [2, 1]) { // czas letni (wcześniejsza chwila) przed zimowym
    const iso = new Date(guess - offset * 3_600_000).toISOString()
    if (warsawWall(iso) === wall) return iso
  }
  return null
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

/** Operacja z przełomu roku do ręcznej kontroli (#52). Sama obecność na liście nie oznacza błędu. */
export interface YearEdgeOp {
  tx: Tx
  /** Rok, do którego operację zalicza aplikacja (czas polski). */
  year: number
  /** Zapisana chwila operacji (UTC). */
  instant: string
  /** Chwila w UTC wypada w innym roku niż w czasie polskim – tu strefa urządzenia przy imporcie mogła przesądzić o roku. */
  crossing: boolean
}

/**
 * Operacje ze źródeł zapisujących prawdziwą chwilę (mBank, CSV, formularz), które w czasie polskim wypadają 31 grudnia
 * albo 1 stycznia. Wejście: operacje w zapisie modelu (po `bookTx`). Funkcja niczego nie zmienia – to wykaz do przejrzenia.
 */
export function yearEdgeOps(tx: Tx[]): YearEdgeOp[] {
  return tx.filter(t => INSTANT.has(t.source) && /^\d{4}-(12-31|01-01)/.test(t.date))
    .map(t => { const instant = t.at ?? t.date; return { tx: t, year: +t.date.slice(0, 4), instant, crossing: instant.slice(0, 4) !== t.date.slice(0, 4) } })
    .sort((a, b) => b.tx.date.localeCompare(a.tx.date))
}
