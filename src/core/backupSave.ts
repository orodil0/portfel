/**
 * #135: zapis pliku kopii z jawnym wynikiem. Kopia liczy się jako wykonana tylko po potwierdzonym zapisie;
 * anulowanie, blokada pobrania i błąd zapisu niczego nie zmieniają, a wynik nieznany czeka na wskazanie pliku.
 * Czysta logika – okno zapisu i odnośnik pobierania przychodzą z zewnątrz.
 */
import { digestOf, type BackupMark } from './backupState'

/** saved: plik zapisany i zamknięty; cancelled: użytkownik zamknął okno; error: błąd zapisu; unknown: przeglądarka nie mówi, czy plik powstał. */
export type SaveOutcome = 'saved' | 'cancelled' | 'error' | 'unknown'
export interface SaveResult { outcome: SaveOutcome; name: string; message?: string }

interface Writable { write(data: string): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }
export interface SaveEnv {
  /** Okno „Zapisz jako” (File System Access API) – jedyna droga w przeglądarce, która potwierdza zapis. */
  pick?: (name: string) => Promise<{ createWritable(): Promise<Writable> }>
  /** Odnośnik z atrybutem download: przeglądarka nie informuje, czy pobranie doszło do skutku. */
  anchor: (name: string, text: string) => void
}

const nameOf = (e: unknown) => String((e as { name?: string })?.name ?? '')
const textOf = (e: unknown) => nameOf(e) === 'QuotaExceededError' ? 'brak miejsca na dysku' : String((e as { message?: string })?.message ?? e)

export async function saveFile(name: string, text: string, env: SaveEnv): Promise<SaveResult> {
  if (env.pick) {
    let handle: Awaited<ReturnType<NonNullable<SaveEnv['pick']>>> | null = null
    try { handle = await env.pick(name) } catch (e) {
      if (nameOf(e) === 'AbortError') return { outcome: 'cancelled', name }
      // okno niedostępne w tej chwili (np. brak gestu użytkownika, ramka): zostaje zwykłe pobieranie, bez potwierdzenia
      if (nameOf(e) !== 'SecurityError' && nameOf(e) !== 'NotAllowedError') return { outcome: 'error', name, message: textOf(e) }
    }
    if (handle) {
      let w: Writable | null = null
      try { w = await handle.createWritable(); await w.write(text); await w.close(); return { outcome: 'saved', name } }
      catch (e) { try { await w?.abort?.() } catch { /* plik tymczasowy usuwa przeglądarka */ } return { outcome: 'error', name, message: textOf(e) } }
    }
  }
  try { env.anchor(name, text) } catch (e) { return { outcome: 'error', name, message: textOf(e) } }
  return { outcome: 'unknown', name }
}

/** Kopia pobrana bez potwierdzenia: czeka, aż użytkownik wskaże zapisany plik (meta 'backupPending', tylko na tym urządzeniu). */
export interface PendingBackup { name: string; fileDigest: string; mark: BackupMark }
export const fileDigest = (text: string) => `${text.length}:${digestOf(text)}`
/** Czy wskazany plik to dokładnie ta kopia, która czeka na potwierdzenie. */
export const matchesPending = (p: PendingBackup | null, text: string) => !!p && p.fileDigest === fileDigest(text)

export const OUTCOME_PL: Record<SaveOutcome, (r: SaveResult) => string> = {
  saved: r => `Kopia zapisana w pliku ${r.name}. Plik zawiera Twoje dane finansowe – trzymaj go w bezpiecznym miejscu.`,
  cancelled: () => 'Zapis kopii anulowany. Data ostatniej kopii się nie zmieniła.',
  error: r => `Nie udało się zapisać kopii${r.message ? `: ${r.message}` : ''}. Data ostatniej kopii się nie zmieniła.`,
  unknown: r => `Pobieranie pliku ${r.name} zostało zlecone, ale ta przeglądarka nie potwierdza, czy plik powstał.`,
}
