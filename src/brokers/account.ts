/** Pytanie o rachunek docelowy – wspólne dla domów, których plik może dotyczyć istniejącego rachunku. */
import type { Tx } from '../core/types'

/** #71 (etap C): rachunek z pliku CSV, którego nie ma w aplikacji – do decyzji: nowy rachunek czy dopisanie do istniejącego ręcznego. */
export interface NewFileAccount { key: string; broker: string; number: string; rows: number; symbols: string[]
  /** Plik nie podaje numeru rachunku (PKO – historia zleceń): rachunek, do którego pasuje po stanie papierów – wybór domyślny na karcie. */
  suggest?: string
  /** Plik bez numeru rachunku: pytamy zawsze, a wyboru nie zapamiętujemy na przyszłe pliki. */
  noNumber?: boolean
  /** Plik bez numeru rachunku, a w aplikacji nie ma jeszcze żadnego rachunku tego domu: nowy rachunek albo najpierw raport z numerem. */
  noTarget?: boolean
  /** Ten rachunek z pliku był już dopisywany do innego rachunku, który zniknął albo trafił do archiwum: nowy rachunek policzyłby te same operacje drugi raz. */
  lost?: { key: string; label: string; archived?: string; ops: number }
  /**
   * #71 B: rachunek z pliku ISTNIEJE w aplikacji, a zapamiętane przypisanie kieruje ten plik na inny rachunek (`key`).
   * `overlap` – wiersze pliku, które już są zapisane na tamtym rachunku; `id` to identyfikator, jaki wiersz dostałby na rachunku z pliku.
   */
  conflict?: { key: string; label: string; archived?: string; ops: number; own: number; ownLabel: string; overlap: { row: number; text: string; id: string; onBoth: boolean; /** Dopasowanie do starszego wpisu z inną godziną (inna strefa czasowa) – niepewne. */ shifted?: boolean }[] }
  /**
   * #72: rachunek z pliku POWSTAŁ po wyświetleniu pytania (np. import w innej karcie), a wybór z karty wskazywał inny rachunek –
   * decyzja zapadła na nieaktualnym stanie. `overlap` – wiersze pliku już zapisane na nowo powstałym rachunku (`id` = identyfikator wiersza na nim).
   */
  appeared?: { label: string; ops: number; overlap: { row: number; text: string; id: string }[] }
  /**
   * #71: dopisanie tego rachunku z pliku do rachunku `key` zostało cofnięte, ale część operacji tam pozostała (pochodzenie niepewne).
   * Osobny wpis dla każdego takiego rachunku (po kilku cofnięciach może ich być kilka; przy starszym zapisie cofnięć – każdy rachunek
   * ze zbieżnymi wpisami). `overlap` – wiersze pliku zbieżne z pozostawionymi wpisami, o których jeszcze nie zdecydowano;
   * zapis gdzie indziej policzyłby je drugi raz.
   */
  left?: { key: string; label: string; overlap: { row: number; text: string; id: string }[] }[] }
export interface ManualTarget { key: string; label: string; /** Dzień ręcznego stanu, jeśli rachunek go ma (YYYY-MM-DD). */ stateAsOf?: string; positions: number; hasHistory: boolean }
/** Import wstrzymany przed zapisem: plik wskazuje nowy rachunek, a w aplikacji są rachunki dodane ręcznie – użytkownik wybiera cel. */
export class ImportNeedsAccount extends Error {
  /**
   * `seen` – zapamiętane przypisania rachunków z pliku w chwili wyświetlenia pytania (klucz bez wpisu = brak przypisania); karta odsyła je z decyzją (#72).
   * `existed` – rachunki z pliku, które w tej chwili istniały w aplikacji; pojawienie się innego przed zapisem unieważnia wybór (#72).
   */
  constructor(public file: File, public unknown: NewFileAccount[], public manual: ManualTarget[], public seen: Record<string, string | null> = {}, public existed: string[] = [],
    /** #71: wiersze pliku dla pytanych rachunków jako operacje (na rachunku z pliku) – do porównania wycen przed zapisem; nic nie jest zapisane. */
    public draft: Tx[] = []) {
    super(unknown.some(u => u.noNumber) ? 'plik nie podaje numeru rachunku – wskaż rachunek, którego dotyczy'
      : unknown.some(u => u.appeared) ? 'rachunek z pliku powstał w aplikacji po wyświetleniu pytania – wybierz jeszcze raz, gdzie zapisać operacje'
      : unknown.some(u => u.conflict) ? 'ten rachunek z pliku był wcześniej dopisywany do innego rachunku – wybierz, gdzie zapisać operacje'
      : unknown.some(u => u.left) ? 'po cofnięciu dopisania część operacji z tego pliku została na innym rachunku – wybierz, co zrobić ze zbieżnymi wierszami' : `plik wskazuje ${unknown.length === 1 ? 'nowy rachunek' : 'nowe rachunki'} – wybierz, czy to osobny rachunek, czy historia rachunku dodanego ręcznie`)
  }
}
/** Trwałe przekierowania rachunku z pliku na istniejący rachunek (meta 'accountAliases'): ponowny import trafia w to samo miejsce. */
export type AccountAliases = Record<string, string>

/** #72: w trakcie importu inny import przypisał ten sam rachunek z pliku gdzie indziej. Nic z tego pliku nie zostało zapisane. */
export class ImportAliasConflict extends Error {
  constructor(public file: File, public account: string, public current: string, public wanted: string) {
    super(`w tym samym czasie inny import przypisał rachunek ${account} z pliku do „${current}”, a ten plik miał trafić na „${wanted}”. Nic nie zapisano – zaimportuj plik ponownie i wybierz rachunek`)
    this.name = 'ImportAliasConflict'
  }
}

/** Wiersz pliku zbieżny treścią z operacją zapisaną wcześniej z pliku według własnego mapowania. */
export interface OverlapRow { row: number; /** Identyfikator, jaki wiersz dostałby przy zapisie. */ id: string; text: string; /** Dzień i plik zapisanej operacji. */ stored: string; /** Nazwa rachunku wiersza (CSV może obejmować kilka). */ account?: string }
/**
 * Import wstrzymany przed zapisem: na rachunku są operacje z pliku CSV (własne mapowanie) o tej samej treści co wiersze tego pliku.
 * Zbieżne wiersze są domyślnie pomijane; `print` – odcisk pokazanej listy, odsyłany z odpowiedzią i sprawdzany przy zapisie.
 */
export class ImportNeedsOverlap extends Error {
  constructor(public file: File, public account: string, public label: string, public rows: OverlapRow[], public print: string,
    /** Wcześniejsze odpowiedzi tego importu (rachunek, zgoda na zastąpienie) – ponowienie z karty przekazuje je dalej. */
    public answers: object = {},
    /** Pytanie w drugą stronę: wczytywany jest CSV, a operacje pochodzą z pliku domu maklerskiego. */
    public house = false) {
    super(`na rachunku „${label}” są już operacje z pliku ${house ? 'domu maklerskiego' : 'CSV'} o tej samej treści co ${rows.length} ${rows.length === 1 ? 'wiersz' : 'wierszy'} tego pliku – zdecyduj, czy to te same operacje`)
    this.name = 'ImportNeedsOverlap'
  }
}
