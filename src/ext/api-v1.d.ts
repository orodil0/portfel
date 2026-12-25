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

/** Operacja na rachunku IKE albo IKZE istotna dla wpłat. Od wersji 1.2. */
export interface HostContribution {
  account: string
  /** Dzień operacji (RRRR-MM-DD). */
  date: string
  /** Kwota operacji, zawsze dodatnia. */
  pln: number
  /**
   * 'deposit' – wpłata; 'transfer' – przelew przychodzący liczony jako wpłata; 'moved' – przeniesienie środków z innej instytucji;
   * 'refund' – zwrot nadpłaty ponad limit; 'withdrawal' – pozostała wypłata z rachunku.
   */
  kind: 'deposit' | 'transfer' | 'moved' | 'refund' | 'withdrawal'
  /** Zmiana wykorzystania limitu: +kwota, −kwota ('refund') albo 0 ('moved', 'withdrawal'). */
  countedPln: number
  /** Przelew bez decyzji użytkownika – liczony ostrożnie jako wpłata. */
  undecided: boolean
}

/** Rachunek, z którego pochodzą wpłaty, i znane braki w jego historii. */
export interface HostContributionAccount {
  account: string
  label: string
  /**
   * Wykryte braki: 'report' – rachunek znany tylko z raportu stanu, bez historii operacji; 'opening' – historia zaczyna się od bilansu
   * otwarcia; 'moved' – środki przeniesione z innej instytucji (wcześniejsze wpłaty nieznane); 'undecided' – przelew bez decyzji;
   * 'unpriced' – rachunek wyłączony z obliczeń z powodu braku kursu waluty, więc jego operacji nie ma w `flows` ani w `limits`.
   * Pusta lista = nie wykryto braków, ale aplikacja nie ma pewności, że historia sięga założenia rachunku.
   */
  gaps: readonly ('report' | 'opening' | 'moved' | 'undecided' | 'unpriced')[]
}

/** Wpłaty na IKE albo IKZE ze wszystkich lat. Od wersji 1.2. */
export interface HostContributions {
  wrapper: 'IKE' | 'IKZE'
  accounts: readonly HostContributionAccount[]
  /** Operacje od najstarszej. Suma `countedPln` w roku (nie mniej niż 0) = wykorzystanie limitu z historii. */
  flows: readonly HostContribution[]
  /** Lata, w których użytkownik wpisał w aplikacji własną sumę wpłat – zastępuje ona operacje z tego roku (tak jak w `limits`). */
  manual: readonly HostManualContribution[]
}

