/**
 * Wspólna księga partii FIFO (#63 wariant B): ta sama kolejność operacji i to samo zdejmowanie partii
 * dla podatku (TaxEngine) i dla wartości portfela w czasie (valueSeries). Partie są osobne dla pary rachunek + symbol.
 * Kurs waluty do kosztu wybiera wywołujący – księga dostaje gotowy koszt jednostkowy.
 */
import type { Tx } from './types'
import { warsawIso } from './warsaw'

export interface Lot { date: string; qty: number; unitPln: number; unitCcy: number; currency: string
  /** Identyfikator partii u brokera (XTB: „Position ID”) – pozwala sprzedaży wskazać konkretną partię zamiast najstarszej. */
  id?: string }

/**
 * Identyfikator pozycji XTB zapisany przy operacji. Każdy zakup w XTB otwiera pozycję z własnym identyfikatorem, a sprzedaż
 * podaje identyfikator pozycji, którą zamyka – także wtedy, gdy nie jest to najstarsza partia (wybór pozycji w aplikacji XTB).
 * Import zapisuje go w notatce operacji („pozycja 123”); operacje XTB są tylko do odczytu, więc notatka jest wiarygodna.
 */
export function lotIdOf(t: Pick<Tx, 'source' | 'note'>): string | undefined {
  return t.source === 'xtb' ? /(?:^|· )pozycja (\S+)/.exec(t.note ?? '')?.[1] : undefined
}
export const LOT_EPS = 1e-9
export const lotKey = (account: string, symbol: string | undefined) => `${account}§${symbol}`

const ord = (t: string) => (t === 'SPLIT' ? -1 : t === 'BUY' ? 0 : t === 'SELL' ? 1 : 2)
/** Kolejność rozliczania: data, przy tej samej chwili kupno przed sprzedażą, potem kolejność zapisu. Do sortowania list operacji używaj `sortTx` – dodaje regułę dla operacji bez godziny. */
export const txOrder = (a: Tx, b: Tx) => a.date.localeCompare(b.date) || ord(a.type) - ord(b.type) || (a.id ?? 0) - (b.id ?? 0)

const noonUtc = new Map<string, string>()
/**
 * Operacja bez godziny w źródle: sama data albo południe wpisane przez import (plik bez czasu = 12:00 czasu polskiego;
 * w modelu jako czas ścienny „T12:00:00”, w bazie jako chwila UTC). Rzeczywista transakcja zawarta co do sekundy w południe
 * jest nie do odróżnienia – wtedy też obowiązuje reguła poniżej.
 */
export function timeless(date: string): boolean {
  if (date.length <= 10) return true
  if (date.slice(11, 19) === '12:00:00') return true
  const day = date.slice(0, 10)
  let noon = noonUtc.get(day)
  if (noon === undefined) { try { noon = warsawIso(day) } catch { noon = '' } noonUtc.set(day, noon) }
  return noon !== '' && Date.parse(date) === Date.parse(noon)
}
const trade = (t: Tx) => t.type === 'BUY' || t.type === 'SELL' || t.type === 'SPLIT'
/** Kolejność w obrębie dnia dla jednego waloru na rachunku: operacja bez godziny nie wyprzedza zakupu z godziną (kupno bez godziny na początek dnia, sprzedaż bez godziny na koniec). */
const dayRank = (t: Tx) => (timeless(t.date) ? (t.type === 'SELL' ? 2 : 0) : 1)
/**
 * Sortuje operacje w kolejności rozliczania (`txOrder`), a potem poprawia jeden przypadek (P1-3): zakup i sprzedaż tego samego
 * waloru na rachunku w tym samym dniu, gdy któraś operacja nie ma godziny. Południe przyjęte za brak godziny stawiało taką
 * sprzedaż przed zakupem z popołudnia („sprzedaż bez kupna”, koszt 0). W takiej grupie zakupy bez godziny idą przed operacje
 * z godziną, a sprzedaże bez godziny po nich; operacje z godziną zachowują wzajemną kolejność. Grupa zajmuje te same miejsca
 * na liście co przed poprawką, więc kolejność pozostałych operacji się nie zmienia. Sortuje w miejscu i zwraca tę samą tablicę.
 * Wpis bilansu otwarcia nie podlega regule i nie jest przez nią przeskakiwany.
 */
