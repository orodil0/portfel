import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db, setMeta } from '../src/db'
import { createOpening, syncOpenings } from '../src/model'
import { openingChanges } from '../src/core/opening'
import { reportHoldings } from '../src/core/reports'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { performance } from '../src/core/performance'
import type { Account, Snapshot, Tx } from '../src/core/types'

// Dane zmyślone.
const A = 'D|a'
const acc: Account = { key: A, broker: 'D', number: 'a', label: 'Alfa', wrapper: 'Zwykły' }
const accounts = new Map([[A, acc]])
const b = { account: A, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0 }
beforeEach(async () => { await Promise.all([db.tx.clear(), db.accounts.clear(), db.snapshots.clear(), db.prices.clear(), db.meta.clear()]) })

describe('#54: bilans otwarcia liczy ten sam stan co model (po korektach wpisów)', () => {
  const opening = async () => (await db.tx.toArray()).filter(t => t.source === 'opening' && t.type === 'BUY').map(t => t.quantity)
  it('korekta zakupu 6 → 8 zmniejsza bilans z 4 do 2; cofnięcie korekty przywraca 4', async () => {
    await db.accounts.put(acc)
    await db.snapshots.put({ account: A, broker: 'D', number: 'a', asOf: '2026-02-02T12:00:00.000Z', cash: 0,
      positions: [{ symbol: 'ABC', name: 'ABC', quantity: 10, price: 100, currency: 'PLN', value: 1000, valueCurrency: 'PLN', cost: null }] } as Snapshot)
    await db.tx.add({ ...b, date: '2026-01-10T10:00:00.000Z', type: 'BUY', symbol: 'ABC', quantity: 6, price: 100, source: 'xtb', extId: 'x1' } as Tx)
    await createOpening([A])
    expect(await opening()).toEqual([4])
    await setMeta('txEdits', { x1: { quantity: 8 } })
    await syncOpenings()
    expect(await opening()).toEqual([2]) // 8 + 2 = 10 jak w raporcie, bez dwóch nadmiarowych sztuk
    expect((await db.tx.toArray()).find(t => t.extId === 'x1')!.quantity).toBe(6) // wiersz z importu zostaje nietknięty
    await setMeta('txEdits', {})
    await syncOpenings()
    expect(await opening()).toEqual([4])
  })
})

describe('#55: koszt z raportu w zł, cena w walucie wyceny', () => {
  const fx = new FX({}, { EUR: 4 }, null)
  const s: Snapshot = { account: A, broker: 'D', number: 'a', asOf: '2026-02-02T12:00:00.000Z', cash: 0,
    positions: [{ symbol: 'EUX', name: 'EUX', quantity: 2, price: 10, currency: 'EUR', value: 20, valueCurrency: 'EUR', cost: 60 }] }
  it('bilans otwarcia: zakup 2 × 30 zł, koszt 60 zł (nie 240 zł)', () => {
    const c = openingChanges(s, [], true)
    const buy = c.add.find(t => t.type === 'BUY')!
    expect([buy.quantity, buy.price, buy.currency]).toEqual([2, 30, 'PLN'])
    const e = new TaxEngine(c.add.map((t, i) => ({ ...t, id: i + 1 })), accounts, fx, new Map(), [])
    expect(e.holdings('2026-02-03')[0].cost).toBeCloseTo(60)
  })
  it('nietknięty bilans zapisany dawniej jako 30 „EUR” zostaje poprawiony na zł; zmieniony przez użytkownika – nie', () => {
    const old: Tx = { ...b, id: 1, date: s.asOf, type: 'BUY', symbol: 'EUX', quantity: 2, price: 30, currency: 'EUR', source: 'opening', extId: 'x' }
    expect(openingChanges(s, [old], false).update[0].changes.currency).toBe('PLN')
    expect(openingChanges(s, [{ ...old, price: 12 }], false).update.every(u => u.changes.currency === undefined)).toBe(true)
  })
  it('pozycja z raportu: cena 10 EUR, wartość 80 zł', () => {
    const e = new TaxEngine([], accounts, fx, new Map(), [])
    const h = reportHoldings(s, e, fx)[0]
    expect([h.price, h.priceCurrency]).toEqual([10, 'EUR'])
    expect(h.value).toBeCloseTo(80)
    expect(h.cost).toBeCloseTo(60)
  })
})

