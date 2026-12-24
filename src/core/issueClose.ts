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

/** Zakres dat (RRRR-MM-DD) operacji i problemów w pliku; null, gdy plik nie ma żadnej daty. */
export interface Cover { from: string; to: string }
export function coverOf(dates: (string | undefined)[]): Cover | null {
  let from = '', to = ''
  for (const d of dates) { const x = d?.slice(0, 10); if (!x) continue; if (!from || x < from) from = x; if (!to || x > to) to = x }
  return from ? { from, to } : null
}

/**
 * Wpisy, które ponowny import zamyka: otwarte błędy wierszy (wiersz nie został zaimportowany) z pliku o tej nazwie
 * i z tego samego rachunku, których ten import już nie zgłosił – ale tylko gdy nowy plik obejmuje datę tego wiersza (#230).
 * Eksporty z banków mają często stałą nazwę: plik z innego okresu niczego nie dowodzi, więc sprawa zostaje otwarta,
 * tak samo jak wiersz bez daty. Ostrzeżenia zostają: dotyczą wierszy już zapisanych, a import zgłasza je tylko przy pierwszym zapisie.
 * Niezgodności z raportem zamyka uzgodnienie.
 */
export function resolvedByReimport(all: ImportIssue[], file: string, seen: ReadonlySet<string>, account: string, cover: Cover | null, kind?: string): ImportIssue[] {
  if (!cover) return []
  return all.filter(i => {
    const day = i.date?.slice(0, 10)
    return i.file === file && i.status === 'open' && i.level === 'error' && i.account === account && !seen.has(i.key) && !!day && day >= cover.from && day <= cover.to
      // inny rodzaj historii tego samego brokera (mBank: transakcje a finanse) nie zawiera takich wierszy – jego brak błędu niczego nie dowodzi;
      // starszy wpis bez rodzaju zostaje otwarty do ręcznego zamknięcia
      && (kind === undefined || i.kind === kind)
  })
}

/**
 * Wpisy „cały plik” (plik nie dał się wczytać) o tej nazwie. Zamykane tylko wtedy, gdy użytkownik sam wskazał poprawioną wersję
 * („Wybierz poprawiony plik”); zwykły import pliku o tej samej nazwie ich nie zamyka, bo może to być inny plik (#230).
 */
export const resolvedWholeFile = (all: ImportIssue[], file: string) => all.filter(i => i.file === file && i.status === 'open' && i.level === 'error' && i.account === undefined)

/** #230: sprawa zamknięta samoczynnie przez import (nie przez użytkownika) – wraca do otwartych, gdy ten sam błąd pojawi się ponownie. */
export const closedByReimport = (i: Pick<ImportIssue, 'status' | 'manual' | 'history'>) => i.status === 'fixed' && !i.manual && !!i.history?.at(-1)?.why.startsWith(REIMPORT_FIXED)

/** Zmiana wpisu zamykanego przez ponowny import. */
export const reimportClose = (i: ImportIssue, at: string): Patch => ({ status: 'fixed', history: [...(i.history ?? []), { at, status: 'fixed', why: REIMPORT_FIXED }] })
