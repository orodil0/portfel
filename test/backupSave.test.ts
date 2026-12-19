import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { fileDigest, matchesPending, saveFile, type SaveEnv } from '../src/core/backupSave'
import { backupCurrent, confirmBackup, db, exportAll, exportWithMark, getBackupStatus, getMeta, holdBackup, importAll, verifyBackupFile } from '../src/db'
import { knownMetaKey } from '../src/core/backup'
import type { Tx } from '../src/core/types'

// #135 (dane fikcyjne): kopia liczy się jako wykonana tylko po potwierdzonym zapisie.
const err = (name: string, message = name) => Object.assign(new Error(message), { name })
const picker = (o: { pick?: Error; write?: Error; close?: Error } = {}) => {
  const log: string[] = []
  const env: SaveEnv = {
    pick: async () => { if (o.pick) throw o.pick; return { createWritable: async () => ({
      write: async (d: string) => { if (o.write) throw o.write; log.push('write:' + d.length) },
      close: async () => { if (o.close) throw o.close; log.push('close') },
      abort: async () => { log.push('abort') } }) } },
    anchor: () => { log.push('anchor') },
  }
  return { env, log }
}

describe('#135: wynik zapisu pliku kopii', () => {
  it('okno zapisu: zapis i zamknięcie pliku = potwierdzony zapis', async () => {
    const { env, log } = picker()
    expect(await saveFile('k.json', '{"a":1}', env)).toEqual({ outcome: 'saved', name: 'k.json' })
    expect(log).toEqual(['write:7', 'close'])
  })
  it('zamknięcie okna zapisu = anulowanie, bez pobierania zastępczego', async () => {
    const { env, log } = picker({ pick: err('AbortError') })
    expect((await saveFile('k.json', '{}', env)).outcome).toBe('cancelled')
    expect(log).toEqual([])
  })
  it('błąd zapisu albo brak miejsca = błąd, z porzuceniem pliku tymczasowego', async () => {
    const a = picker({ write: err('QuotaExceededError') })
    expect(await saveFile('k.json', '{}', a.env)).toEqual({ outcome: 'error', name: 'k.json', message: 'brak miejsca na dysku' })
    expect(a.log).toEqual(['abort'])
    const b = picker({ close: err('NotReadableError', 'dysk odłączony') })
    expect(await saveFile('k.json', '{}', b.env)).toMatchObject({ outcome: 'error', message: 'dysk odłączony' })
  })
  it('bez okna zapisu (albo gdy przeglądarka go odmawia): zwykłe pobieranie = wynik nieznany', async () => {
    const log: string[] = []
    expect((await saveFile('k.json', '{}', { anchor: () => { log.push('anchor') } })).outcome).toBe('unknown')
    const p = picker({ pick: err('SecurityError') })
    expect((await saveFile('k.json', '{}', p.env)).outcome).toBe('unknown')
    expect([log, p.log]).toEqual([['anchor'], ['anchor']])
  })
  it('błąd samego pobierania = błąd', async () => {
    expect((await saveFile('k.json', '{}', { anchor: () => { throw new Error('zablokowane') } })).outcome).toBe('error')
  })
})

const tx = (id: number, amount: number): Tx => ({ id, account: 'A|1', date: '2026-03-01T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount, source: 'manual' })
const seed = async () => {
  await db.accounts.put({ key: 'A|1', broker: 'A', number: '1', label: 'A', wrapper: 'Zwykły', currency: 'PLN' })
  await db.tx.bulkPut([tx(1, 1000), tx(2, 500)])
}
const state = async () => ({ last: await getMeta('lastBackup', null), snooze: await getMeta('backupSnooze', null), ok: await backupCurrent() })

describe('#135: znacznik kopii tylko po potwierdzonym zapisie', () => {
  beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())); await seed() })

  it('anulowanie, błąd i wynik nieznany nie zmieniają daty kopii, przypomnienia ani uprawnienia do migracji', async () => {
    await db.meta.put({ key: 'backupSnooze', value: '2030-01-01T00:00:00.000Z' })
    const before = await state()
    const { text, mark } = await exportWithMark()
    // wynik nieznany: kopia tylko czeka na wskazanie pliku
    await holdBackup({ name: 'k.json', fileDigest: fileDigest(text), mark })
    expect(await state()).toEqual(before)
    expect(before).toMatchObject({ last: null, ok: false })
    expect((await getBackupStatus()).never).toBe(true)
  })

  it('potwierdzony zapis: znacznik z wyeksportowanych danych; późniejsza zmiana danych cofa zgodność', async () => {
    const { mark, data } = await exportWithMark()
    await db.tx.put(tx(3, 250)) // zmiana między eksportem a potwierdzeniem zapisu
    await confirmBackup(mark)
    expect(mark).toMatchObject({ at: data.exportedAt, counts: { tx: 2, accounts: 1, snapshots: 0, losses: 0 }, maxTxId: 2 })
    expect(await backupCurrent()).toBe(false) // kopia nie zawiera trzeciej operacji
    expect(await getBackupStatus()).toMatchObject({ never: false, changed: true, changes: 1 })
    await db.tx.delete(3)
    expect(await backupCurrent()).toBe(true)
  })

  it('wskazanie pliku: zgodny potwierdza kopię, inny niczego nie zmienia; bez oczekującej kopii nic się nie dzieje', async () => {
    expect(await verifyBackupFile('{}')).toBe('none')
    const { text, mark } = await exportWithMark()
    await holdBackup({ name: 'k.json', fileDigest: fileDigest(text), mark })
    expect(await verifyBackupFile(text.replace('1000', '1001'))).toBe('mismatch')
    expect(await getMeta('lastBackup', null)).toBeNull()
    expect(await verifyBackupFile(text)).toBe('confirmed')
    expect(await getMeta('lastBackup', null)).toEqual(mark)
    expect([await getMeta('backupPending', null), await backupCurrent()]).toEqual([null, true])
    expect(matchesPending(null, text)).toBe(false)
  })

  it('zapisany plik odtwarza pełny eksport (poza czasem wygenerowania)', async () => {
    await db.meta.put({ key: 'fxFallback', value: { USD: 4 } })
    const { text, data } = await exportWithMark()
    await Promise.all(db.tables.map(t => t.clear()))
    await importAll(JSON.parse(text))
    const again = await exportAll()
    expect({ ...again, exportedAt: '' }).toEqual({ ...data, exportedAt: '' })
    expect(await backupCurrent()).toBe(true) // po odtworzeniu dane są takie jak w pliku
  })

  it('oczekująca kopia jest znanym ustawieniem lokalnym i nie trafia do pliku kopii', async () => {
    expect(knownMetaKey('backupPending')).toBe(true)
    const { text, mark } = await exportWithMark()
    await holdBackup({ name: 'k.json', fileDigest: fileDigest(text), mark })
    expect(JSON.stringify(await exportAll())).not.toContain('backupPending')
  })
})
