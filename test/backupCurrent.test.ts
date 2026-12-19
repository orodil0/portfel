/** Audyt #135: kopia jest „aktualna” tylko wtedy, gdy obejmuje także ręczne wyceny i pozostałe nieodtwarzalne sekcje; odświeżenie notowań jej nie unieważnia. */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { backupCurrent, db, FEED_PRICE_SOURCE, markBackup } from '../src/db'
import { saveManualPrice } from '../src/ui/Prices'

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })
const TX = { account: 'A|1', date: '2026-12-01T10:00:00.000Z', type: 'BUY', symbol: 'AAA.PL', quantity: 1, price: 10, currency: 'PLN', fee: 0, amount: 0, source: 'manual' } as any

describe('#135: aktualność kopii', () => {
  it('dodanie, zmiana i usunięcie ceny ręcznej unieważnia kopię; ponowna kopia ją przywraca', async () => {
    await db.tx.add(TX)
    await markBackup()
    expect(await backupCurrent()).toBe(true)
    await saveManualPrice('AAA.PL', 12, 'PLN')            // dodanie
    expect(await backupCurrent()).toBe(false)
    await markBackup()
    expect(await backupCurrent()).toBe(true)
    await db.prices.update('AAA.PL', { price: 13 })       // zmiana
    expect(await backupCurrent()).toBe(false)
    await markBackup()
    await db.prices.delete('AAA.PL')                      // usunięcie
    expect(await backupCurrent()).toBe(false)
  })
  it('cena z pliku notowań i pamięci podręczne nie unieważniają kopii', async () => {
    await db.tx.add(TX)
    await markBackup()
    await db.prices.put({ symbol: 'AAA.PL', price: 11, currency: 'PLN', asOf: '2026-12-18', source: FEED_PRICE_SOURCE })
    await db.meta.bulkPut([{ key: 'fx', value: { EUR: {} } }, { key: 'feedIndex', value: { updated: 'x' } }, { key: 'quotesRefreshed', value: 'x' }])
    expect(await backupCurrent()).toBe(true)
    await db.prices.put({ symbol: 'AAA.PL', price: 12, currency: 'PLN', asOf: '2026-12-19', source: FEED_PRICE_SOURCE })
    expect(await backupCurrent()).toBe(true)
  })
  it('zmiana w rejestrze problemów, dziennych wycenach z raportu i danych źródłowych importu unieważnia kopię', async () => {
    await db.tx.add(TX)
    for (const change of [
      () => db.issues.add({ key: 'k1', file: 'a.csv', level: 'error', status: 'open', reason: 'próba', where: 'w1', at: '2026-12-19T10:00:00Z' } as any),
      () => db.issues.where('key').equals('k1').modify({ status: 'fixed' }),
      () => db.valuations.put({ account: 'A|1', date: '2026-12-01', cash: 1, instruments: 2, foreign: 0, total: 3, source: 'raport' }),
      () => db.raw.put({ key: 'r1', account: 'A|1', kind: 'próba' } as any),
    ]) {
      await markBackup()
      expect(await backupCurrent()).toBe(true)
      await change()
      expect(await backupCurrent()).toBe(false)
    }
  })
  it('znacznik kopii sprzed tej zmiany pozostaje zgodny, gdy dodatkowe sekcje są puste', async () => {
    await db.tx.add(TX)
    const { digestOf } = await import('../src/core/backupState')
    const old = digestOf([await db.tx.toArray(), [], [], [], []])
    expect((await markBackup()).digest).toBe(old)
  })
})
