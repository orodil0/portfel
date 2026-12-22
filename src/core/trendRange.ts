/**
 * Najwcześniejszy dzień, od którego da się policzyć wartość portfela w czasie (okres „Max” i przycinanie wybranego początku).
 * Zasięg notowań ogranicza tylko historię, w której są papiery do wyceny: sama gotówka i wyceny z raportów nie potrzebują notowań (#93).
 */
import { qtyAfter, txOrder } from './lots'
import type { Tx } from './types'

/**
 * Pierwszy dzień, na którego KONIEC w widoku jest jakikolwiek papier (niezerowa liczba sztuk) – dopiero od niego wartość w czasie
 * wymaga cen. Papier kupiony i sprzedany tego samego dnia nie zostawia sztuk na koniec dnia, więc żadnej ceny nie potrzebuje (#93).
 * Zwraca też symbole trzymane na koniec któregokolwiek dnia.
 */
export function pricedFrom(tx: Tx[], keep: (account: string) => boolean): { from?: string; symbols: Set<string> } {
  const qty = new Map<string, number>(), symbols = new Set<string>()
  let from: string | undefined
  const rows = tx.filter(t => keep(t.account) && !!t.symbol && (t.type === 'BUY' || t.type === 'SELL' || t.type === 'SPLIT')).sort(txOrder)
  for (let i = 0; i < rows.length; i++) {
    const t = rows[i], k = `${t.account}§${t.symbol}`, day = t.date.slice(0, 10)
    qty.set(k, t.type === 'BUY' ? (qty.get(k) ?? 0) + t.quantity : t.type === 'SELL' ? (qty.get(k) ?? 0) - t.quantity : qtyAfter(qty.get(k) ?? 0, t))
    if (i + 1 < rows.length && rows[i + 1].date.slice(0, 10) === day) continue // stan liczy się na koniec dnia
    for (const [key, q] of qty) if (Math.abs(q) > 1e-9) { symbols.add(key.slice(key.indexOf('§') + 1)); from ??= day }
  }
  return { from, symbols }
}

export interface TrendRangeInput {
  today: string
  /** Najstarsza operacja w widoku (RRRR-MM-DD); brak = widok bez operacji. */
  firstTx?: string
  /** Pierwszy dzień, na którego koniec w widoku są papiery do wyceny (`pricedFrom`); brak = sama gotówka albo pozycje zamknięte w ciągu dnia. */
  pricedFrom?: string
  /** Najstarszy dzień dostępnych notowań papierów z widoku. */
  coverage?: string
  /** Najstarsza wycena albo stan rachunku znanego tylko z raportów. */
  firstRep?: string
  /** Zakup najstarszej obligacji policzonej z nazwy serii (rachunki tylko z raportów). */
  firstBond?: string
}
/**
 * `cov` – dzień, od którego notowania pozwalają wycenić trzymane papiery (ogranicza początek tylko wtedy, gdy papiery były trzymane wcześniej).
 * `unquotedFrom` – papiery trzymane od tego dnia nie mają żadnych notowań historycznych: wcześniejsza historia (gotówka, raporty) jest pełna,
 * a od tego dnia wartość papierów to szacunek, nigdy zero.
 */
export function trendRange({ today, firstTx, pricedFrom, coverage, firstRep, firstBond }: TrendRangeInput): { earliest: string; cov: string; unquotedFrom?: string } {
  const hasTx = firstTx !== undefined
  // notowania ograniczają historię dopiero od dnia, w którym w portfelu są papiery; wcześniejsza gotówka i raporty ich nie potrzebują
  const limit = pricedFrom !== undefined && coverage !== undefined && coverage > pricedFrom ? coverage : undefined
  const before = [firstTx, firstRep].filter((d): d is string => d !== undefined).sort()[0]
  // papiery bez żadnych notowań: znamy historię sprzed pierwszego dnia z papierami; gdy takiej nie ma – jak dotąd, dopiero od dziś
  const blind = pricedFrom !== undefined && coverage === undefined
  if (blind && !(before !== undefined && before < pricedFrom)) return { earliest: !hasTx && firstBond && firstBond < today ? firstBond : today, cov: today }
  const txEarliest = !hasTx ? today : limit ?? firstTx
  // wycen z raportów nie cofamy przed zasięg notowań, gdy są tam już operacje na papierach (te byłyby liczone po koszcie)
  const repEarliest = firstRep === undefined ? today : limit && firstRep < limit ? limit : firstRep
  const known = repEarliest < txEarliest ? repEarliest : txEarliest
  // sam rachunek z raportów: okres może sięgać zakupu najstarszej obligacji (jej wartość w czasie znamy z modelu)
  return { earliest: !hasTx && firstBond && firstBond < known ? firstBond : known, cov: limit ?? firstTx ?? today, ...(blind ? { unquotedFrom: pricedFrom } : {}) }
}
