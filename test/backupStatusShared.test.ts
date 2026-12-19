/** Uwaga z odbioru fali 1 (A05): stan kopii dla tego samego stanu danych liczony raz, choć pytają o niego dwa miejsca ekranu. */
import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { db, sharedBackupStatus, STATUS_SHARE_MS } from '../src/db'

describe('wspólny stan kopii', () => {
  it('dwa pytania o ten sam stan danych = jeden odczyt tabel; nowy model, nowy znacznik albo upływ czasu liczą od nowa', async () => {
    await db.tx.add({ account: 'A|1', date: '2026-12-01T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 100, source: 'manual' } as any)
    const reads = vi.spyOn(db.tx, 'toArray')
    const model = {}, t0 = 1_000_000
    const [a, b] = await Promise.all([sharedBackupStatus(model, 'm1', t0), sharedBackupStatus(model, 'm1', t0 + 10)])
    expect(reads).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
    expect(a).toMatchObject({ never: true, hasData: true })
    await sharedBackupStatus({}, 'm1', t0 + 20)                       // inne przeliczenie danych
    expect(reads).toHaveBeenCalledTimes(2)
    await sharedBackupStatus(model, 'm2', t0 + 30)                    // zmienił się znacznik kopii
    expect(reads).toHaveBeenCalledTimes(3)
    await sharedBackupStatus(model, 'm2', t0 + 40)
    expect(reads).toHaveBeenCalledTimes(3)
    await sharedBackupStatus(model, 'm2', t0 + 30 + STATUS_SHARE_MS)  // wynik nie jest trzymany dłużej niż chwilę
    expect(reads).toHaveBeenCalledTimes(4)
  })
})
