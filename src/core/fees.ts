/**
 * A13: rodzaj opłaty i jej miejsce w kosztach PIT-38.
 * Broszura MF do PIT-38 (część C) wymienia jako koszt prowizje oraz „opłaty związane z prowadzeniem lub założeniem rachunku”,
 * więc opłaty transakcyjne i rachunkowe wchodzą do kosztów domyślnie. Opłata nieznanego rodzaju (nieznany typ operacji brokera,
 * opłata z pliku bez opisu) czeka na decyzję użytkownika i do tego czasu nie obniża dochodu.
 * Rodzaj wynika z opisu zapisanego przy operacji podczas importu – działa więc także dla danych zaimportowanych wcześniej.
 */
import type { Tx } from './types'

export type FeeKind = 'transakcyjna' | 'rachunkowa' | 'nieznana'

const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l')
const UNKNOWN = /nieznany typ/
const TRADE = /\bsec\b|\bftt\b|podatek od transakcji|prowizj|commission|stamp duty|oplata transakcyjna|oplata gieldowa/
const ACCOUNT = /prowadzeni|przechow|przelew|rachun|abonament|custody|depozyt|utrzymani|wyplat|przewalutowan|inactivity|nieaktywn/

export function feeKindOf(t: Pick<Tx, 'note' | 'source'>): FeeKind {
  const note = plain(t.note ?? '')
  if (UNKNOWN.test(note)) return 'nieznana'
  if (TRADE.test(note)) return 'transakcyjna'
  if (ACCOUNT.test(note)) return 'rachunkowa'
  // opłata wpisana ręcznie to świadomy wpis użytkownika; opłata z pliku bez rozpoznanego opisu wymaga sprawdzenia
  return t.source === 'manual' ? 'rachunkowa' : 'nieznana'
}

/** Klucz decyzji „koszt podatkowy”: identyfikator z importu (przetrwa ponowny import pliku), a dla wpisu ręcznego numer wpisu. */
export const feeKey = (t: Pick<Tx, 'extId' | 'id'>): string => t.extId ?? (t.id !== undefined ? `id:${t.id}` : '')

/** Czy opłata wchodzi do kosztów: decyzja użytkownika, a bez niej – każda poza nieznaną. */
export const feeIsCost = (kind: FeeKind, chosen: boolean | undefined) => chosen ?? kind !== 'nieznana'