export interface HostManualContribution {
  year: number
  paidPln: number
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

/** OKI w roku: limity zwolnienia, bieżąca wartość na rachunkach OKI i wolne miejsce w limitach. Od wersji 1.1. */
export interface HostOki {
  year: number
  /** OKI obowiązuje w tym roku (przepisy od 2027 r.). */
  active: boolean
  /** Łączny limit zwolnienia (średnia roczna wartość) i w jego ramach limit części bezpiecznej, zł. */
  exemptLimit: number
  safeLimit: number
  /** Bieżąca wartość na rachunkach OKI według kwalifikacji aplikacji (z poprawkami użytkownika), zł. Pozycje bez ceny pominięte. */
  investment: number
  safe: number
  nonQualifying: number
  /** Wolne miejsce w limicie części inwestycyjnej i bezpiecznej przy bieżącej wartości, zł. */
  freeInvestment: number
  freeSafe: number
  /** Stawka podatku od wartości ponad limit w tym roku (ułamek, np. 0,0085). */
  taxRate: number
  /** Podstawa i roczny podatek przy bieżącej wartości (szacunek aplikacji). */
  taxBase: number
  tax: number
}

/** Bieżąca cena waloru – także takiego, którego nie ma na żadnym rachunku. Od wersji 1.1. */
export interface HostQuote {
  symbol: string
  price: number
  currency: string
  /** Data ceny (ISO albo RRRR-MM-DD). */
  asOf: string
  /** 'app' = cena z aplikacji (raport, wpis ręczny, ostatnie odświeżenie); 'feed' = ostatnie zamknięcie z pliku notowań. */
  source: 'app' | 'feed'
  classification: HostClassification
  /** Kwalifikacja do OKI według aplikacji. */
  okiKind: 'inwestycyjne' | 'bezpieczne' | 'niekwalifikowane'
}

/** Oszczędności poza rachunkami inwestycyjnymi (konto, lokata, gotówka). Od wersji 1.1. */
export interface HostSaving {
  id: string
  name: string
  /** Rodzaj wpisu, np. „lokata”, „konto oszczędnościowe”. */
  type: string
  bank: string | null
  currency: string
  /** Bieżące saldo w walucie wpisu i dzień, z którego pochodzi. */
  amount: number
  asOf: string | null
  /** Saldo w zł; null bez kursu waluty (wpis jest wtedy poza sumami). */
  pln: number | null
  /** Lokata przed terminem – środki niedostępne od ręki. */
  locked: boolean
  /** Dzień końca lokaty. */
  until: string | null
  /** Oprocentowanie roczne w procentach (5 = 5%); null, gdy nie wpisano. */
  ratePct: number | null
  /** Szacunek odsetek za rok po podatku, zł; null bez oprocentowania albo kursu. */
  interestNetYearPln: number | null
}

/** Rata z harmonogramu zobowiązania, w walucie zobowiązania. */
export interface HostInstallment {
  date: string
  payment: number
  interest: number
  capital: number
}

/** Zobowiązanie (kredyt, pożyczka, limit). Od wersji 1.1. */
export interface HostLoan {
  id: string
  name: string
  type: string
  currency: string
  /** Bieżące saldo w walucie zobowiązania (wartość dodatnia). */
  balance: number
  pln: number | null
  /** Bieżące oprocentowanie roczne w procentach; null, gdy nie da się go ustalić. */
  ratePct: number | null
  /** Najbliższe raty według harmonogramu (do 12), od najbliższej; pusta lista dla zobowiązania bez harmonogramu. */
  upcoming: readonly HostInstallment[]
  /** Najbliższa rata w zł; null bez harmonogramu albo kursu. */
  nextPaymentPln: number | null
  /** Dzień ostatniej raty według harmonogramu. */
  end: string | null
  /** Odsetki zapłacone w bieżącym roku, w walucie zobowiązania. */
  interestYear: number
  /** Identyfikator nieruchomości zabezpieczającej (pole `id` w `HostProperty`). */
  collateral: string | null
}

/** Najem w roku kalendarzowym, dla udziału użytkownika, zł. */
export interface HostRentYear {
  income: number
  costs: number
  tax: number
  net: number
}

/** Nieruchomość. Kwoty dla udziału użytkownika, zł. Od wersji 1.1. */
export interface HostProperty {
  id: string
  name: string
  city: string
  /** Udział użytkownika w procentach (100 = cała). */
  sharePct: number
  /** Bieżąca wycena i skąd pochodzi: wpis użytkownika, szacunek z cen NBP albo cena zakupu (brak danych). */
  valuePln: number
  valuationMethod: 'ręczna' | 'indeks' | 'cena zakupu'
  /** Cena i koszty zakupu. */
  costPln: number
  /** Najem w bieżącym roku do dziś. */
  rentYear: HostRentYear
  /** Miesięczny przychód i koszty najmu według ostatniego rozliczonego miesiąca; 0 bez najmu. */
  rentMonthlyIncome: number
  rentMonthlyCosts: number
  /** Podatek od najmu: ryczałt najmu prywatnego albo stawka od dochodu wpisana przez użytkownika (`rentTaxRatePct`). */
  rentTax: 'ryczałt' | 'stawka'
  rentTaxRatePct: number | null
  /** Saldo kredytów zabezpieczonych na nieruchomości i jego stosunek do wyceny; null bez kredytu. */
  debtPln: number
  ltv: number | null
  /** Pierwszy dzień, od którego sprzedaż nie podlega podatkowi dochodowemu. */
  taxFreeSaleFrom: string
}

/** Majątek netto = inwestycje + oszczędności + nieruchomości − zobowiązania. Osobna miara, poza wynikiem inwestycji i podatkiem. */
export interface HostNetWorth {
  total: number
  /** Wartość wszystkich rachunków inwestycyjnych (pozycje z ceną i wolne środki). */
  investments: number
  savings: number
  properties: number
  /** Saldo zobowiązań (wartość dodatnia; w `total` odjęte). */
  loans: number
  /** Dostępne od ręki: wolne środki na rachunkach i oszczędności bez lokat przed terminem. */
  available: number
  /** Na lokatach przed terminem. */
  locked: number
}

/** Majątek poza rachunkami inwestycyjnymi na dziś. Od wersji 1.1. */
export interface HostWealth {
  /** Dzień zestawienia (RRRR-MM-DD, zegar urządzenia). */
  asOf: string
  savings: readonly HostSaving[]
  loans: readonly HostLoan[]
  properties: readonly HostProperty[]
  netWorth: HostNetWorth
  /** Identyfikatory wpisów bez kursu waluty – nie ma ich w sumach w zł. */
  unconverted: readonly string[]
  /** false = brak pliku cen mieszkań: nieruchomości bez wyceny ręcznej są w cenie zakupu. */
  propertyPrices: boolean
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
  /** OKI: limity zwolnienia i wolne miejsce; domyślnie rok bieżący, nie wcześniej niż pierwszy rok OKI. Od wersji 1.1. */
  oki(year?: number): Promise<HostOki>
  /** Wpłaty na IKE albo IKZE z datami, rachunkami i znanymi brakami historii. Od wersji 1.2. */
  contributions(wrapper: 'IKE' | 'IKZE'): Promise<HostContributions>
}

export interface HostPrices {
  /** Notowania dzienne waloru od dnia `from` (RRRR-MM-DD); null, gdy walor nie ma notowań. */
  history(symbol: string, from?: string): Promise<HostPriceSeries | null>
  /** Bieżąca cena dowolnego waloru (także spoza portfela); null, gdy aplikacja jej nie zna. Od wersji 1.1. */
  quote(symbol: string): Promise<HostQuote | null>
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

/** Majątek poza rachunkami inwestycyjnymi – tylko odczyt. Od wersji 1.1. */
export interface HostWealthApi {
  summary(): Promise<HostWealth>
}

export interface HostUi {
  /** Wywoływane po każdym przeliczeniu danych aplikacji oraz (od 1.1) po zmianie majątku poza rachunkami. Zwraca funkcję, która kończy nasłuch. */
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
  /** Od wersji 1.1 – moduł z `requires: ^1.0` powinien sprawdzić `host.version` albo obecność pola. */
  readonly wealth: HostWealthApi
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
