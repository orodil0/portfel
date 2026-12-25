import type { Account, ImportProblem, Snapshot, Tx, Valuation } from '../core/types'
import type { Cover } from '../core/issueClose'
import type { AccountAliases } from './account'
import type { Sheet } from '../core/parsers/xtb'
import type { Aliases } from '../core/parsers/columns'
import type { XtbLayout } from './xtb/ledger'
import type { ReplaceConsent } from './xtb/decisions'

export type BrokerId = 'xtb' | 'pko' | 'mbank' | 'csv'

export interface BrokerInfo {
  id: BrokerId
  /** Nazwa zapisywana w polu `broker` rachunku. */
  name: string
  /** Źródło operacji (`Tx.source`) i jego nazwa w interfejsie. */
  source?: Tx['source']
  sourceLabel?: string
  /** Symbole bez sufiksu w PLN na rachunkach tego domu to GPW. */
  plnIsGpw: boolean
}

/** Treść pliku odczytana raz, wspólna dla wszystkich domów. */
export type FileContent =
  | { kind: 'text' | 'pdf'; text: string }
  | { kind: 'sheets'; sheets: Sheet[]; fileName: string; aliases: Aliases }

export interface ImportContext {
  file: File
  /** XTB: zgoda z karty wstrzymanego importu (ImportNeedsDecision.consent; samo `true` nie wystarcza do usunięcia danych),
   *  układ kolumn wskazany przez użytkownika i czy go zapamiętać. */
  force?: ReplaceConsent
  layout?: Partial<XtbLayout>
  remember?: boolean
  /** #71: decyzja z karty wyboru rachunku: rachunek z pliku → rachunek docelowy (ten sam klucz = nowy, osobny rachunek). */
  accounts?: AccountAliases
  /** #71 B: wiersze zbieżne z dawnym celem, które użytkownik jawnie uznał za odrębne operacje (identyfikatory z karty). */
  distinct?: string[]
  /** #72: przypisania rachunków widziane przy wyświetleniu karty (ImportNeedsAccount.seen) – zmiana od tej chwili przerywa zapis. */
  seen?: Record<string, string | null>
  /** #72: rachunki z pliku istniejące przy wyświetleniu karty (ImportNeedsAccount.existed) – powstanie rachunku od tej chwili wstrzymuje zapis na inny cel. */
  existed?: string[]
  /** Paczka kilku plików: kontrolę mBank z raportem robimy raz, po wszystkich (`ImportBatch.finish`). */
  batch?: ImportBatchLike
  /**
   * #72: rachunki docelowe, na których po dopisaniu pliku ma powstać bilans otwarcia z ręcznego stanu. Bilans i jego oznaczenie
   * zapisują się W TEJ SAMEJ transakcji co operacje, przypisanie i powiązanie – błąd w dowolnym kroku zostawia stan sprzed importu.
   */
  opening?: string[]
  /** Odpowiedź z karty zbieżnych operacji (ImportNeedsOverlap): odcisk pokazanej listy i wiersze uznane za odrębne operacje. */
  overlap?: { print: string; distinct: string[] }
}

/** Paczka kilku plików widziana przez wspólny zapis: kontrole odkładane na koniec. */
export interface ImportBatchLike { defer(account: string, file: string, check: DeferredCheck, journalId?: string): void; finish(): Promise<string[]> }

// ───────────────────────── Szkic importu ─────────────────────────
// Moduł domu maklerskiego tylko czyta plik i oddaje szkic. Nie sięga do bazy: rachunek ustala, pytania zadaje, zgody sprawdza
// i wszystko zapisuje w jednej transakcji wspólny zapis (src/brokers/commit.ts). Cechy szczególne domu opisuje szkic.

/** Rachunek podany w pliku. Klucz rachunku to `${broker}|${number}`. */
export interface DraftAccount { broker: string; number: string
  /** Rodzaj rachunku według pliku – tylko propozycja, nie zmienia wyboru użytkownika. */
  wrapper?: Account['wrapper']
  /** Nazwa nadawana rachunkowi, dopóki ma nazwę domyślną. */
  label?: string }

/** Operacja z pliku. */
export interface DraftRow {
  /** Klucz rachunku z pliku. */
  account: string
  /** Treść operacji; rachunek docelowy i identyfikator nadaje wspólny zapis. */
  tx: Omit<Tx, 'account' | 'id'>
  /** Numer wiersza w pliku – do komunikatów. */
  line?: number
  /**
   * Uwaga zapisywana w rejestrze tylko wtedy, gdy wiersz zostanie dopisany jako nowa operacja.
   * Funkcja dostaje operacje zapisane na rachunku docelowym przed tym importem i może z uwagi zrezygnować.
   */
  whenAdded?: ImportProblem | ((stored: Tx[]) => ImportProblem | undefined)
}

/** Identyfikatory wiersza na rachunku docelowym. `legacy`, `deviceId`, `deviceLegacy` – starsze zapisy tego samego wiersza. */
export interface RowIds { extId: string; k?: number; legacy?: string; deviceId?: string; deviceLegacy?: string }

/** Stan zapisany po imporcie, na którym dom opiera kontrolę z raportem i komunikat. */
export interface CheckState {
  /** Ostatni znany raport rachunku po zapisie. */
  snapshot?: Snapshot
  /** Wszystkie operacje rachunku po zapisie (tylko gdy `needsTx`). */
  tx: Tx[]
  /** Import w paczce kilku plików. */
  batch: boolean
}
/** Wynik kontroli z raportem: różnice i zakres, w którym kontrola faktycznie się odbyła (#10, #53). */
export interface CheckResult { problems: ImportProblem[]; scope?: { positions: boolean; cash: boolean } }
/**
 * Kontrola odkładana na koniec paczki plików (raport porównany z pełną historią, niezależnie od kolejności plików).
 * Rachunek jest sprawdzany raz: próbujemy kontroli w kolejności `order`, a pierwsza, która się odbyła, jest jedyną.
 */
