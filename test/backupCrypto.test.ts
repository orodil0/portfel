/** A11: szyfrowanie pliku kopii hasłem – koperta, błędne hasło, zmieniony plik. Dane fikcyjne. */
import { describe, it, expect } from 'vitest'
import { BackupPasswordError, KDF_ITERATIONS, decryptBackup, encryptBackup, envelopeProblem, isEncryptedBackup } from '../src/core/backupCrypto'

const plain = JSON.stringify({ app: 'portfel', version: 2, exportedAt: '2026-12-24T10:00:00.000Z', tx: [{ id: 1, amount: 300, note: 'zażółć gęślą jaźń' }], ext: { plan: { a: 1 } } })
const N = 1000 // mniej iteracji w testach; domyślna liczba sprawdzona osobno

describe('A11: zaszyfrowana kopia', () => {
  it('po odszyfrowaniu właściwym hasłem daje dokładnie ten sam tekst; koperta nie zawiera danych jawnie i opisuje parametry', async () => {
    const file = await encryptBackup(plain, 'hasło-Testowe 1', '2026-12-24T10:00:00.000Z', N)
    const env = JSON.parse(file)
    expect(isEncryptedBackup(env)).toBe(true)
    expect(envelopeProblem(env)).toBeNull()
    expect(env).toMatchObject({ app: 'portfel', encrypted: 1, exportedAt: '2026-12-24T10:00:00.000Z', kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: N }, cipher: { name: 'AES-GCM' } })
    expect(file).not.toContain('zażółć'); expect(file).not.toContain('"tx"'); expect(file).not.toContain('hasło')
    expect(await decryptBackup(env, 'hasło-Testowe 1')).toBe(plain)
  })

  it('domyślnie 600 000 iteracji; dwa zapisy tym samym hasłem różnią się (losowa sól i wektor)', async () => {
    const a = JSON.parse(await encryptBackup('x', 'hasło-Testowe 1')), b = JSON.parse(await encryptBackup('x', 'hasło-Testowe 1'))
    expect(a.kdf.iterations).toBe(KDF_ITERATIONS); expect(KDF_ITERATIONS).toBeGreaterThanOrEqual(600_000)
    expect(a.kdf.salt).not.toBe(b.kdf.salt); expect(a.cipher.iv).not.toBe(b.cipher.iv); expect(a.data).not.toBe(b.data)
  })

  it('błędne hasło, zmieniona treść i zmieniony nagłówek dają błąd odczytu, nigdy częściowe dane', async () => {
    const env = JSON.parse(await encryptBackup(plain, 'hasło-Testowe 1', '2026-12-24T10:00:00.000Z', N))
    await expect(decryptBackup(env, 'hasło-Testowe 2')).rejects.toBeInstanceOf(BackupPasswordError)
    const flipped = env.data.slice(0, 20) + (env.data[20] === 'A' ? 'B' : 'A') + env.data.slice(21)
    await expect(decryptBackup({ ...env, data: flipped }, 'hasło-Testowe 1')).rejects.toBeInstanceOf(BackupPasswordError)
    await expect(decryptBackup({ ...env, exportedAt: '2020-01-01T00:00:00.000Z' }, 'hasło-Testowe 1')).rejects.toBeInstanceOf(BackupPasswordError)
  })

  it('zwykła kopia nie jest kopertą; nieznana wersja, obcy szyfr i absurdalne parametry są odrzucane przed pytaniem o hasło', async () => {
    expect(isEncryptedBackup(JSON.parse(plain))).toBe(false)
    expect(isEncryptedBackup(null)).toBe(false); expect(isEncryptedBackup([])).toBe(false)
    const env = JSON.parse(await encryptBackup('x', 'hasło-Testowe 1', undefined, N))
    expect(envelopeProblem({ ...env, encrypted: 2 })).toMatch(/nieznanej wersji/)
    expect(envelopeProblem({ ...env, cipher: { ...env.cipher, name: 'AES-CBC' } })).toMatch(/nieobsługiwanego/)
    expect(envelopeProblem({ ...env, kdf: { ...env.kdf, iterations: 1e12 } })).toMatch(/parametry klucza/)
    expect(envelopeProblem({ ...env, data: '' })).toMatch(/niepełna/)
    await expect(decryptBackup({ ...env, encrypted: 2 }, 'hasło-Testowe 1')).rejects.toThrow(/nieznanej wersji/)
  })
})
