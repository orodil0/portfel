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
  /** #267: pozycja zapisana wersją, która oznacza ręczne edycje (`handEdited`). Bez znacznika edycje mogły nie zostać oznaczone. */
  marked?: boolean
  /** Raport, ceny i wyceny, które plik podał bez zmian: [tabela, klucz, skrót wiersza] – cofnięcie wcześniejszego importu ich nie usuwa. */
  echo?: [JournalTable, unknown, string][]
  /** Koszty nabycia, które podał raport z tego pliku: [symbol, liczba, koszt]. */
  costs?: [string, number, number, string?][]
  /** Wiersze raportu bez kosztu: [symbol, liczba, ISIN z pliku]; przy raporcie zapisywane zawsze, także puste. Brak pola (starsze
   * wpisy) = nie wiadomo, czy takie były, więc wpis nie potwierdza kosztu na pewno. */
  bare?: [string, number, string][]
  /** #318: raport z tego pliku – rachunek i chwila raportu. Razem z `costs` i `bare` to pełne wiersze; z raportów obowiązujących
   * importów wynika koszt przejmowany między raportami. Brak pola (starsze wpisy) = wpis nie jest źródłem kosztu. */
  report?: [string, string]
  /** Starszy raport (i jego ceny) pominięty, bo był już nowszy – wraca po cofnięciu nowszego. */
  shadow?: ShadowRow[]
}
export interface ShadowRow { table: 'snapshots' | 'prices'; key: string; row: { asOf: string } }
/** Tabele, w których pliki powtarzają te same dane. */
export const ECHO_TABLES: JournalTable[] = ['snapshots', 'prices', 'valuations']

export interface Journal { seq: number; entries: JournalEntry[] }

export const JOURNAL_TABLES: JournalTable[] = ['tx', 'accounts', 'snapshots', 'prices', 'valuations', 'issues', 'meta']

/**
 * Wiersz „sprzed” musi być wierszem TEGO klucza: przy cofaniu jest zapisywany według własnego klucza głównego, więc niespójny wpis
 * (np. z uszkodzonej kopii) nadpisałby dane innego rachunku.
 */
export function beforeFits(table: JournalTable, key: unknown, before: unknown): boolean {
  if (before === null) return true
  if (table === 'meta') return typeof key === 'string' && before !== undefined
  if (!before || typeof before !== 'object' || Array.isArray(before)) return false
  const b = before as Record<string, unknown>
  switch (table) {
    case 'tx': case 'issues': return Number.isInteger(key) && b.id === key
    case 'accounts': return typeof key === 'string' && b.key === key && typeof b.broker === 'string'
    case 'snapshots': return typeof key === 'string' && b.account === key && Array.isArray(b.positions)
    case 'prices': return typeof key === 'string' && b.symbol === key
    case 'valuations': return Array.isArray(key) && key.length === 2 && b.account === key[0] && b.date === key[1]
  }
}

/** Kontrola sekcji dziennika w kopii zapasowej: kształt oraz zgodność przechowywanych wierszy z ich kluczami. */
export function validJournal(v: unknown): v is Journal {
  const o = v as Journal
  const str = (x: unknown) => typeof x === 'string'
  return !!o && typeof o === 'object' && Number.isInteger(o.seq) && o.seq >= 0 && Array.isArray(o.entries) && o.entries.every(e => !!e && typeof e === 'object'
    && str(e.id) && str(e.at) && str(e.file) && str(e.print) && str(e.broker) && Array.isArray(e.accounts) && e.accounts.every(str)
    && Number.isInteger(e.added) && Number.isInteger(e.same) && (e.noUndo === undefined || str(e.noUndo)) && (e.undone === undefined || str(e.undone))
    && (e.changes === undefined || (Array.isArray(e.changes) && e.changes.every(c => !!c && typeof c === 'object' && JOURNAL_TABLES.includes(c.table) && c.key !== undefined && c.key !== null && 'before' in c && beforeFits(c.table, c.key, c.before) && str(c.after)
      && (c.table !== 'meta' || JOURNAL_META.includes(c.key as string)))))
    && (e.marked === undefined || typeof e.marked === 'boolean')
    && (e.costs === undefined || (Array.isArray(e.costs) && e.costs.every(x => Array.isArray(x) && str(x[0]) && Number.isFinite(x[1]) && Number.isFinite(x[2]) && (x[3] === undefined || typeof x[3] === 'string'))))
    && (e.bare === undefined || (Array.isArray(e.bare) && e.bare.every(x => Array.isArray(x) && str(x[0]) && Number.isFinite(x[1]) && typeof x[2] === 'string')))
    && (e.report === undefined || (Array.isArray(e.report) && e.report.length === 2 && e.report.every(str)))
    && (e.echo === undefined || (Array.isArray(e.echo) && e.echo.every(x => Array.isArray(x) && ECHO_TABLES.includes(x[0]) && x[1] !== undefined && x[1] !== null && str(x[2]))))
    && (e.shadow === undefined || (Array.isArray(e.shadow) && e.shadow.every(x => !!x && (x.table === 'snapshots' || x.table === 'prices') && !!x.row && str(x.row.asOf) && beforeFits(x.table, x.key, x.row)))))
}

/**
 * Dziennik po przywróceniu kopii BEZ sekcji dziennika (starsza kopia): zostają tylko pozycje, na które wskazują przywrócone operacje.
 * Pozostałe opisywałyby dane, których już nie ma. Cofnięcie i tak sprawdza każdy wiersz z zapisanym stanem.
 */
export function journalFor(j: Journal, tx: { imports?: unknown }[]): Journal {
  const used = new Set(tx.flatMap(t => (Array.isArray(t.imports) ? t.imports : [])))
  return { seq: j.seq, entries: j.entries.filter(e => used.has(e.id)) }
}
