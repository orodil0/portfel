/** Drobne narzędzia wspólne dla plików widoków. */
import { useRef, useState, useSyncExternalStore } from 'react'
import { runBackup } from '../ui/Backup'
import { newAccountKey } from '../core/accounts'
import { db } from '../db'
import type { Account } from '../core/types'

const thisYear = () => new Date().getFullYear()
/** #326: karta może być otwarta przez zmianę roku – sprawdzamy przy powrocie do niej i co pół minuty. */
const watchClock = (changed: () => void) => {
  const timer = setInterval(changed, 30_000)
  const events = [[document, 'visibilitychange'], [window, 'focus'], [window, 'pageshow']] as const
  for (const [at, name] of events) at.addEventListener(name, changed)
  return () => { clearInterval(timer); for (const [at, name] of events) at.removeEventListener(name, changed) }
}
/** Bieżący rok kalendarzowy; widok przelicza się, gdy rok się zmieni. */
export const useYear = () => useSyncExternalStore(watchClock, thisYear)

/**
 * Rok w widoku: wybrany przez użytkownika albo bieżący. `busy` = jest otwarty formularz lub zaczęty wpis – wtedy widok
 * zostaje przy roku, dla którego go otwarto, także gdy w tym czasie zaczął się nowy.
 */
export function useViewYear(busy: boolean, byDefault: (now: number) => number = now => now) {
  const now = useYear()
  const [chosen, setYear] = useState<number | null>(null)
  const held = useRef(byDefault(now))
  if (!busy) held.current = byDefault(now)
  return { now, chosen, year: chosen ?? held.current, setYear }
}

export function download(name: string, text: string, type = 'text/plain') {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type }))
  a.download = name; a.click(); URL.revokeObjectURL(a.href)
}

/** Plik kopii zapasowej; datę i stan danych zapamiętujemy dopiero po potwierdzonym zapisie (A05, #135). */
export const downloadBackup = (prefix = 'portfel') => runBackup(prefix)

export const groupSum = <T,>(xs: T[], k: (x: T) => string, v: (x: T) => number): [string, number][] => {
  const m = new Map<string, number>(); for (const x of xs) m.set(k(x), (m.get(k(x)) ?? 0) + v(x)); return [...m]
}

/** Ręczne dodanie rachunku (karta „Rachunki” i kreator na start) – jedna walidacja. Zwraca klucz. */
export async function addManualAccount(f: { broker: string; label: string; number: string; currency: string; wrapper: Account['wrapper'] }) {
  const k = newAccountKey(f.broker, f.number, new Set((await db.accounts.toCollection().primaryKeys()) as string[]))
  await db.accounts.add({ ...k, label: f.label.trim() || `${k.broker} ${f.currency}`, wrapper: f.wrapper, wrapperSet: true, currency: f.currency, manual: true })
  return k.key
}
