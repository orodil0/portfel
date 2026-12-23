/** Drobne narzędzia wspólne dla plików widoków. */
import { runBackup } from '../ui/Backup'
import { newAccountKey } from '../core/accounts'
import { db } from '../db'
import type { Account } from '../core/types'

export const YEAR = new Date().getFullYear()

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
