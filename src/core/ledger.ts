/**
 * Jedno miejsce, w którym zapis z bazy staje się danymi do obliczeń: ręczne korekty wpisów (txEdits), rozdział walorów
 * zapisanych pod jednym symbolem (#68) i dzień księgowania (#52). Model, podatek, bilans otwarcia, cofanie dopisania i cofanie
 * importu czytają operacje i raporty wyłącznie tędy – miejsce, które by to pominęło, pokazałoby stary, połączony wynik.
 * Czysta logika, bez bazy.
 */
import { bookTx, reportCut } from './bookDay'
import { openingChanges, type OpeningChanges } from './opening'
import { safeEdit } from './validate'
import { paperSnapshots, paperTx, storedOpening, type SymbolSplits } from './symbolSplit'
import type { Snapshot, Tx } from './types'

/** Korekta wpisu z importu, który przy ponownym imporcie jest odtwarzany (XTB) – trzymana po extId poza tabelą transakcji. */
export type TxEdit = Partial<Pick<Tx, 'date' | 'quantity' | 'price' | 'fee' | 'amount' | 'note'>>
export const applyTxEdits = (tx: Tx[], edits: Record<string, TxEdit>) =>
  tx.map(t => t.extId && edits[t.extId] ? { ...t, ...safeEdit(edits[t.extId]), edited: true } : t)

/** Ustawienia potrzebne do odczytu. Oba pola są wymagane, żeby żadne wywołanie nie pominęło jednego z nich przez przeoczenie. */
export interface Reading { txEdits: unknown; symbolSplits: unknown }
const edits = (r: Reading) => (r.txEdits ?? {}) as Record<string, TxEdit>
export const splitsOf = (r: Pick<Reading, 'symbolSplits'>) => (r.symbolSplits ?? {}) as SymbolSplits

/** Operacje do obliczeń: po korektach, z rozdzielonymi walorami, z dniem księgowania. */
export const ledger = (tx: Tx[], r: Reading): Tx[] => bookTx(paperTx(applyTxEdits(tx, edits(r)), splitsOf(r)))
/** Raporty do obliczeń: pozycje rozdzielonych walorów pod ich identyfikatorem. */
export const reports = (snapshots: Snapshot[], r: Pick<Reading, 'symbolSplits'>): Snapshot[] => paperSnapshots(snapshots, splitsOf(r))
/**
 * Zmiany bilansu otwarcia w postaci DO ZAPISU. `snap` – raport z bazy, `booked` – operacje z `ledger`. Wpisy wydzielonego waloru
 * są zapisywane pod symbolem z pliku (patrz `storedOpening`).
 */
export const openingFor = (snap: Snapshot, booked: Tx[], create: boolean, r: Pick<Reading, 'symbolSplits'>): OpeningChanges =>
  storedOpening(openingChanges(reports([snap], r)[0]!, booked, create, reportCut(snap)), splitsOf(r))
