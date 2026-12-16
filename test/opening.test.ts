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

describe('weryfikacja audytora (#3, #19)', () => {
  const rep = (q: number, cash: number | undefined, asOf = '2026-03-01T12:00:00.000Z'): Snapshot => ({ account: A, broker: 'PKO', number: '1', asOf, cash,
    positions: q ? [{ symbol: 'ETFX', name: 'ETFX', quantity: q, price: 100, currency: 'PLN', value: q * 100, valueCurrency: 'PLN', cost: null }] : [] })
  const fifo = (tx: Tx[]) => new TaxEngine(tx, new Map([[A, { ...accounts.get(A)!, wrapper: 'Zwykły' }]]), fx, new Map([['ETFX', { symbol: 'ETFX', price: 100, currency: 'PLN', asOf: '2026-03-01', source: 't' }]]), [])

  it('#3: sprzedaż przed raportem bez zakupu – bilans 10 szt. PRZED sprzedażą, w portfelu 6 szt., koszt sprzedaży 400', () => {
    const sale = withIds([{ ...b, date: '2026-02-01T10:00:00.000Z', type: 'SELL', symbol: 'ETFX', quantity: 4, price: 100, source: 'csv' }])
    const tx = apply(sale, openingChanges(rep(6, 400), sale, true))
    const buy = tx.find(t => t.source === 'opening' && t.type === 'BUY')!
    expect(buy.quantity).toBe(10)
    expect(buy.date < sale[0].date).toBe(true)
    expect(buy.note).toMatch(/DO POTWIERDZENIA/)
    const e = fifo(tx)
    expect(e.holdings('2026-03-02').find(h => h.symbol === 'ETFX')!.quantity).toBe(6)
    expect(e.sales[0].cost).toBeCloseTo(400)
    expect(tx.filter(t => t.source === 'opening' && t.type !== 'BUY')).toEqual([]) // gotówka 400 z raportu = 400 ze sprzedaży
  })

  it('#3: pełna sprzedaż po raporcie i pusty kolejny raport nie usuwają zakupu z bilansu', () => {
    let tx = apply([], openingChanges(rep(10, 0), [], true))
    tx = withIds([...tx, { ...b, date: '2026-04-01T10:00:00.000Z', type: 'SELL', symbol: 'ETFX', quantity: 10, price: 120, source: 'manual' }])
    const c = openingChanges(rep(0, 1200, '2026-05-01T12:00:00.000Z'), tx, false)
    const after = apply(tx, c)
    expect(after.find(t => t.source === 'opening' && t.type === 'BUY')?.quantity).toBe(10)
    expect(fifo(after).sales[0].cost).toBeCloseTo(1000)
  })

  it('#19: zaimportowana wpłata (CSV) nie uruchamia automatycznej korekty', () => {
    expect(needsAutoOpening(rep(0, 500), [{ ...b, date: '2026-02-01', type: 'DEPOSIT', amount: 800, source: 'csv' }])).toBe(false)
  })

  it('#19: kolejny raport bez salda zostawia dotychczasową korektę gotówki', () => {
    const tx = apply([], openingChanges(rep(6, 400), [], true))
    const c = openingChanges(rep(6, undefined, '2026-04-01T12:00:00.000Z'), tx, false)
    expect(c.remove).toEqual([])
    expect(apply(tx, c).find(t => t.source === 'opening' && t.type === 'DEPOSIT')?.amount).toBe(400)
  })
})

describe('uzgodnienie pokazuje gotówkę (#19)', async () => {
  const { reconcile, reconIssues } = await import('../src/model')
  it('papiery zgodne, gotówka o 200 zł mniejsza niż raport – sygnał różnicy', () => {
    const s: Snapshot = { account: A, broker: 'PKO', number: '1', asOf: '2026-03-01T12:00:00.000Z', cash: 400,
      positions: [{ symbol: 'ETFX', name: 'ETFX', quantity: 6, price: 100, currency: 'PLN', value: 600, valueCurrency: 'PLN', cost: null }] }
    const tx = withIds([{ ...b, date: '2026-02-01', type: 'DEPOSIT', amount: 800, source: 'csv' }, { ...b, date: '2026-02-02', type: 'BUY', symbol: 'ETFX', quantity: 6, price: 100, source: 'csv' }])
    const m = { snapshots: [s], reports: [], tx, engine: { label: () => 'PKO' } } as any
    const issues = reconIssues(reconcile(m))
    expect(issues).toEqual([expect.objectContaining({ symbol: null, report: 400, ledger: 200, diff: 200 })])
  })
})

describe('bilans otwarcia: obligacje skarbowe bez kosztu', () => {
  it('koszt 100 zł za sztukę i data zakupu z nazwy serii', () => {
    const s: Snapshot = { account: 'P|1', broker: 'P', number: '1', asOf: '2026-12-15T12:00:00.000Z', positions: [
      { symbol: 'EDO0732', name: 'EDO0732', quantity: 50, price: 134.88, currency: 'PLN', value: 6744, valueCurrency: 'PLN', cost: null }] }
    const manual: Tx = { account: 'P|1', date: '2026-01-10T10:00:00.000Z', type: 'BUY', symbol: 'TOS0728', quantity: 1, price: 100, currency: 'PLN', fee: 0, amount: 0, source: 'manual' }
    const { add } = openingChanges(s, [manual], true)
    const b = add.find(t => t.symbol === 'EDO0732')!
    expect(b.price).toBe(100)
    expect(b.quantity).toBe(50)
    expect(b.date.slice(0, 10)).toBe('2022-07-01')
  })
})
