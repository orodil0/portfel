export type TxType = 'BUY' | 'SELL' | 'DIVIDEND' | 'WHT' | 'FEE' | 'INTEREST' | 'INTEREST_TAX' | 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' | 'SPLIT'
export const TX_TYPES: TxType[] = ['BUY', 'SELL', 'DIVIDEND', 'WHT', 'FEE', 'INTEREST', 'INTEREST_TAX', 'DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'SPLIT']
export const TX_PL: Record<TxType, string> = {
  BUY: 'Kupno', SELL: 'Sprzedaż', DIVIDEND: 'Dywidenda', WHT: 'Podatek u źródła', FEE: 'Opłata',
  INTEREST: 'Odsetki', INTEREST_TAX: 'Podatek od odsetek', DEPOSIT: 'Wpłata', WITHDRAWAL: 'Wypłata',
  TRANSFER: 'Przelew własny / przewalutowanie',
  /** Podział (split) albo scalenie akcji: `quantity` = ile nowych sztuk za 1 starą (10 = podział 1:10, 0.1 = scalenie 10:1). Bez gotówki. */
  SPLIT: 'Podział / scalenie akcji',
}
export type Wrapper = 'Zwykły' | 'IKE' | 'IKZE' | 'OKI'
export const WRAPPERS: Wrapper[] = ['Zwykły', 'IKE', 'IKZE', 'OKI']

/** Rachunek: klucz = broker|numer */
export interface Account { key: string; broker: string; number: string; label: string; wrapper: Wrapper
  /** Dodany ręcznie (nie z importu). */
  manual?: boolean
  /** Waluta rachunku (ręczne rachunki). */
  currency?: string
  /** Data archiwizacji: historia zostaje w podatku i wynikach, rachunek nie przyjmuje nowych operacji. */
  archived?: string
  /** Rodzaj rachunku wybrał/potwierdził użytkownik – import go już nie zmienia (bez tego to tylko propozycja z pliku). */
  wrapperSet?: boolean }

export interface Tx {
  id?: number
  account: string            // Account.key
  date: string               // ISO
  type: TxType
  symbol?: string
  name?: string
  isin?: string
  quantity: number
  price: number              // cena jednostkowa w `currency`
  currency: string
  fee: number
  amount: number             // zdarzenia gotówkowe, znak jak na rachunku
  source: 'xtb' | 'mbank' | 'csv' | 'manual' | 'opening'
  extId?: string
  /** Plik, z którego pochodzi wpis (import CSV) – do wykrywania niejednoznacznych powtórzeń. */
  file?: string; /** Skrót treści pliku, z którego pochodzi wpis CSV – odróżnia dwa różne eksporty o tej samej nazwie (#2). */ batch?: string
  /** #52: 'pl' = data wiersza CSV odczytana według reguły czasu polskiego (zapis od tej reguły). Brak = wpis starszy, którego godzina mogła zależeć od strefy urządzenia. */
  clock?: 'pl'
  /** #71: rachunek z pliku (broker|numer), gdy wiersz CSV został dopisany do innego rachunku – pozwala cofnąć samo powiązanie. */
  origin?: string
  /**
   * #71: skrót treści pliku, który jako JEDYNY dodał ten wpis przy dopisaniu do innego rachunku. Zapisywany razem z wpisem;
   * usuwany trwale, gdy ten sam wpis rozpozna plik o innej treści. Brak = pochodzenie niepewne – cofnięcie powiązania nie usuwa wpisu samo.
   */
  linked?: string
  /** Etap 4: importy z dziennika, które zawierały tę operację. Brak = operacja sprzed dziennika albo ręczna: cofnięcie importu jej nie usuwa. */
  imports?: string[]
  /** #267: wpis z importu zmieniony ręcznie – „Cofnij import” go zostawia. */
  handEdited?: true
  /**
   * Bilans otwarcia: podstawa ceny wpisu – cena sztuki z raportu i chwila tego raportu. Cena wpisu = `unit` × podziały akcji
   * między datą wpisu a `asOf` (wpis sprzed podziału ma cenę sztuki sprzed podziału); `by` = iloczyn zastosowany ostatnio
   * (brak = 1). Cena wpisu inna niż `unit` × `by` znaczy, że zmienił ją użytkownik. Brak pola = wpis starszy albo cena spoza raportu.
   */
  priced?: { unit: number; asOf: string; by?: number }
  note?: string
  /** Wpis z importu poprawiony przez użytkownika (korekta trzymana osobno, przetrwa ponowny import). */
  /** #52: zapis z bazy (prawdziwa chwila UTC), gdy model przeliczył `date` na czas polski. Nie jest zapisywany. */
  at?: string
  edited?: boolean
}

export interface SnapshotPos {
  symbol: string; name: string; quantity: number; price: number | null; currency: string
  value: number; valueCurrency: string; cost: number | null; isin?: string; exchange?: string
  category?: string; maturity?: string; section?: string
  /** `isin` przeniesiony z innego raportu tego rachunku – ten raport go nie podawał (spis walorów go nie liczy). */
  isinCarried?: boolean
  /** `cost` przejęty z innego raportu tego rachunku – cofnięcie raportu, który go podał, go usuwa. */
  costCarried?: boolean
  /** ISIN z pliku, z którego przejęto `cost`; brak = ten plik go nie podawał. */
  costIsin?: string
  /** Po cofnięciu importu nie da się potwierdzić, z którego papieru jest przejęty `cost` – do sprawdzenia. */
  costUncertain?: boolean
  /** Ręczny wpis bez ceny – wartość nieznana (nie 0). */
  noPrice?: boolean
}
export interface Snapshot { account: string; broker: string; number: string; asOf: string; positions: SnapshotPos[]; cash?: number
  /** Waluta salda `cash` (domyślnie PLN). */
  cashCurrency?: string
  /** Stan wpisany ręcznie przez użytkownika (plan B2). */
  manual?: boolean
  /** Poprzedni stan tego rachunku – do przywrócenia po zmianie. */
  previous?: Snapshot }
/** Dzienna wycena rachunku z raportu brokera (PLN) – do wykresu wartości i porównań. */
export interface Valuation { account: string; date: string; cash: number; instruments: number; foreign: number; total: number; source: string }

export interface XtbClosed { symbol: string; name: string; quantity: number; openTime: string; closeTime: string; purchaseValue: number; saleValue: number; commission: number; profit: number; positionId: string }
export interface XtbCash { kind: string; time: string; amount: number; symbol?: string; comment?: string }
export interface XtbLot { symbol: string; name: string; positionId: string; quantity: number; openTime: string; cost: number; value: number }

export interface Price { symbol: string; price: number; currency: string; asOf: string; source: string }
/**
 * Strata z lat ubiegłych (A02). Wiersz tabeli `losses`, klucz `year`.
 * - `origin: 'zeznanie'` – kwota wpisana przez użytkownika (np. z PIT-38 obejmującego innych brokerów); zastępuje stratę z historii za ten rok.
 * - `origin: 'aplikacja'` – ustawienia straty wyliczonej z historii: `amount` to kwota z chwili potwierdzenia, sama strata jest liczona na bieżąco.
 * - brak `origin` – starszy zapis { year, amount, usedBefore }: traktowany jak 'zeznanie' z `usedUnknown = usedBefore`.
 */
export interface Loss { year: number; amount: number
  /** Starszy zapis: ile już odliczono (lata nieznane). */
  usedBefore?: number
  origin?: 'aplikacja' | 'zeznanie'
  /** Kwota straty z historii zatwierdzona przyciskiem „Uwzględnij”; inna bieżąca kwota wymaga ponownego potwierdzenia. */
  confirmedAmount?: number
  /** Wybrane odliczenie jednorazowe: rok (Y+1…Y+5) i kwota, najwyżej 5 000 000 zł. */
  oneOff?: { year: number; amount: number }
  /** Kwoty faktycznie odliczone w złożonych zeznaniach (rok zeznania → zł) – mają pierwszeństwo przed wyliczeniem. */
  filed?: Record<number, number>
  /** Część odliczona w nieznanych latach (z migracji pola `usedBefore`). */
  usedUnknown?: number
  /**
   * Strata oznaczona przez użytkownika jako rozliczona w całości w złożonych zeznaniach: od tej pory nic z niej nie zostaje do odliczenia.
   * `year` – zeznanie, w którym odliczono resztę (wtedy to odliczenie widać w rozliczeniu tego roku); bez roku: rozliczona wcześniej, lata nieznane.
   * Rozliczenie częściowe zapisuje się kwotą: w `filed` (znany rok) albo w `usedUnknown` (rok nieznany).
   */
  settled?: { all: true; year?: number } }

/** Problem wykryty przez parser: wiersz pominięty albo zaimportowany warunkowo. */
export interface ImportProblem {
  /** Gdzie szukać w pliku, np. „Cash Operations, wiersz 214, ID 123456”. */
  where: string
  date?: string; symbol?: string; amount?: number; currency?: string
  /** Oryginalna treść wiersza. */
  raw: string
  reason: string
  /** 'error' = nie zaimportowano, 'warning' = zaimportowano, ale do sprawdzenia, 'mismatch' = niezgodność z raportem brokera. */
  level: 'error' | 'warning' | 'mismatch'
  /** #230: rodzaj pliku u brokera, który ma kilka eksportów o wspólnej nazwie (mBank: 'transakcje' | 'finanse'). Błąd wiersza zamyka się sam tylko po imporcie pliku tego samego rodzaju. */
  kind?: string
  /** #240: odcisk zawartości pliku (długość i skrót, bez treści) przy sprawie „cały plik” – dwa różne pliki o tej samej nazwie mają osobne sprawy. Starsze wpisy go nie mają. */
  print?: string
  /** Operacja dodana warunkowo (dla level = 'warning'). */
  extId?: string
  /** #269: identyfikator operacji u brokera, gdy sam wiersz nie odróżnia dwóch spraw. */
  opId?: string
  /** Import (dziennik), który sprawę zgłosił. */
  by?: string
  /** Importy, których wpisów dotyczy uwaga („taki sam wiersz był już w pliku…”). */
  about?: string[]
  /** Różnica z raportem: chwila raportu, z którym porównano. */
  report?: string
  /** Proponowana operacja korygująca – dodawana dopiero po ręcznej akceptacji użytkownika. */
  proposal?: Omit<Tx, 'id' | 'account'> & { label: string }
}
/** Rejestr problemów importu do ręcznej poprawki. */
export interface ImportIssue extends ImportProblem {
  id?: number
  key: string
  file: string
  broker: string
  account?: string
  at: string
  status: 'open' | 'fixed' | 'ignored'
  fixTxId?: number
  /** #240 C: klucz wcześniejszej sprawy, która może dotyczyć tego samego pliku (pliku nie dało się odczytać). Czeka na wybór użytkownika. */
  maybe?: string
  /** 05: zamknięte ręcznie z podanym powodem („poprawione poza aplikacją”), bez transakcji i bez potwierdzenia przez import. */
  manual?: boolean
  /** Historia zmian statusu (#10 B): kiedy, na jaki, dlaczego. */
  history?: { at: string; status: 'open' | 'fixed' | 'ignored'; why: string }[]
}
