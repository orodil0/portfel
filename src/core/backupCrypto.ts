/**
 * A11: szyfrowanie pliku kopii zapasowej hasłem (opcjonalne).
 *
 * Plik zaszyfrowany to nadal tekst JSON – „koperta” opisująca sama siebie, żeby ten sam format nadał się później do synchronizacji:
 *   { app: 'portfel', encrypted: 1, exportedAt, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt }, cipher: { name: 'AES-GCM', iv }, data }
 * `data` to zaszyfrowany tekst zwykłej kopii (ten sam JSON co kopia bez hasła), base64. Klucz AES-256 powstaje z hasła przez PBKDF2
 * z losową solą; nagłówek koperty jest uwierzytelniany razem z treścią (AAD), więc podmiana parametrów albo treści daje błąd odczytu.
 * Hasło nie jest nigdzie zapisywane – zapomnianego hasła nie da się odzyskać.
 * Tylko Web Crypto (przeglądarka i Node), bez bibliotek i bez sieci.
 */
export const ENC_VERSION = 1
/** Liczba iteracji PBKDF2-SHA-256 dla nowych plików (zalecenie OWASP 2023: co najmniej 600 000). */
export const KDF_ITERATIONS = 600_000
/** Górna granica przy odczycie: plik z absurdalną liczbą iteracji nie może zawiesić aplikacji. */
const KDF_MAX = 10_000_000
export const MIN_PASSWORD = 8

export interface EncryptedBackup {
  app: 'portfel'; encrypted: number; exportedAt?: string
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string }
  cipher: { name: 'AES-GCM'; iv: string }
  data: string
}

/** Błędne hasło albo uszkodzony/zmieniony plik – AES-GCM nie rozróżnia tych przypadków. */
export class BackupPasswordError extends Error {
  constructor() { super('Nie udało się odszyfrować kopii: błędne hasło albo plik jest uszkodzony.'); this.name = 'BackupPasswordError' }
}

const b64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s) }
const unb64 = (s: string): Uint8Array<ArrayBuffer> => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u }
const enc = new TextEncoder()

/** Czy odczytany JSON to zaszyfrowana kopia (koperta), a nie zwykła kopia. */
export function isEncryptedBackup(d: unknown): d is EncryptedBackup {
  const f = d as Record<string, any> | null
  return !!f && typeof f === 'object' && f.app === 'portfel' && f.encrypted !== undefined
}

/** Kontrola koperty przed pytaniem o hasło. Zwraca opis błędu albo null. */
export function envelopeProblem(d: EncryptedBackup): string | null {
  const f = d as Record<string, any>
  if (f.encrypted !== ENC_VERSION) return `Zaszyfrowana kopia w nieznanej wersji (${String(f.encrypted)}). Zaktualizuj aplikację.`
  if (f.kdf?.name !== 'PBKDF2' || f.kdf?.hash !== 'SHA-256' || f.cipher?.name !== 'AES-GCM') return 'Zaszyfrowana kopia używa nieobsługiwanego szyfrowania.'
  if (!Number.isInteger(f.kdf.iterations) || f.kdf.iterations < 1 || f.kdf.iterations > KDF_MAX) return 'Zaszyfrowana kopia ma błędne parametry klucza.'
  if (typeof f.kdf.salt !== 'string' || typeof f.cipher.iv !== 'string' || typeof f.data !== 'string' || !f.data) return 'Zaszyfrowana kopia jest niepełna.'
  return null
}

/** Nagłówek uwierzytelniany razem z treścią – stała kolejność pól. */
const aad = (h: Omit<EncryptedBackup, 'data'>) => enc.encode(JSON.stringify([h.app, h.encrypted, h.exportedAt ?? null, h.kdf.name, h.kdf.hash, h.kdf.iterations, h.kdf.salt, h.cipher.name, h.cipher.iv]))

type Bytes = Uint8Array<ArrayBuffer>
async function keyOf(password: string, salt: Bytes, iterations: number) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

/** Szyfruje tekst kopii hasłem. Zwraca tekst pliku (JSON koperty). */
export async function encryptBackup(text: string, password: string, exportedAt?: string, iterations = KDF_ITERATIONS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12))
  const head: Omit<EncryptedBackup, 'data'> = { app: 'portfel', encrypted: ENC_VERSION, ...(exportedAt ? { exportedAt } : {}),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: b64(salt) }, cipher: { name: 'AES-GCM', iv: b64(iv) } }
  const key = await keyOf(password, salt, iterations)
  const out = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(head) }, key, enc.encode(text))
  return JSON.stringify({ ...head, data: b64(new Uint8Array(out)) })
}

/** Odszyfrowuje kopertę. Rzuca BackupPasswordError przy błędnym haśle albo zmienionym pliku, Error przy błędnej kopercie. */
export async function decryptBackup(d: EncryptedBackup, password: string): Promise<string> {
  const bad = envelopeProblem(d)
  if (bad) throw new Error(bad)
  let salt: Bytes, iv: Bytes, data: Bytes
  try { salt = unb64(d.kdf.salt); iv = unb64(d.cipher.iv); data = unb64(d.data) } catch { throw new Error('Zaszyfrowana kopia jest uszkodzona (błędne kodowanie).') }
  const key = await keyOf(password, salt, d.kdf.iterations)
  try { return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(d) }, key, data)) }
  catch { throw new BackupPasswordError() }
}
