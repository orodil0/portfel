import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../src/db'
import { buildModel } from '../src/model'
import { accountState } from '../src/core/accountState'

const acc = { key: 'D|a', broker: 'D', number: 'a', label: 'Alfa', wrapper: 'Zwykły' } as any
const snap = (over: object = {}) => ({ account: 'D|a', broker: 'D', number: 'a', asOf: '2026-02-02T12:00:00.000Z', cash: 400,
  positions: [{ symbol: 'ABC', name: 'ABC', quantity: 6, price: 100, currency: 'PLN', value: 600, valueCurrency: 'PLN', cost: null }], ...over })
beforeEach(async () => { await Promise.all([db.tx.clear(), db.accounts.clear(), db.snapshots.clear(), db.prices.clear(), db.meta.clear()]) })

describe('#27 B: stan rachunku do archiwizacji = stan z pulpitu', () => {
  it('rachunek znany tylko z raportu: papiery i gotówka z raportu, z datą i źródłem', async () => {
    await db.accounts.put(acc); await db.snapshots.put(snap() as any)
    const s = accountState(await buildModel(), 'D|a')
    expect(s.empty).toBe(false)
    expect(s.positions.map(p => [p.symbol, p.quantity, p.value])).toEqual([['ABC', 6, 600]])
    expect(s.cash.map(c => [c.currency, c.amount])).toEqual([['PLN', 400]])
    expect(s.report).toEqual({ asOf: '2026-02-02T12:00:00.000Z', source: 'raport D' })
  })
  it('raport bez salda: gotówka nieznana, nie pusty rachunek; brak ceny: znana liczba sztuk', async () => {
    await db.accounts.put(acc)
    await db.snapshots.put(snap({ cash: undefined, manual: true, positions: [{ symbol: 'ABC', name: 'ABC', quantity: 6, price: null, currency: 'PLN', value: 0, valueCurrency: 'PLN', cost: null, noPrice: true }] }) as any)
    const s = accountState(await buildModel(), 'D|a')
    expect(s.cashUnknown).toBe(true); expect(s.empty).toBe(false)
    expect(s.positions[0]).toMatchObject({ quantity: 6, value: null })
    expect(s.report?.source).toBe('wpis ręczny')
  })
  it('papiery wniesione bilansem otwarcia nie tworzą ujemnej gotówki', async () => {
    await db.accounts.put(acc)
    await db.tx.add({ account: 'D|a', date: '2026-02-02T12:00:00.000Z', type: 'BUY', symbol: 'ABC', quantity: 6, price: 100, currency: 'PLN', fee: 0, amount: 0, source: 'opening' } as any)
    const s = accountState(await buildModel(), 'D|a')
    expect(s.positions.map(p => p.quantity)).toEqual([6])
    expect(s.cash).toEqual([])
  })
  it('pusty rachunek i sprzedany do zera: nic nie zostało', async () => {
    await db.accounts.put(acc)
    expect(accountState(await buildModel(), 'D|a').empty).toBe(true)
    await db.tx.bulkAdd([
      { account: 'D|a', date: '2026-01-02T10:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 600, source: 'manual' },
      { account: 'D|a', date: '2026-01-03T10:00:00.000Z', type: 'BUY', symbol: 'ABC', quantity: 6, price: 100, currency: 'PLN', fee: 0, amount: 0, source: 'manual' },
      { account: 'D|a', date: '2026-01-04T10:00:00.000Z', type: 'SELL', symbol: 'ABC', quantity: 6, price: 100, currency: 'PLN', fee: 0, amount: 0, source: 'manual' },
      { account: 'D|a', date: '2026-01-05T10:00:00.000Z', type: 'WITHDRAWAL', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: -600, source: 'manual' }] as any)
    expect(accountState(await buildModel(), 'D|a').empty).toBe(true)
  })
})
