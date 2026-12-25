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

/** #240: błędny plik wskazany nazwą i odciskiem zawartości. #243: `opened` = chwila otwarcia sprawy, której dotyczy wskazana poprawka. */
export interface FailedFile { file: string; print: string; opened?: string }

/** #243: oznaczenie otwarcia sprawy bez zapisanej historii (starszy wpis); sortuje się przed każdą datą. */
export const NO_HISTORY = '0'
/** #243: od kiedy sprawa jest otwarta – czas ostatniego otwarcia z historii; ponowne wykrycie otwartej sprawy go nie zmienia. */
export const openedAt = (i: Pick<ImportIssue, 'history'>) => i.history?.filter(h => h.status === 'open').at(-1)?.at ?? NO_HISTORY

/** Odcisk zawartości pliku: długość i skrót FNV-1a bajtów. W rejestrze i w kopii jest tylko ten skrót, bez treści pliku. */
export function contentPrint(bytes: Uint8Array): string {
  let h = 2166136261
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619)
  return `${bytes.length}-${(h >>> 0).toString(36)}`
}
/** Wartość zastępcza, gdy pliku nie da się odczytać: zapis sprawy nie może się przez to nie udać. */
export const fallbackPrint = (size: number, lastModified: number) => `x${size}-${lastModified}`
/** #240 C: odcisk zastępczy nie mówi nic o treści, więc nigdy sam nie łączy ani nie zamyka kilku spraw. */
export const isFallbackPrint = (print?: string) => !!print?.startsWith('x')

/**
 * Wpisy „cały plik” (plik nie dał się wczytać) dla tej nazwy i tej zawartości. Zamykane tylko wtedy, gdy użytkownik sam wskazał
 * poprawioną wersję („Wybierz poprawiony plik”); zwykły import pliku o tej samej nazwie ich nie zamyka (#230), a naprawa jednego
 * błędnego pliku nie zamyka sprawy innego pliku o tej samej nazwie (#240). Starszy wpis bez odcisku zostaje do ręcznego zamknięcia.
 * #243: powiązanie z wcześniejszym, zakończonym wystąpieniem błędu nie zamyka sprawy otwartej później (ponownym importem albo w rejestrze).
 */
export const resolvedWholeFile = (all: ImportIssue[], failed: FailedFile) =>
  all.filter(i => i.file === failed.file && i.status === 'open' && i.level === 'error' && i.account === undefined && i.print === failed.print
    && (failed.opened === undefined || openedAt(i) === failed.opened))

/** #230: sprawa zamknięta samoczynnie przez import (nie przez użytkownika) – wraca do otwartych, gdy ten sam błąd pojawi się ponownie. */
export const closedByReimport = (i: Pick<ImportIssue, 'status' | 'manual' | 'history'>) => i.status === 'fixed' && !i.manual && !!i.history?.at(-1)?.why.startsWith(REIMPORT_FIXED)

/** Zmiana wpisu zamykanego przez ponowny import. */
export const reimportClose = (i: ImportIssue, at: string): Patch => ({ status: 'fixed', history: [...(i.history ?? []), { at, status: 'fixed', why: REIMPORT_FIXED }] })
