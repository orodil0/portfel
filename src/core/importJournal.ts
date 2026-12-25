/**
 * Dziennik importów (etap 4): typy i kontrole bez dostępu do bazy – używane też przez kontrolę kopii zapasowej.
 */
export const JOURNAL_KEY = 'importJournal'
/** Ile ostatnich importów przechowuje stan „sprzed” potrzebny do cofnięcia i ile pozycji ma lista. */
export const UNDO_KEPT = 50, JOURNAL_MAX = 200
/** Łączny rozmiar przechowywanych stanów „sprzed” (znaki JSON); starsze importy tracą cofanie, gdy go przekroczą. */
export const UNDO_BYTES = 2_000_000
/** Ustawienia, które import może zmienić. */
export const JOURNAL_META = ['accountAliases', 'importLinks', 'importChoices', 'columnAliases']

export type JournalTable = 'tx' | 'accounts' | 'snapshots' | 'prices' | 'valuations' | 'issues' | 'meta'
/** Zmiana jednego wiersza: `before` – wiersz sprzed importu (null = nie istniał), `after` – skrót wiersza po imporcie ('' = usunięty). */
export interface JournalChange { table: JournalTable; /** Klucz główny wiersza. */ key: unknown; before: unknown; after: string }
export interface JournalEntry {
  id: string
  at: string
  file: string
  /** Odcisk treści pliku. */
  print: string
  broker: string
  /** Rachunki docelowe. */
  accounts: string[]
  added: number
  /** Operacje z pliku, które już były w aplikacji. */
  same: number
  /** Zmiany do cofnięcia; brak = bez przycisku „Cofnij” (powód w `noUndo`). */
  changes?: JournalChange[]
  noUndo?: string
  /** Kiedy import został cofnięty. */
  undone?: string
}
export interface Journal { seq: number; entries: JournalEntry[] }

export const JOURNAL_TABLES: JournalTable[] = ['tx', 'accounts', 'snapshots', 'prices', 'valuations', 'issues', 'meta']

/** Kontrola sekcji dziennika w kopii zapasowej: kształt, bez interpretacji przechowywanych wierszy. */
export function validJournal(v: unknown): v is Journal {
  const o = v as Journal
  const str = (x: unknown) => typeof x === 'string'
  return !!o && typeof o === 'object' && Number.isInteger(o.seq) && o.seq >= 0 && Array.isArray(o.entries) && o.entries.every(e => !!e && typeof e === 'object'
    && str(e.id) && str(e.at) && str(e.file) && str(e.print) && str(e.broker) && Array.isArray(e.accounts) && e.accounts.every(str)
    && Number.isInteger(e.added) && Number.isInteger(e.same) && (e.noUndo === undefined || str(e.noUndo)) && (e.undone === undefined || str(e.undone))
    && (e.changes === undefined || (Array.isArray(e.changes) && e.changes.every(c => !!c && typeof c === 'object' && JOURNAL_TABLES.includes(c.table) && c.key !== undefined && c.key !== null && 'before' in c && str(c.after)
      && (c.table !== 'meta' || JOURNAL_META.includes(c.key as string))))))
}

/**
 * Dziennik po przywróceniu kopii BEZ sekcji dziennika (starsza kopia): zostają tylko pozycje, na które wskazują przywrócone operacje.
 * Pozostałe opisywałyby dane, których już nie ma. Cofnięcie i tak sprawdza każdy wiersz z zapisanym stanem.
 */
export function journalFor(j: Journal, tx: { imports?: unknown }[]): Journal {
  const used = new Set(tx.flatMap(t => (Array.isArray(t.imports) ? t.imports : [])))
  return { seq: j.seq, entries: j.entries.filter(e => used.has(e.id)) }
}
