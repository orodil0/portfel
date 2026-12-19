import { describe, expect, it } from 'vitest'
import { isinSplitPreview } from '../src/core/isinSplit'
import { symbolConflicts } from '../src/core/identity'
import type { Snapshot, Tx } from '../src/core/types'

// Audyt #68 B, etap 1 (dane fikcyjne): podgląd rozdziału symbolu z dwoma ISIN. Tylko odczyt.
const I1 = 'PL0000000001', I2 = 'DE0000000002'
let id = 0
const t = (account: string, date: string, type: Tx['type'], quantity: number, price: number, isin?: string, extra: Partial<Tx> = {}): Tx =>
  ({ id: ++id, account, date: date + 'T10:00:00.000Z', type, symbol: 'ABC', quantity, price, currency: 'PLN', fee: 0, amount: 0, source: 'csv', ...(isin ? { isin } : {}), ...extra })
const run = (tx: Tx[], snapshots: Snapshot[] = [], prices = [] as Parameters<typeof isinSplitPreview>[3], pinned = {}) => isinSplitPreview(tx, snapshots, symbolConflicts(tx, snapshots), prices, pinned)

describe('#68 B: podgląd rozdziału symbolu z dwoma ISIN', () => {
  it('dwa rachunki, każdy ze swoim ISIN: operacje rozchodzą się według ISIN; operacja bez ISIN dostaje ISIN swojego rachunku', () => {
    const tx = [t('A|1', '2026-01-02', 'BUY', 3, 100, I1), t('A|1', '2026-01-05', 'SELL', 1, 110), t('B|1', '2026-01-03', 'BUY', 2, 200, I2, { name: 'ABC GmbH' })]
    const [p] = run(tx)
    expect(p.symbol).toBe('ABC'); expect(p.mixedAccounts).toEqual([]); expect(p.unresolved).toEqual([]); expect(p.sales).toEqual([])
    expect(p.instruments.map(i => [i.isin, i.buys, i.sells, i.holdings, i.names])).toEqual([
      [I2, 2, 0, [{ account: 'B|1', quantity: 2 }], ['ABC GmbH']], [I1, 3, 1, [{ account: 'A|1', quantity: 2 }], []]])
    expect(p.instruments[1].ops.map(o => [o.type, o.isin, o.inferred ?? false])).toEqual([['BUY', I1, false], ['SELL', I1, true]])
  })

  it('jeden rachunek z dwoma ISIN: sprzedaż drugiego ISIN schodzi dziś z partii pierwszego, po rozdziale ze swojej', () => {
    const tx = [t('A|1', '2026-01-02', 'BUY', 10, 100, I1), t('A|1', '2026-01-03', 'BUY', 5, 200, I2, { fee: 10 }), t('A|1', '2026-01-10', 'SELL', 5, 250, I2)]
    const [p] = run(tx)
    expect(p.mixedAccounts).toEqual(['A|1'])
    expect(p.sales).toHaveLength(1)
    const s = p.sales[0]
    expect(s.now).toEqual([{ isin: I1, date: '2026-01-02T10:00:00.000Z', quantity: 5, unitCost: 100, currency: 'PLN' }])
    expect(s.after).toEqual([{ isin: I2, date: '2026-01-03T10:00:00.000Z', quantity: 5, unitCost: 202, currency: 'PLN' }])
    expect([s.costNow, s.costAfter, s.changed, s.uncertain, s.nowMissing, s.afterMissing]).toEqual([500, 1010, true, false, 0, 0])
    expect(p.instruments.map(i => [i.isin, i.holdings])).toEqual([[I2, [{ account: 'A|1', quantity: 0 }]], [I1, [{ account: 'A|1', quantity: 10 }]]])
  })

  it('sprzedaż własnego, najstarszego instrumentu: bez zmian', () => {
    const [p] = run([t('A|1', '2026-01-02', 'BUY', 10, 100, I1), t('A|1', '2026-01-03', 'BUY', 5, 200, I2), t('A|1', '2026-01-10', 'SELL', 4, 120, I1)])
    expect(p.sales.map(s => [s.changed, s.costNow, s.costAfter])).toEqual([[false, 400, 400]])
  })

  it('po rozdziale sprzedaż bez pokrycia, którą dziś pokrywa partia drugiego instrumentu', () => {
    const [p] = run([t('A|1', '2026-01-02', 'BUY', 10, 100, I1), t('A|1', '2026-01-03', 'BUY', 1, 200, I2), t('A|1', '2026-01-10', 'SELL', 3, 250, I2)])
    expect(p.sales[0]).toMatchObject({ nowMissing: 0, afterMissing: 2, costNow: 300, costAfter: 200, changed: true })
  })

  it('operacje bez ISIN na rachunku z dwoma instrumentami: lista do rozstrzygnięcia, sprzedaże niepewne', () => {
    const tx = [t('A|1', '2026-01-02', 'BUY', 10, 100, I1), t('A|1', '2026-01-03', 'BUY', 5, 200, I2), t('A|1', '2026-01-04', 'BUY', 2, 150, undefined, { source: 'manual' }),
      t('A|1', '2026-01-06', 'SPLIT', 2, 0), t('A|1', '2026-01-10', 'SELL', 5, 130, I2), t('A|1', '2026-01-11', 'SELL', 1, 130)]
    const [p] = run(tx)
    expect(p.unresolved.map(o => [o.type, o.quantity, o.source, o.isin])).toEqual([['BUY', 2, 'manual', undefined], ['SPLIT', 2, 'csv', undefined], ['SELL', 1, 'csv', undefined]])
    expect(p.sales.map(s => s.uncertain)).toEqual([true, true])
    expect(p.sales[1]).toMatchObject({ after: [], afterMissing: 1, costAfter: null })
    // dziś podział podwaja wszystkie partie pod symbolem: 10 szt. po 100 → 20 po 50
    expect(p.sales[0].now).toEqual([{ isin: I1, date: '2026-01-02T10:00:00.000Z', quantity: 5, unitCost: 50, currency: 'PLN' }])
  })

  it('ISIN ze stanu rachunku: stan obok operacji; ceny rachunków przypisane tylko tam, gdzie rachunek zna jeden instrument', () => {
    const snap: Snapshot = { account: 'B|1', broker: 'B', number: '1', asOf: '2026-02-01T23:59:59', manual: true,
      positions: [{ symbol: 'ABC', name: 'ABC GmbH', isin: I2, quantity: 2, price: 200, currency: 'PLN', value: 400, valueCurrency: 'PLN', cost: null }] }
    const tx = [t('A|1', '2026-01-02', 'BUY', 3, 100, I1), t('C|1', '2026-01-02', 'BUY', 1, 100, I1), t('C|1', '2026-01-03', 'BUY', 1, 200, I2)]
    const pin = (price: number) => ({ price, currency: 'PLN', asOf: '2026-02-01T00:00:00.000Z' })
    const [p] = run(tx, [snap], [{ symbol: 'ABC', price: 123, currency: 'PLN', asOf: '2026-02-01', source: 'ręcznie' }], { 'A|1§ABC': pin(100), 'B|1§ABC': pin(200), 'C|1§ABC': pin(150) })
    const i2 = p.instruments.find(i => i.isin === I2)!, i1 = p.instruments.find(i => i.isin === I1)!
    expect(i2.holdings).toEqual([{ account: 'B|1', quantity: 0, reported: 2 }, { account: 'C|1', quantity: 1 }])
    expect(i1.prices.map(x => [x.account, x.price])).toEqual([['A|1', 100]]); expect(i2.prices.map(x => [x.account, x.price])).toEqual([['B|1', 200]])
    expect(p.unassignedPrices.map(x => [x.account, x.price])).toEqual([['C|1', 150]])
    expect(p.commonPrice).toMatchObject({ price: 123 })
  })

  it('różne waluty partii: koszt nieporównywalny, sprzedaż oznaczona jako zmiana', () => {
    const [p] = run([t('A|1', '2026-01-02', 'BUY', 1, 100, I1, { currency: 'EUR' }), t('A|1', '2026-01-03', 'BUY', 1, 200, I2), t('A|1', '2026-01-10', 'SELL', 1, 250, I2)])
    expect(p.sales[0]).toMatchObject({ costNow: null, costAfter: 200, changed: true })
  })

  it('niczego nie zmienia w danych wejściowych; symbol bez dwóch ISIN nie ma podglądu', () => {
    const tx = [t('A|1', '2026-01-02', 'BUY', 10, 100, I1), t('A|1', '2026-01-03', 'BUY', 5, 200, I2), t('A|1', '2026-01-10', 'SELL', 5, 250, I2)]
    const before = JSON.stringify(tx)
    run(tx.map(x => Object.freeze(x)))
    expect(JSON.stringify(tx)).toBe(before)
    expect(run([t('A|1', '2026-01-02', 'BUY', 1, 100, I1), t('B|1', '2026-01-02', 'BUY', 1, 100, I1), t('B|1', '2026-01-03', 'BUY', 1, 100)])).toEqual([])
  })
})
