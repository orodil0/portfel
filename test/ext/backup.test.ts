/** Dane modułu dodatkowego w kopii zapasowej: sekcja `ext` przechowywana przez aplikację bez interpretacji. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { beforeEach, describe, expect, it } from 'vitest'
import { checkBackup } from '../../src/core/backup'
import { EXT_DB, exportExtStorage, moduleStorage, wipeExtStorage } from '../../src/ext/storage'

const { db, backupCurrent, dataPrint, exportAll, exportWithMark, getMeta, importAll } = await import('../../src/db')

const A = { key: 'Test|1', broker: 'Test', number: '1', label: 'A', wrapper: 'Zwykły' as const, manual: true, currency: 'PLN' }
beforeEach(async () => {
  await wipeExtStorage()
  await Promise.all(db.tables.map(t => t.clear()))
  await db.accounts.put(A)
  await db.tx.add({ account: A.key, date: '2026-01-10T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 1000, source: 'manual' })
})

describe('kopia zapasowa a dane modułu', () => {
  it('bez danych modułu: kopia nie ma sekcji „ext”, baza modułu nie powstaje, odcisk danych jak dotąd', async () => {
    const before = (await dataPrint({})).digest
    const { data, mark } = await exportWithMark()
    expect('ext' in data).toBe(false)
    expect(mark.digest).toBe(before)
    expect(await Dexie.exists(EXT_DB)).toBe(false)
  })
  it('dane modułu trafiają do kopii i do odcisku: ich zmiana czyni kopię nieaktualną', async () => {
    await moduleStorage('atrapa').set('plan', { akcje: 60 })
    const { data, mark } = await exportWithMark()
    expect((data as { ext?: unknown }).ext).toEqual({ atrapa: { plan: { akcje: 60 } } })
    expect(mark.digest).not.toBe((await dataPrint({})).digest)
    await importAll(JSON.parse(JSON.stringify(data)))
    expect(await backupCurrent()).toBe(true)
    await moduleStorage('atrapa').set('plan', { akcje: 70 })
    expect(await backupCurrent()).toBe(false)
  })
  it('przywrócenie kopii z sekcją „ext” zastępuje dane modułu na urządzeniu', async () => {
    await moduleStorage('atrapa').set('plan', 1)
    const file = JSON.parse(JSON.stringify(await exportAll()))
    await moduleStorage('atrapa').set('plan', 2); await moduleStorage('inny').set('x', 3)
    await importAll(file)
    expect(await exportExtStorage()).toEqual({ atrapa: { plan: 1 } })
    expect(await backupCurrent()).toBe(true)
  })
  it('kopia bez sekcji „ext” zostawia dane modułu na urządzeniu i nie jest uznawana za kopię bieżącego stanu', async () => {
    const file = JSON.parse(JSON.stringify(await exportAll()))
    expect('ext' in file).toBe(false)
    await moduleStorage('atrapa').set('plan', 5)
    await importAll(file)
    expect(await exportExtStorage()).toEqual({ atrapa: { plan: 5 } })
    expect(await getMeta('lastBackup', null)).toBeNull()
    // ta sama kopia na urządzeniu bez danych modułu jest pełną kopią
    await wipeExtStorage()
    await importAll(file)
    expect(await backupCurrent()).toBe(true)
  })
  it('sekcja „ext” o złym kształcie jest odrzucana przed jakimkolwiek zapisem', async () => {
    const file = JSON.parse(JSON.stringify(await exportAll()))
    for (const bad of [[], 'x', 1, { atrapa: 'x' }, { atrapa: [1] }, null]) {
      expect(() => checkBackup({ ...file, ext: bad }), JSON.stringify(bad)).toThrow(/sekcja danych modułu/)
      await expect(importAll({ ...file, ext: bad })).rejects.toThrow(/sekcja danych modułu/)
    }
    expect(checkBackup({ ...file, ext: { atrapa: { plan: [1, { a: null }] } } }).version).toBe(2)
    expect(await db.tx.count()).toBe(1)
  })
})
