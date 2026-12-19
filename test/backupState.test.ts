import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { backupStatus, changesPl, daysPl, digestOf, type BackupMark, type DataPrint } from '../src/core/backupState'
import { db, exportAll, getBackupStatus, getMeta, importAll, markBackup, persistStorage } from '../src/db'
import { knownMetaKey } from '../src/core/backup'

const print = (tx: number, digest = 'a', maxTxId = tx): DataPrint => ({ digest, maxTxId, counts: { tx, accounts: 1, snapshots: 0, losses: 0 } })
const mark = (at: string, tx: number, digest = 'a'): BackupMark => ({ at, ...print(tx, digest) })
const day = (d: string) => new Date(d + 'T12:00:00Z')

describe('A05: stan kopii zapasowej', () => {
  it('bez kopii: przypomina, gdy są dane; pusta baza nie przypomina', () => {
    expect(backupStatus(null, print(3), 0, day('2026-12-18'))).toMatchObject({ never: true, remind: true, days: null })
    expect(backupStatus(null, { digest: 'x', maxTxId: 0, counts: { tx: 0, accounts: 0, snapshots: 0, losses: 0 } }, 0, day('2026-12-18'))).toMatchObject({ hasData: false, remind: false })
  })
  it('bez zmian od kopii nie przypomina nawet po roku', () => {
    expect(backupStatus(mark('2025-12-01T10:00:00Z', 10), print(10), 10, day('2026-12-18'))).toMatchObject({ changed: false, changes: 0, remind: false, days: 382 })
  })
  it('liczy dodane i usunięte wpisy; sama poprawka wpisu to 1 zmiana', () => {
    // 10 w kopii, 2 usunięte, 5 dodanych → 13 wpisów, z czego 8 sprzed kopii
    expect(backupStatus(mark('2026-12-10T10:00:00Z', 10), print(13, 'b', 15), 8, day('2026-12-18'))).toMatchObject({ changed: true, changes: 7, days: 8, remind: false })
    expect(backupStatus(mark('2026-12-10T10:00:00Z', 10), print(10, 'b'), 10, day('2026-12-18')).changes).toBe(1)
  })
  it('przypomina po 30 dniach ze zmianami albo po 25 zmianach (np. import); odłożenie wycisza na 7 dni', () => {
    const old = mark('2026-11-01T10:00:00Z', 10)
    expect(backupStatus(old, print(11, 'b', 11), 10, day('2026-12-18')).remind).toBe(true)
    expect(backupStatus(mark('2026-12-17T10:00:00Z', 10), print(40, 'b', 40), 10, day('2026-12-18'))).toMatchObject({ changes: 30, remind: true })
    expect(backupStatus(old, print(11, 'b', 11), 10, day('2026-12-18'), '2026-12-20T00:00:00.000Z').remind).toBe(false)
    expect(backupStatus(old, print(11, 'b', 11), 10, day('2026-12-21'), '2026-12-20T00:00:00.000Z').remind).toBe(true)
  })
  it('odmiana i skrót', () => {
    expect([1, 2, 5, 12, 22, 25].map(changesPl)).toEqual(['1 zmiana', '2 zmiany', '5 zmian', '12 zmian', '22 zmiany', '25 zmian'])
    expect([0, 1, 6].map(daysPl)).toEqual(['dzisiaj', 'wczoraj', '6 dni temu'])
    expect(digestOf({ a: 1 })).toBe(digestOf({ a: 1 })); expect(digestOf({ a: 1 })).not.toBe(digestOf({ a: 2 }))
  })
})

describe('A05: znacznik kopii w bazie', () => {
  const tx = (amount: number) => ({ account: 'T|1', date: '2026-12-01T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount, source: 'manual' } as any)
  beforeEach(async () => { await Promise.all([db.tx.clear(), db.accounts.clear(), db.snapshots.clear(), db.losses.clear(), db.meta.clear()]) })
  it('eksport → brak zmian; nowy wpis, poprawka i usunięcie są widoczne', async () => {
    await db.accounts.put({ key: 'T|1', broker: 'T', number: '1', label: 'Test', wrapper: 'Zwykły' })
    const id = await db.tx.add(tx(100))
    expect(await getBackupStatus()).toMatchObject({ never: true, remind: true })
    await markBackup('2026-12-18T10:00:00.000Z')
    expect(await getBackupStatus(day('2026-12-18'))).toMatchObject({ never: false, changed: false, changes: 0, at: '2026-12-18T10:00:00.000Z' })
    await db.tx.add(tx(50)); await db.tx.add(tx(60))
    expect(await getBackupStatus(day('2026-12-18'))).toMatchObject({ changed: true, changes: 2 })
    await db.tx.delete(id)
    expect((await getBackupStatus(day('2026-12-18'))).changes).toBe(3)
    await markBackup()
    await db.tx.toCollection().modify({ amount: 1 })
    expect(await getBackupStatus()).toMatchObject({ changed: true, changes: 1 })
  })
  it('przywrócenie kopii ustawia datę kopii z pliku; znaczniki są lokalne i nie trafiają do eksportu', async () => {
    await db.accounts.put({ key: 'T|1', broker: 'T', number: '1', label: 'Test', wrapper: 'Zwykły' })
    await db.tx.add(tx(100))
    const file = JSON.parse(JSON.stringify(await exportAll()))
    await db.tx.add(tx(5))
    await importAll(file)
    expect(await getBackupStatus()).toMatchObject({ never: false, changed: false, at: file.exportedAt })
    expect((await exportAll()).settings).not.toHaveProperty('lastBackup')
    expect(knownMetaKey('lastBackup') && knownMetaKey('backupSnooze')).toBe(true)
    expect(await getMeta('backupSnooze', 'x')).toBe('x')
  })
})

describe('A04: trwałe przechowywanie', () => {
  it('prosi przeglądarkę tylko wtedy, gdy jeszcze nie ma zgody; brak API = nieobsługiwane', async () => {
    const g = globalThis as any, orig = Object.getOwnPropertyDescriptor(g, 'navigator')
    const set = (storage: unknown) => Object.defineProperty(g, 'navigator', { value: { storage }, configurable: true })
    try {
      set(undefined); expect(await persistStorage()).toBe('unsupported')
      let asked = 0
      set({ persisted: async () => false, persist: async () => { asked++; return true } })
      expect(await persistStorage(false)).toBe('denied'); expect(asked).toBe(0)
      expect(await persistStorage()).toBe('granted'); expect(asked).toBe(1)
      set({ persisted: async () => true, persist: async () => { asked++; return true } })
      expect(await persistStorage()).toBe('granted'); expect(asked).toBe(1)
      set({ persisted: async () => false, persist: async () => false })
      expect(await persistStorage()).toBe('denied')
    } finally { if (orig) Object.defineProperty(g, 'navigator', orig); else delete g.navigator }
  })
})