export function sortTx<T extends Tx>(list: T[]): T[] {
  list.sort(txOrder)
  const groups = new Map<string, number[]>()
  // Wpis bilansu otwarcia ma datę nadaną przez program (chwila raportu albo tuż przed pierwszą operacją), nie „brak godziny”
  // z pliku: zostaje na swoim miejscu i dzieli dzień na części – reguła działa osobno przed nim i po nim, żadna operacja
  // go nie przeskakuje (jego liczba sztuk jest policzona dla tej właśnie kolejności, np. względem podziału akcji).
  const part = new Map<string, number>()
  list.forEach((t, i) => {
    if (!trade(t) || !t.symbol) return
    const day = `${t.account}§${t.symbol}§${t.date.slice(0, 10)}`
    if (t.source === 'opening') { part.set(day, (part.get(day) ?? 0) + 1); return }
    const k = `${day}§${part.get(day) ?? 0}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(i)
  })
  for (const at of groups.values()) {
    if (at.length < 2) continue
    const items = at.map(i => list[i])
    if (!items.some(t => timeless(t.date)) || !items.some(t => t.type === 'SELL') || !items.some(t => t.type !== 'SELL')) continue
    const fixed = items.map((t, n) => ({ t, n })).sort((a, b) => dayRank(a.t) - dayRank(b.t) || a.n - b.n)
    at.forEach((i, n) => { list[i] = fixed[n].t })
  }
  return list
}

export type LotBook = Map<string, Lot[]>
export function addLot(book: LotBook, key: string, lot: Lot) { (book.get(key) ?? book.set(key, []).get(key)!).push(lot) }

/**
 * Podział albo scalenie akcji: każda partia dostaje `ratio` razy więcej sztuk po `ratio` razy niższym koszcie jednostkowym.
 * Koszt partii i data nabycia się nie zmieniają – podział nie jest zdarzeniem podatkowym.
 */
export function splitLots(book: LotBook, key: string, ratio: number) {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return
  for (const l of book.get(key) ?? []) { l.qty *= ratio; l.unitPln /= ratio; l.unitCcy /= ratio }
}
/** Ilość po operacji – jedna reguła dla wszystkich prostych liczników sztuk (uzgodnienia, bilans, stan rachunku). */
export function qtyAfter(q: number, t: Pick<Tx, 'type' | 'quantity'>): number {
  return t.type === 'BUY' ? q + t.quantity : t.type === 'SELL' ? q - t.quantity : t.type === 'SPLIT' && t.quantity > 0 ? q * t.quantity : q
}

export interface Taken { date: string; qty: number; unitPln: number; unitCcy: number; currency: string }
/**
 * Zdejmuje `quantity` z partii. Gdy sprzedaż wskazuje partię (`id`) i taka partia jest w księdze, najpierw z niej;
 * reszta – i każda sprzedaż bez wskazania – z najstarszych (FIFO, art. 30b ust. 7 ustawy o PIT: gdy nie da się wskazać zbywanych papierów).
 * `missing` > 0 = sprzedaż bez kupna w rejestrze. `picked` = wskazana partia nie była najstarszą, czyli wynik różni się od FIFO.
 */
export function takeLots(book: LotBook, key: string, quantity: number, id?: string): { used: Taken[]; missing: number; picked: boolean } {
  const q = book.get(key) ?? []
  let need = quantity
  const used: Taken[] = []
  let picked = false
  const at = id ? q.findIndex(l => l.id === id) : -1
  if (at >= 0 && need > LOT_EPS) {
    const lot = q[at], take = Math.min(need, lot.qty)
    picked = at > 0
    used.push({ date: lot.date, qty: take, unitPln: lot.unitPln, unitCcy: lot.unitCcy, currency: lot.currency })
    lot.qty -= take; need -= take
    if (lot.qty <= LOT_EPS) q.splice(at, 1)
  }
  while (need > LOT_EPS && q.length) {
    const lot = q[0], take = Math.min(need, lot.qty)
    used.push({ date: lot.date, qty: take, unitPln: lot.unitPln, unitCcy: lot.unitCcy, currency: lot.currency })
    lot.qty -= take; need -= take
    if (lot.qty <= LOT_EPS) q.shift()
  }
  return { used, missing: need > LOT_EPS ? need : 0, picked }
}
