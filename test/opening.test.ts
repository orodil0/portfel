import { describe, it, expect } from 'vitest'
import { needsAutoOpening, openingChanges, type OpeningChanges } from '../src/core/opening'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { performance } from '../src/core/performance'
import type { Account, Snapshot, Tx } from '../src/core/types'

// Dane zmyślone (przykład z audytu #19): ETFX 20 szt. po 300 zł + 1 000 zł środków = 7 000 zł na 2026-12-15.
const A = 'PKO|1'
const report = (cash: number | undefined = 1000, q = 20): Snapshot => ({ account: A, broker: 'PKO', number: '1', asOf: '2026-12-15T12:00:00.000Z', cash,
  positions: q ? [{ symbol: 'ETFX', name: 'ETFX', quantity: q, price: 300, currency: 'PLN', value: q * 300, valueCurrency: 'PLN', cost: null }] : [] })
const b = { account: A, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0 }
let nextId = 1
const apply = (tx: Tx[], c: OpeningChanges) => {
  const out = tx.filter(t => !c.remove.includes(t.id!)).map(t => { const u = c.update.find(x => x.id === t.id); return u ? { ...t, ...u.changes } : t })
  return [...out, ...c.add.map(t => ({ ...t, id: nextId++ }))]
}
const withIds = (tx: Tx[]) => tx.map(t => ({ ...t, id: t.id ?? nextId++ }))
const accounts = new Map<string, Account>([[A, { key: A, broker: 'PKO', number: '1', label: 'PKO', wrapper: 'IKE' }]])
const fx = new FX({}, {})
const prices = new Map([['ETFX', { symbol: 'ETFX', price: 300, currency: 'PLN', asOf: '2026-12-15', source: 't' }]])
const value = (tx: Tx[]) => { const e = new TaxEngine(tx, accounts, fx, prices, []); return performance(e, tx, e.holdings('2026-12-20'), fx, () => true, '2026-12-20') }

describe('bilans otwarcia na chwilę raportu (#3 A, #19 A)', () => {
  it('papiery i gotówka z raportu: 7 000 zł, bez fikcyjnego zysku', () => {
    const tx = apply([], openingChanges(report(), [], true))
    expect(tx.map(t => [t.type, t.quantity || t.amount])).toEqual([['BUY', 20], ['DEPOSIT', 1000]])
    const p = value(tx)
    expect(p.endValue).toBe(7000)
    expect(p.result).toBeCloseTo(0)
    expect(p.deposits).toBe(0) // gotówka z bilansu nie jest wpłatą
  })
  it('ponowne uzgodnienie (podwójne kliknięcie) nic nie zmienia', () => {
    const tx = apply([], openingChanges(report(), [], true))
    const again = openingChanges(report(), tx, true)
    expect(again.add.length + again.update.length + again.remove.length).toBe(0)
  })
  it('dywidenda ujęta w raporcie nie zmienia 7 000; późniejsza daje 7 010', () => {
    const before = withIds([{ ...b, date: '2026-12-10', type: 'DIVIDEND', symbol: 'ETFX', amount: 10, source: 'manual' }])
    expect(value(apply(before, openingChanges(report(), before, true))).endValue).toBe(7000)
    const after = withIds([{ ...b, date: '2026-12-18', type: 'DIVIDEND', symbol: 'ETFX', amount: 10, source: 'manual' }])
    expect(value(apply(after, openingChanges(report(), after, true))).endValue).toBe(7010)
  })
  it('sprzedaż po dacie raportu nie odtwarza papierów (#3)', () => {
    let tx = apply([], openingChanges(report(), [], true))
    tx = withIds([...tx, { ...b, date: '2026-12-16', type: 'SELL', symbol: 'ETFX', quantity: 4, price: 300, source: 'manual' }])
    tx = apply(tx, openingChanges(report(), tx, false))
    const e = new TaxEngine(tx, accounts, fx, prices, [])
    expect(e.holdings('2026-12-20')[0].quantity).toBe(16)
    expect(value(tx).endValue).toBe(7000) // 16 × 300 + 1 000 + 1 200 ze sprzedaży
  })
  it('import prawdziwej historii po bilansie: bez podwojenia papierów i gotówki', () => {
    let tx = apply([], openingChanges(report(), [], true))
    tx = withIds([...tx,
      { ...b, date: '2026-01-05', type: 'DEPOSIT', amount: 7000, source: 'csv' },
      { ...b, date: '2026-01-06', type: 'BUY', symbol: 'ETFX', quantity: 20, price: 300, source: 'csv' }])
    tx = apply(tx, openingChanges(report(), tx, false))
    expect(tx.filter(t => t.source === 'opening')).toEqual([])
    const p = value(tx)
    expect(p.endValue).toBe(7000)
    expect(p.deposits).toBe(7000)
  })
  it('brak salda w raporcie to nie zero; zero to zero', () => {
    const unknown = apply([], openingChanges({ ...report(), cash: undefined }, [], true))
    expect(unknown.some(t => t.type !== 'BUY')).toBe(false)
    const hist = withIds([{ ...b, date: '2026-12-01', type: 'DEPOSIT', amount: 500, source: 'csv' }])
    const zero = openingChanges(report(0), hist, true)
    expect(zero.add.find(t => t.type === 'WITHDRAWAL')?.amount).toBe(-500)
  })
  it('sama gotówka', () => {
    const tx = apply([], openingChanges(report(1000, 0), [], true))
    expect(value(tx).endValue).toBe(1000)
  })
  it('pierwsza ręczna operacja na rachunku z raportu tworzy bilans; zaimportowana historia – nie', () => {
    expect(needsAutoOpening(report(), [{ ...b, date: '2026-12-18', type: 'DIVIDEND', amount: 10, source: 'manual' }])).toBe(true)
    expect(needsAutoOpening(report(), [{ ...b, date: '2026-12-18', type: 'BUY', symbol: 'ETFX', quantity: 1, price: 1, source: 'csv' }])).toBe(false)
    expect(needsAutoOpening(report(), [])).toBe(false)
  })
})
