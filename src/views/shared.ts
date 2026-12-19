/** Drobne narzędzia wspólne dla plików widoków. */
import { runBackup } from '../ui/Backup'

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

/** Prośba z pierwszego widoku o otwarcie formularza nowego rachunku – odbierana raz przez kartę „Rachunki”. */
export const accountFormRequest = { open: false }
