/**
 * Interfejs aplikacja–moduł, wersja główna 1 (HostApi). Jedyne miejsce styku aplikacji z modułem dodatkowym.
 *
 * Zasady:
 * - plik jest samowystarczalny (bez importów) – moduł kopiuje go albo pobiera z oznaczonej wersji aplikacji,
 * - wszystkie dane to zwykłe obiekty tylko do odczytu; kwoty z dopiskiem „Pln” są w złotych,
 * - liczby pochodzą z obliczeń aplikacji (ten sam silnik co zakładki Portfel, Podatek i IKE/IKZE) – moduł ich nie powtarza,
 * - dodanie pola lub metody = wersja podrzędna (1.x), usunięcie albo zmiana znaczenia = wersja główna,
 * - każda zmiana tego pliku wymaga nowego wpisu w `version.ts` (pilnuje tego test `test/ext/contract.test.ts`).
 */

/** Rodzaj rachunku. Tylko „Zwykły” wchodzi do PIT-38. */
export type WrapperKind = 'Zwykły' | 'IKE' | 'IKZE' | 'OKI'

/** Zakres widoku: '*' = wszystkie rachunki, 'b:<instytucja>' = rachunki jednej instytucji, inaczej klucz rachunku. */
export type HostScope = string

export interface HostAccount {
  /** Stały klucz rachunku (instytucja|numer). */
  key: string
  /** Nazwa pokazywana użytkownikowi. */
  label: string
  broker: string
  wrapper: WrapperKind
  /** Sprzedaż na tym rachunku wpływa na PIT-38. */
  taxed: boolean
  /** Waluta rachunku; null, gdy nie da się jej ustalić. */
  currency: string | null
  archived: boolean
  /** 'history' = liczony z operacji (są partie i koszt); 'report' = znany tylko z raportu albo stanu wpisanego ręcznie. */
  source: 'history' | 'report'
}

/** Partia zakupu w kolejce rozliczania rachunku (od najstarszej). */
export interface HostLot {
  /** Data nabycia (ISO). */
  date: string
  quantity: number
  /** Koszt partii w zł, z prowizją zakupu. */
  costPln: number
}

/** Klasyfikacja waloru w aplikacji (z poprawkami użytkownika). „ETF” w `assetClass` oznacza formę, nie klasę aktywów. */
export interface HostClassification {
  assetClass: string
  region: string
  /** Waluta ekspozycji. */
  exposure: string
  market: string | null
  sector: string | null
}

export interface HostPosition {
  account: string
  symbol: string
  name: string | null
  quantity: number
  /** Bieżąca wartość w zł; null = brak ceny (pozycja „bez wyceny”). */
  valuePln: number | null
  /** Koszt nabycia w zł; null = nieznany (pozycja z raportu bez kosztu). */
  costPln: number | null
  /**
   * Skąd koszt: 'history' – z partii zakupu; 'report' – z raportu; 'manual' – wpisany przez użytkownika;
   * 'nominal' – cena emisyjna obligacji; 'unknown' – brak (wtedy `costPln` = null).
   */
  costBasis: 'history' | 'report' | 'manual' | 'nominal' | 'unknown'
  /** Cena jednostkowa w `priceCurrency`. */
  price: number | null
  priceCurrency: string | null
  /** Data ceny (ISO). */
  priceAsOf: string | null
  classification: HostClassification
  /** Partie zakupu od najstarszej; pusta lista dla pozycji znanej tylko z raportu. */
  lots: readonly HostLot[]
}

/** Wolne środki na rachunku w jednej walucie. */
export interface HostCash {
  account: string
  currency: string
  amount: number
  pln: number
}

/** Rachunek pominięty w przeliczeniu na zł (brak kursu waluty) – nie ma go w pozycjach ani w gotówce. */
export interface HostExcluded {
  account: string
  label: string
  reason: string
}

/** Stan portfela w zakresie, policzony przy ostatnim przeliczeniu aplikacji. */
export interface PortfolioSnapshot {
  /** Chwila wyceny (ISO). */
  asOf: string
  scope: HostScope
  accounts: readonly HostAccount[]
  positions: readonly HostPosition[]
  cash: readonly HostCash[]
  excluded: readonly HostExcluded[]
}

/** Rozliczenie roku w PIT-38 według aplikacji (rachunki zwykłe). Straty z lat ubiegłych liczą się tylko potwierdzone. */
export interface HostTaxYear {
  year: number
  /** Dochód ze zbycia przed odliczeniem strat z lat ubiegłych; ujemny = strata roku. */
  income: number
  /** Odliczenie strat z lat ubiegłych w tym roku. */
  lossDeduction: number
  /** Podstawa opodatkowania (pełne złote). */
  base: number
  /** Podatek od zbycia. */
  taxSales: number
  /** Dopłata podatku od dywidend zagranicznych. */
  taxDividends: number
  taxTotal: number
  /** false = w danych roku są sprawy do decyzji użytkownika (sprzedaż bez kosztu, źródło dywidendy, opłata do zakwalifikowania) – kwoty są niepełne. */
  complete: boolean
}

export interface SaleRequest {
  account: string
  symbol: string
  /** Liczba sztuk, większa od zera. */
  quantity: number
  /** Cena jednostkowa; domyślnie bieżąca cena pozycji. */
  price?: number
  /** Waluta ceny; domyślnie waluta bieżącej ceny pozycji. */
  currency?: string
  /** Dzień sprzedaży (ISO); domyślnie teraz. */
  date?: string
}