describe('#58: brak ceny to nie strata', () => {
  const fx = new FX({}, {}, null)
  const tx: Tx[] = [
    { ...b, id: 1, date: '2026-01-02T10:00:00.000Z', type: 'DEPOSIT', amount: 1000, source: 'manual' },
    { ...b, id: 2, date: '2026-01-03T10:00:00.000Z', type: 'BUY', symbol: 'NOP', quantity: 1, price: 500, source: 'manual' }]
  const run = (prices: Map<string, any>) => { const e = new TaxEngine(tx, accounts, fx, prices, []); return performance(e, tx, e.holdings('2026-02-01'), fx, () => true, '2026-02-01') }
  it('pozycja bez ceny: wynik procentowy i XIRR niedostępne, gotówka 500 zł', () => {
    const p = run(new Map())
    expect(p.incomplete).toBe(1)
    expect(p.resultPct).toBeNull(); expect(p.xirr).toBeNull()
    expect(p.cashValue).toBe(500)
  })
  it('po uzupełnieniu ceny 500 zł: wynik 0 zł i 0%', () => {
    const p = run(new Map([['NOP', { symbol: 'NOP', price: 500, currency: 'PLN', asOf: '2026-02-01', source: 't' }]]))
    expect(p.incomplete).toBe(0)
    expect(p.result).toBeCloseTo(0); expect(p.resultPct).toBeCloseTo(0)
  })
})

