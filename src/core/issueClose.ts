/**
 * 05: zamykanie wpisów rejestru problemów importu. Każde zamknięcie ma zapisany powód w historii wpisu:
 * (a) transakcją z propozycji (fixTxId – w widoku Historia), (b) automatycznie, gdy ponowny import tego samego pliku
 * już nie zgłasza problemu, (c) ręcznie, z wymaganym powodem i znacznikiem „ręcznie”.
 * Niezgodności z raportem brokera (`mismatch`) przelicza import – nie zamyka się ich ręcznie.
 */
import type { ImportIssue } from './types'

export const MANUAL_REASON_MIN = 3
export const REIMPORT_FIXED = 'poprawione: ponowny import nie zgłasza problemu'
export const MANUAL_FIXED = 'poprawione poza aplikacją'

type Patch = { status: ImportIssue['status']; history: NonNullable<ImportIssue['history']>; manual?: boolean }

/** Ręczne „Poprawione” jest dostępne tylko dla wierszy z pliku; niezgodność z raportem zamyka wyłącznie uzgodnienie przy imporcie. */
export const canCloseManually = (i: Pick<ImportIssue, 'level' | 'status'>) => i.level !== 'mismatch' && i.status === 'open'

/** Powód ręcznego zamknięcia po przycięciu spacji; null, gdy za krótki. */
export const manualReason = (text: string) => { const t = text.trim().replace(/\s+/g, ' '); return t.length >= MANUAL_REASON_MIN ? t : null }

/** Zmiana wpisu przy ręcznym zamknięciu albo null, gdy nie wolno (niezgodność z raportem, wpis nieotwarty, brak powodu). */
export function manualClose(i: ImportIssue, reason: string, at = new Date().toISOString()): Patch | null {
  const why = manualReason(reason)
  if (!canCloseManually(i) || !why) return null
  return { status: 'fixed', manual: true, history: [...(i.history ?? []), { at, status: 'fixed', why: `${MANUAL_FIXED}: ${why}` }] }
}

/**
 * Wpisy, które ponowny import tego samego pliku zamyka: otwarte błędy wierszy (wiersz nie został zaimportowany) z pliku o tej nazwie
 * i z tego samego rachunku, których ten import już nie zgłosił. Ostrzeżenia zostają: dotyczą wierszy już zapisanych, a import
 * zgłasza je tylko przy pierwszym zapisie, więc ich brak przy powtórce niczego nie dowodzi. Niezgodności z raportem zamyka uzgodnienie.
 */
export function resolvedByReimport(all: ImportIssue[], file: string, seen: ReadonlySet<string>, account: string): ImportIssue[] {
  return all.filter(i => i.file === file && i.status === 'open' && i.level === 'error' && i.account === account && !seen.has(i.key))
}

/** Wpisy „cały plik” (plik nie dał się wczytać), które zamyka udany import pliku o tej samej nazwie. */
export const resolvedWholeFile = (all: ImportIssue[], file: string) => all.filter(i => i.file === file && i.status === 'open' && i.level === 'error' && i.account === undefined)

/** Zmiana wpisu zamykanego przez ponowny import. */
export const reimportClose = (i: ImportIssue, at: string): Patch => ({ status: 'fixed', history: [...(i.history ?? []), { at, status: 'fixed', why: REIMPORT_FIXED }] })
