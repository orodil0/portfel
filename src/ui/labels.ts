/**
 * Słownik miar (docs/slownik-miar.md): jedna nazwa na ekranie = jeden wzór. Widoki biorą nazwy kwot i stóp stąd,
 * żeby ta sama nazwa nie oznaczała w dwóch miejscach różnych liczb. Formaty liczb – src/fmt.ts.
 */
export const MEASURES = {
  /** perf.endValue: pozycje z ceną + gotówka, także rachunki z raportów. */
  value: 'Wartość',
  /** Jak `value`, gdy są pozycje bez ceny (perf.missingPrices > 0). */
  knownValue: 'Znana wartość',
  /** endValue − untracked; tylko gdy część rachunków nie ma historii wpłat. */
  trackedValue: 'Wartość objęta wynikiem',
  /** perf.netInvested: wpłacono − wypłacono od początku historii. */
  netInvested: 'Wpłaty netto',
  /** perf.result: wartość objęta wynikiem − wpłaty netto. Przy braku ceny „—”, nigdy 0. */
  gain: 'Zysk',
  /** perf.xirr – jedyna stopa „od początku”. */
  xirr: 'Stopa roczna (XIRR)',
  /** Zmiana wartości objętej wynikiem − wpłaty netto w okresie; zawsze w zł. */
  periodResult: 'Wynik w okresie',
  /** twr(trackedPts) – stopa ważona czasem; jedyna porównywana z indeksem. */
  periodRate: 'Stopa zwrotu w okresie (TWR)',
  /** valueLines.loose: ani wynik, ani wpłata. */
  loose: 'Zmiana stanu bez historii wpłat',
  /** Wartość pozycji bez ceny przyjęta po koszcie zakupu; zawsze z kwotą i liczbą pozycji. */
  costEstimate: 'Szacunek po koszcie',
  /** Wartość pozycji − koszt z prowizją. */
  unrealized: 'Zysk niezrealizowany',
  /** Przychód − koszt FIFO (PIT-38). */
  realized: 'Zysk zrealizowany',
  /** Inwestycje + oszczędności + nieruchomości − zobowiązania; poza wynikiem, TWR, XIRR i podatkiem. */
  netWorth: 'Majątek netto',
  /** Wolne środki na rachunkach + konta, gotówka i lokaty po terminie. */
  availableCash: 'Dostępne środki',
} as const
export type Measure = keyof typeof MEASURES

/** „Porównanie z [indeks]”: TWR portfela − zmiana indeksu, w p.p. */
export const versus = (index: string) => `Porównanie z ${index}`

const plural = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many)
/** „3 rachunki”, „1 rachunek”, „5 rachunków”. */
export const accountsCount = (n: number) => `${n} ${plural(n, 'rachunek', 'rachunki', 'rachunków')}`

/**
 * Nagłówek kwoty wartości: „Wartość · 3 rachunki”, przy jednym rachunku jego nazwa („Wartość · Moje IKE”),
 * a gdy są pozycje bez ceny – „Znana wartość · brak ceny 2 poz.”.
 */
export function valueLabel(accounts: number, name?: string, missingPrices = 0): string {
  if (missingPrices > 0) return `${MEASURES.knownValue} · brak ceny ${missingPrices} poz.`
  return `${MEASURES.value} · ${accounts === 1 && name ? name : accountsCount(accounts)}`
}
/** „Wartość objęta wynikiem · 2 z 3”. */
export const trackedLabel = (tracked: number, all: number) => `${MEASURES.trackedValue} · ${tracked} z ${all}`

const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`
/** Zakres dat okresu: „18.09–18.12.2026”, a przez granicę roku „18.12.2025–18.03.2026”. */
export const dateRange = (from: string, to: string) => (from.slice(0, 4) === to.slice(0, 4) ? `${day(from).slice(0, 5)}–${day(to)}` : `${day(from)}–${day(to)}`)
/** Okres zawsze z rzeczywistymi datami: „3M · 18.09–18.12.2026”. */
export const periodLabel = (id: string, from: string, to: string) => `${id} · ${dateRange(from, to)}`