describe('#57 (T04): brak kursu jednej waluty nie blokuje pozostałych rachunków', () => {
  const B = 'D|b', accB: Account = { key: B, broker: 'D', number: 'b', label: 'Beta', wrapper: 'Zwykły' }
  const total = async () => { const { buildModel } = await import('../src/model'); const m = await buildModel(); return { m, p: performance(m.engine, m.tx, m.holdings, m.fx, () => true, undefined, m.reports) } }
  beforeEach(async () => {
    ;(globalThis as any).fetch = async () => { throw new Error('offline') }
    await db.accounts.bulkPut([acc, accB])
    await db.snapshots.put({ account: A, broker: 'D', number: 'a', asOf: '2026-02-02T12:00:00.000Z', manual: true,
      positions: [{ symbol: 'Lokata', name: 'Lokata', quantity: 1, price: null, currency: 'EUR', value: 100, valueCurrency: 'EUR', cost: null }] } as Snapshot)
    await db.tx.add({ ...b, account: B, date: '2026-01-05T10:00:00.000Z', type: 'DEPOSIT', amount: 200, source: 'manual' } as Tx)
  })
  it('z kursem 4: razem 600 zł', async () => {
    await setMeta('fxFallback', { EUR: 4 })
    const { m, p } = await total()
    expect(m.unpriced).toEqual([]); expect(p.endValue).toBeCloseTo(600)
  })
  it('bez kursu (czysta baza, offline): widać 200 zł oraz 100 EUR bez przeliczenia; powrót kursu daje 600 zł', async () => {
    const { m, p } = await total()
    expect(p.endValue).toBeCloseTo(200)
    expect(m.unpriced.map(u => [u.label, u.items])).toEqual([['Alfa', [{ what: 'Lokata', amount: 100, currency: 'EUR' }]]])
    expect(m.unpriced[0].reason).toMatch(/Brak kursu EUR/)
    expect(m.holdings.some(h => h.account === A)).toBe(false) // ani zero, ani kurs 1
    await setMeta('fxFallback', { EUR: 4 })
    expect((await total()).p.endValue).toBeCloseTo(600)
  })
  it('saldo raportu w walucie i operacja w walucie bez kursu: wyłączony tylko ten rachunek', async () => {
    await db.snapshots.clear()
    await db.snapshots.put({ account: A, broker: 'D', number: 'a', asOf: '2026-02-02T12:00:00.000Z', manual: true, cash: 50, cashCurrency: 'EUR', positions: [] } as Snapshot)
    const C = 'D|c'
    await db.accounts.put({ key: C, broker: 'D', number: 'c', label: 'Gamma', wrapper: 'Zwykły' })
    await db.tx.bulkAdd([
      { ...b, account: C, date: '2026-01-07T10:00:00.000Z', type: 'DEPOSIT', amount: 30, currency: 'USD', source: 'manual' },
      { ...b, account: C, date: '2026-01-08T10:00:00.000Z', type: 'BUY', symbol: 'UST', quantity: 2, price: 10, currency: 'USD', source: 'manual' }] as Tx[])
    const { m, p } = await total()
    expect(p.endValue).toBeCloseTo(200)
    expect(m.unpriced.map(u => u.label).sort()).toEqual(['Alfa', 'Gamma'])
    expect(m.unpriced.find(u => u.label === 'Alfa')!.items).toEqual([{ what: 'wolne środki', amount: 50, currency: 'EUR' }])
    expect(m.unpriced.find(u => u.label === 'Gamma')!.items).toEqual([{ what: 'UST', amount: 2, currency: null }, { what: 'wolne środki', amount: 10, currency: 'USD' }])
    const { accountState } = await import('../src/core/accountState')
    expect(accountState(m, C).empty).toBe(false) // rachunku bez kursu nie wolno uznać za pusty przy archiwizacji
  })
  it('różne daty tej samej waluty (weryfikacja 18.12): brak starego kursu na Alfie nie odbiera wyceny Becie, Alfa liczona kursem zastępczym – w obu kolejnościach i po dołączeniu kursu', async () => {
    const today = new Date().toISOString(), yday = new Date(Date.now() - 864e5).toISOString().slice(0, 10)
    for (const order of [[A, B], [B, A]]) {
      await db.snapshots.clear(); await db.tx.clear()
      await setMeta('fx', { EUR: { [yday]: 4 } })
      const rows: Record<string, Tx> = {
        [B]: { ...b, account: B, date: today, type: 'DEPOSIT', amount: 50, currency: 'EUR', source: 'manual' } as Tx,
        [A]: { ...b, account: A, date: '2025-01-03T10:00:00.000Z', type: 'DEPOSIT', amount: 10, currency: 'EUR', source: 'manual' } as Tx }
      for (const k of order) await db.tx.add(rows[k])
      const { m, p } = await total()
      // zlecenie właściciela 18.12: stary dzień bez kursu dostaje tymczasowo najbliższy znany kurs – z adnotacją, bez wyłączania rachunku
      expect(p.endValue).toBeCloseTo(240)
      expect(m.unpriced).toEqual([])
      expect(m.fx.staleSummary()).toEqual([{ ccy: 'EUR', days: 1, first: '2025-01-03', last: '2025-01-03', from: [yday] }])
    }
    await setMeta('fx', { EUR: { '2025-01-02': 4.2, [yday]: 4 } })
    const { m, p } = await total()
    expect(m.unpriced).toEqual([]); expect(p.endValue).toBeCloseTo(240)
    expect(m.fx.staleSummary()).toEqual([]) // właściwy kurs dotarł – adnotacja znika
  })
  it('cena przypisana do rachunku w walucie bez kursu (weryfikacja 18.12): model się liczy, wyłączony tylko ten rachunek', async () => {
    await db.snapshots.clear(); await db.tx.clear()
    const buy = (account: string, isin: string): Tx => ({ ...b, account, date: '2026-01-05T10:00:00.000Z', type: 'BUY', symbol: 'ABC', isin, quantity: 1, price: 100, source: 'opening' }) as Tx
    await db.tx.bulkAdd([buy(A, 'PL0000000001'), buy(B, 'PL0000000002')])
    await setMeta('accountPrices', { [`${A}§ABC`]: { price: 10, currency: 'EUR', asOf: '2026-12-17' }, [`${B}§ABC`]: { price: 200, currency: 'PLN', asOf: '2026-12-17' } })
    const { m, p } = await total()
    expect(p.endValue).toBeCloseTo(200)
    expect(m.unpriced.map(u => u.label)).toEqual(['Alfa'])
    expect(m.unpriced[0].reason).toMatch(/Brak kursu EUR na /)
    expect(m.unpriced[0].items).toEqual([{ what: 'ABC', amount: 1, currency: null }])
    await setMeta('fxFallback', { EUR: 4 })
    const back = await total()
    expect(back.m.unpriced).toEqual([]); expect(back.p.endValue).toBeCloseTo(240)
  })
})