export interface DeferredCheck {
  /** Nazwa domu w komunikacie i rejestrze. */
  name: string
  /** Kolejność prób dla rachunku; z kilku plików o tym samym numerze zostaje jeden (patrz `until`). */
  order: number
  /** Koniec zakresu dat pliku: z kilku plików rachunku liczy się najpóźniejszy. Bez zakresu – ostatnio wczytany. */
  until?: string
  /** Czy po zapisie pliku kontrolę w ogóle odkładać (np. raport jest ostatnim znanym stanem rachunku). */
  when?(state: CheckState): boolean
  run(state: CheckState): CheckResult | undefined
  line(account: string, state: CheckState, result: CheckResult, issues: number): string
}

/** Zastąpienie zapisanej historii rachunku treścią pliku (#8, #50) – zgoda sprawdzana w transakcji zapisu. */
export interface DraftReplace<Consent = unknown> {
  /** Które zapisane operacje rachunku plik zastępuje. */
  old(t: Tx): boolean
  /** Ocena na stanie bazy z chwili zapisu: `ask` wstrzymuje import do decyzji użytkownika, nic nie jest zmieniane. */
  assess(old: Tx[], rawRows: unknown[], consent: Consent | undefined, edits: Record<string, unknown>): { ask: Error } | { forced: boolean; regrouped: number }
}

/** Co się zapisało – dla komunikatu końcowego. */
export interface Outcome {
  added: number
  /** Wiersze rozpoznane jako już zapisane. */
  same: number
  /** Pominięte jako zapisane na innym rachunku albo zbieżne z wcześniejszym importem. */
  skipped: number
  /** Wstrzymane jako możliwe powtórzenie z inną godziną. */
  held: number
  /** Liczba spraw zapisanych w rejestrze „Do poprawy”. */
  issues: number
  /** Rachunek docelowy pierwszego rachunku z pliku. */
  account: string
  /** Nazwa rachunku wskazanego dla pliku bez numeru rachunku; w pozostałych przypadkach klucz rachunku. */
  label: string
  /** Dopisek o dopisaniu do innego rachunku. */
  note: string
  /** Zmiany bilansu otwarcia zapisane razem z importem. */
  opened: number
  state: CheckState
  check?: CheckResult
  /** Zastąpiona historia: liczba usuniętych operacji i wierszy źródłowych. */
  replaced?: { removed: number; raw: number; forced: boolean; regrouped: number }
}

export interface Draft {
  /** Nazwa domu w rejestrze spraw. */
  broker: string
  /** Plik bez danych do zapisania: gotowy komunikat, nic się nie zmienia. */
  nothing?: string
  /** Rachunki z pliku; pierwszy jest rachunkiem raportu, kontroli i zastąpienia. */
  accounts: DraftAccount[]
  /**
   * Skąd rachunek docelowy:
   * `file` – zawsze rachunek z pliku;
   * `ask` – rachunek z pliku, a gdy go nie ma i są rachunki dodane ręcznie, decyduje użytkownik (#71, #72);
   * `noNumber` – plik nie podaje numeru: rachunek wskazuje użytkownik; `net` to saldo sztuk na walor do podpowiedzi.
   */
  routing: 'file' | 'ask' | { noNumber: { label: string; net: Record<string, number> } }
  rows: DraftRow[]
  /** Identyfikatory wierszy (w kolejności `rows`) dla podanego przypisania rachunków. */
  ids(target: (account: string) => string): RowIds[]
  /**
   * `broker` – identyfikator nadaje dom: ten sam identyfikator to ta sama operacja.
   * `content` – identyfikator jest skrótem treści wiersza: rozpoznawane są też starsze zapisy, wpisy z inną godziną i powtórzenia z innego pliku.
   */
  idsFrom: 'broker' | 'content'
  /** Pola dopisywane do każdej nowej operacji (źródło, plik). */
  stamp?: Partial<Tx>
  /** Odcisk treści pliku. */
  print?: string
  /** Raport rachunku: stan, ceny (gdy bez stanu) i dzienne wyceny. */
  snapshot?: Snapshot
  prices?: { symbol: string; price: number; currency: string; asOf: string; source: string }[]
  valuations?: Omit<Valuation, 'account'>[]
  /** Problemy pliku do rejestru; `cover` – zakres dat pliku, `kind` – rodzaj pliku (zamykanie spraw ponownym importem, #230). */
  problems?: { rows: ImportProblem[]; cover?: Cover | null; kind?: string }
  replace?: DraftReplace<any>
  /** Poprawki zapisanych operacji rachunku po dopisaniu nowych (np. nazwy starych dywidend). */
  after?(tx: Tx[]): { id: number; changes: Partial<Tx> }[]
  /** Ustawienia zapisywane razem z importem (np. zapamiętany układ kolumn). */
  meta?: Record<string, unknown>
  /** Co wolno skontrolować z raportem. */
  check?: { needsTx?: boolean; run(state: CheckState): CheckResult | undefined; deferred?: DeferredCheck }
  message(o: Outcome): string
}

/** Plik rozpoznany przez dom: opis na listę wybranych plików i odczyt do szkicu. */
export interface Recognized {
  label: string
  /** Plik bez numeru rachunku: w paczce czytany po pozostałych. */
  late?: boolean
  read(ctx: ImportContext): Draft
}

export interface BrokerModule {
  info: BrokerInfo
  recognize(content: FileContent): Recognized | null
}
