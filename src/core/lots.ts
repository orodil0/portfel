/**
 * Wspólna księga partii FIFO (#63 wariant B): ta sama kolejność operacji i to samo zdejmowanie partii
 * dla podatku (TaxEngine) i dla wartości portfela w czasie (valueSeries). Partie są osobne dla pary rachunek + symbol.
 * Kurs waluty do kosztu wybiera wywołujący – księga dostaje gotowy koszt jednostkowy.
 */
import type { Tx } from './types'

export interface Lot { date: string; qty: number; unitPln: number; unitCcy: number; currency: string }
export const LOT_EPS = 1e-9
export const lotKey = (account: string, symbol: string | undefined) => `${account}§${symbol}`

const ord = (t: string) => (t === 'SPLIT' ? -1 : t === 'BUY' ? 0 : t === 'SELL' ? 1 : 2)
/** Kolejność rozliczania: data, przy tej samej chwili kupno przed sprzedażą, potem kolejność zapisu. */
export const txOrder = (a: Tx, b: Tx) => a.date.localeCompare(b.date) || ord(a.type) - ord(b.type) || (a.id ?? 0) - (b.id ?? 0)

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
/** Zdejmuje `quantity` z najstarszych partii. `missing` > 0 = sprzedaż bez kupna w rejestrze. */
export function takeLots(book: LotBook, key: string, quantity: number): { used: Taken[]; missing: number } {
  const q = book.get(key) ?? []
  let need = quantity
  const used: Taken[] = []
  while (need > LOT_EPS && q.length) {
    const lot = q[0], take = Math.min(need, lot.qty)
    used.push({ date: lot.date, qty: take, unitPln: lot.unitPln, unitCcy: lot.unitCcy, currency: lot.currency })
    lot.qty -= take; need -= take
    if (lot.qty <= LOT_EPS) q.shift()
  }
  return { used, missing: need > LOT_EPS ? need : 0 }
}