/** Wynik próbnej sprzedaży – niczego nie zapisuje. */
export interface SaleSimulation {
  revenuePln: number
  costPln: number
  gainPln: number
  /** Zmiana podatku za rok sprzedaży (zł); 0 na rachunku nieopodatkowanym. */
  taxDelta: number
  taxed: boolean
  /** Partie, które zeszłyby przy tej sprzedaży, od najstarszej. */
  lots: readonly HostLot[]
  /** Liczba sztuk, na które zabrakło partii (sprzedaż ponad stan). */
  short: number
  /** Kurs użyty do przeliczenia przychodu. */
  rate: number
  rateSource: 'pln' | 'nbp' | 'nearest' | 'fallback'
}

/** Wpłaty na IKE, IKZE i OKI w roku wobec limitu. */
export interface HostWrapperLimit {
  wrapper: WrapperKind
  year: number
  /** Limit wpłat; null, gdy nie obowiązuje albo nie jest znany. */
  limit: number | null
  /** Wykorzystanie limitu (wpłaty z historii albo kwota wpisana przez użytkownika). */
  paid: number
  /** Wolny limit; null, gdy limitu nie ma. */
  left: number | null
}

export interface HostPricePoint {
  /** Dzień sesji (RRRR-MM-DD). */
  date: string
  close: number
}

export interface HostPriceSeries {
  symbol: string
  currency: string | null
  /** Notowania dzienne rosnąco po dacie. */
  points: readonly HostPricePoint[]
}

export interface HostFxRate {
  /** Ile złotych za jednostkę waluty. */
  rate: number
  /** 'nbp' = tabela NBP; 'nearest' = najbliższy znany kurs; 'fallback' = kurs zapasowy użytkownika. */
  source: 'pln' | 'nbp' | 'nearest' | 'fallback'
  /** Dzień tabeli, z której pochodzi kurs. */
  day: string | null
}

export interface HostTax {
  /** Rozliczenie roku; domyślnie rok bieżący. */
  year(year?: number): HostTaxYear
  /** Próbna sprzedaż. Rzuca błąd, gdy ilość lub cena są niepoprawne albo pozycja nie ma ceny, a ceny nie podano. */
  simulateSale(request: SaleRequest): SaleSimulation
  /** O ile zmieni się podatek roku po dodaniu dochodu ze zbycia (ujemny = strata). Do łączenia kilku ruchów w jednym wyliczeniu. */
  deltaForIncome(incomePln: number, year?: number): number
}

export interface HostWrappers {
  /** Limity roku; domyślnie rok bieżący. */
  limits(year?: number): Promise<readonly HostWrapperLimit[]>
}

export interface HostPrices {
  /** Notowania dzienne waloru od dnia `from` (RRRR-MM-DD); null, gdy walor nie ma notowań. */
  history(symbol: string, from?: string): Promise<HostPriceSeries | null>
}

export interface HostFx {
  /**
   * Kurs waluty na dzień (domyślnie dziś). 'valuation' = ostatni kurs do tego dnia włącznie; 'tax' = kurs z dnia poprzedzającego
   * (jak w PIT-38). null, gdy kursu nie ma.
   */
  rate(currency: string, date?: string, purpose?: 'valuation' | 'tax'): HostFxRate | null
}

/** Dane modułu: osobna baza, której aplikacja nie czyta. Wartości muszą dać się zapisać jako JSON. */
export interface HostStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
}

export interface HostUi {
  /** Wywoływane po każdym przeliczeniu danych aplikacji. Zwraca funkcję, która kończy nasłuch. */
  onChange(listener: () => void): () => void
  /** Otwiera widok modułu w zakładce „Więcej”. */
  openView(): void
}

export interface HostApi {
  /** Wersja interfejsu (semver), np. „1.0.0”. */
  readonly version: string
  snapshot(scope?: HostScope): PortfolioSnapshot
  readonly tax: HostTax
  readonly wrappers: HostWrappers
  readonly prices: HostPrices
  readonly fx: HostFx
  readonly storage: HostStorage
  readonly ui: HostUi
}

/* ───────── strona modułu ───────── */

export interface ExtManifest {
  /** Stały identyfikator modułu (małe litery, cyfry, myślnik) – także przestrzeń jego danych. */
  id: string
  /** Nazwa pokazywana użytkownikowi. */
  name: string
  /** Wersja modułu (semver). */
  version: string
  /** Wymagana wersja interfejsu, np. „^1.0” albo „^1.2 || ^2.0”. */
  requires: string
}

/** Miejsca w aplikacji, w których moduł może się pokazać. */
export type SlotName = 'dashboardTile' | 'moreView'

export interface SlotContext {
  /** Zakres wybrany na pulpicie; w widoku „Więcej” zawsze '*'. */
  scope: HostScope
}

/**
 * Rysuje zawartość slotu w podanym elemencie (kontener o wyglądzie karty aplikacji) i zwraca funkcję sprzątającą.
 * Po zmianie kontekstu aplikacja sprząta i montuje slot od nowa.
 */
export type SlotMount = (element: HTMLElement, context: SlotContext) => (() => void) | void

export interface ExtInstance {
  slots: { dashboardTile?: SlotMount; moreView?: SlotMount }
  /** Wywoływane przy wyłączeniu modułu. */
  dispose?(): void
}

/** Domyślny eksport pliku modułu. */
export interface ExtModule {
  manifest: ExtManifest
  activate(host: HostApi): ExtInstance | Promise<ExtInstance>
}
