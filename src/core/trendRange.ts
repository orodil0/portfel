/**
 * Najwcześniejszy dzień, od którego da się policzyć wartość portfela w czasie (okres „Max” i przycinanie wybranego początku).
 * Zasięg notowań ogranicza tylko historię, w której są papiery do wyceny: sama gotówka i wyceny z raportów nie potrzebują notowań (#93).
 */
export interface TrendRangeInput {
  today: string
  /** Najstarsza operacja w widoku (RRRR-MM-DD); brak = widok bez operacji. */
  firstTx?: string
  /** W operacjach widoku są kupna albo sprzedaże papierów – ich wartość w czasie wymaga notowań. */
  priced: boolean
  /** Najstarszy dzień dostępnych notowań papierów z widoku. */
  coverage?: string
  /** Najstarsza wycena albo stan rachunku znanego tylko z raportów. */
  firstRep?: string
  /** Zakup najstarszej obligacji policzonej z nazwy serii (rachunki tylko z raportów). */
  firstBond?: string
}
export function trendRange({ today, firstTx, priced, coverage, firstRep, firstBond }: TrendRangeInput): { earliest: string; cov: string } {
  const hasTx = firstTx !== undefined
  // bez papierów w operacjach notowania niczego nie ograniczają; z papierami i bez notowań historię znamy dopiero od dziś
  const cov = hasTx && !priced ? firstTx : coverage ?? today
  const txEarliest = !hasTx ? today : firstTx > cov ? firstTx : cov
  // wycen z raportów nie cofamy przed zasięg notowań, gdy są tam już operacje na papierach (te byłyby liczone po koszcie)
  const repEarliest = firstRep === undefined ? today : hasTx && firstTx < cov && firstRep < cov ? cov : firstRep
  const known = repEarliest < txEarliest ? repEarliest : txEarliest
  // sam rachunek z raportów: okres może sięgać zakupu najstarszej obligacji (jej wartość w czasie znamy z modelu)
  return { earliest: !hasTx && firstBond && firstBond < known ? firstBond : known, cov }
}
