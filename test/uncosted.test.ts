/** Audyt #160 i #161: sprzedaż bez zakupu w historii (koszt nieznany) oraz znany koszt pozycji bez ceny. Dane fikcyjne, wszystko w PLN. */
import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { performance } from '../src/core/performance'
import type { Account, Tx } from '../src/core/types'

const acc = (key: string, wrapper: Account['wrapper'] = 'Zwykły'): Account => ({ key, broker: key.split('|')[0], number: key, label: key, wrapper })
const accounts = new Map([acc('Test|1'), acc('Inny|2')].map(a => [a.key, a]))
const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const fx = new FX({}, {})
const today = '2026-12-20'
const run = (tx: Tx[], prices = new Map<string, any>()) => {
  const engine = new TaxEngine(tx, accounts, fx, prices, [])
  const holdings = engine.holdings(today)
  return { engine, holdings, perf: (keep: (a: string) => boolean = () => true) => performance(engine, tx, holdings, fx, keep, today) }
}
const deposit: Tx = { ...b, account: 'Test|1', date: '2026-03-01', type: 'DEPOSIT', amount: 1000 }
const sell = (quantity = 2): Tx => ({ ...b, account: 'Test|1', date: '2026-03-03', type: 'SELL', symbol: 'ABC', quantity, price: 150 })
const buy = (quantity: number, price: number, account = 'Test|1', date = '2026-03-02'): Tx => ({ ...b, account, date, type: 'BUY', symbol: 'ABC', quantity, price })

describe('#160: sprzedaż bez historii zakupu', () => {
  it('przykład audytora: brak całej partii – sprzedaż niesie brakującą ilość i przychód z niej; rok, broker, wynik i stopa są oznaczone jako niepełne', () => {
    const { engine, perf } = run([deposit, sell()])
    expect(engine.sales).toMatchObject([{ symbol: 'ABC', quantity: 2, revenue: 300, cost: 0, income: 300, missing: 2, missingRevenue: 300 }])
    const p = engine.pit38(2026)
    expect([p.revenue, p.cost, p.income, p.taxTotal, p.uncosted, p.uncostedRevenue]).toEqual([300, 0, 300, 57, 1, 300])
    expect(engine.byBroker(2026)).toMatchObject([{ broker: 'Test', revenue: 300, uncosted: 1 }])
    const r = perf()
    expect([r.cashValue, r.result, r.uncosted, r.uncostedRevenue]).toEqual([1300, 300, 1, 300])
    expect(r.resultPct).toBeNull(); expect(r.xirr).toBeNull()
    // rok bez takiej sprzedaży pozostaje pełny
    expect(engine.pit38(2025).uncosted).toBe(0)
  })
  it('brak części partii: zakup 1 szt., sprzedaż 2 – brakuje 1 szt., znany koszt pierwszej zostaje', () => {
    const { engine } = run([deposit, buy(1, 100), sell()])
    expect(engine.sales).toMatchObject([{ cost: 100, income: 200, missing: 1, missingRevenue: 150 }])
    expect(engine.pit38(2026)).toMatchObject({ uncosted: 1, uncostedRevenue: 150 })
  })
  it('uzupełnienie wcześniejszego zakupu 2 × 100: koszt 200, wynik sprzedaży 100, bez ostrzeżenia; wynik i stopa wracają', () => {
    const { engine, perf } = run([deposit, buy(2, 100), sell()])
    expect(engine.sales[0].missing).toBeUndefined()
    expect(engine.sales).toMatchObject([{ cost: 200, income: 100 }])
    expect(engine.pit38(2026)).toMatchObject({ cost: 200, income: 100, taxTotal: 19, uncosted: 0, uncostedRevenue: 0 })
    expect(engine.warnings).toEqual([])
    const r = perf()
    expect([r.result, r.uncosted]).toEqual([100, 0])
    expect(r.resultPct).toBeCloseTo(10); expect(r.xirr).not.toBeNull()
  })
  it('zakup na innym, niezależnym rachunku nie uzupełnia kosztu; wynik tamtego rachunku pozostaje pełny', () => {
    const other: Tx = { ...b, account: 'Inny|2', date: '2026-03-01', type: 'DEPOSIT', amount: 500 }
    const { engine, perf } = run([deposit, other, buy(2, 100, 'Inny|2'), sell()], new Map([['ABC', { symbol: 'ABC', price: 100, currency: 'PLN', asOf: today, source: 't' }]]))
    expect(engine.sales).toMatchObject([{ account: 'Test|1', missing: 2 }])
    expect(perf(a => a === 'Test|1').uncosted).toBe(1)
    const o = perf(a => a === 'Inny|2')
    expect([o.uncosted, o.result]).toEqual([0, 0]); expect(o.xirr).not.toBeNull()
    expect(engine.byBroker(2026).map(x => [x.broker, x.uncosted])).toEqual([['Test', 1]])
  })
  it('jawny, udokumentowany koszt zero (zakup z ceną 0) to znany koszt, nie brak partii', () => {
    const { engine, perf } = run([deposit, buy(2, 0), sell()])
    expect(engine.sales[0].missing).toBeUndefined()
    expect(engine.sales).toMatchObject([{ cost: 0, income: 300 }])
    expect(engine.pit38(2026)).toMatchObject({ income: 300, uncosted: 0 })
    expect(perf().uncosted).toBe(0); expect(perf().xirr).not.toBeNull()
  })
  it('sprzedaż bez zakupu w poprzednim roku: tamten rok niepełny (także strata do przeniesienia), bieżący bez oznaczenia', () => {
    const old: Tx = { ...b, account: 'Test|1', date: '2025-05-05', type: 'SELL', symbol: 'ABC', quantity: 1, price: 50, fee: 80 }
    const { engine } = run([{ ...deposit, date: '2025-01-01' }, old, buy(1, 100), sell(1)])
    expect(engine.pit38(2025)).toMatchObject({ income: -30, lossToCarry: 30, uncosted: 1, uncostedRevenue: 50 })
    expect(engine.pit38(2026)).toMatchObject({ income: 50, uncosted: 0 })
  })
})

describe('#161: znany koszt pozycji bez ceny', () => {
  it('przykład audytora: wpłata 1000, zakup 1 ABC za 200, brak ceny – koszt 200 znany, brak ceny nie trafia do „różnic kursowych i innych”', () => {
    const { perf, holdings } = run([deposit, buy(1, 200)])
    expect(holdings).toMatchObject([{ symbol: 'ABC', cost: 200, value: null }])
    const r = perf()
    expect([r.incomplete, r.unpricedCost, r.cashValue]).toEqual([1, 200, 800])
    expect(r.parts.unrealized).toBe(0)
    expect(r.parts.other).toBeCloseTo(0)
  })
  it('wariant kontrolny z ceną 200: wynik 0, nic nieznanego', () => {
    const { perf } = run([deposit, buy(1, 200)], new Map([['ABC', { symbol: 'ABC', price: 200, currency: 'PLN', asOf: today, source: 't' }]]))
    const r = perf()
    expect([r.incomplete, r.unpricedCost, r.result, r.endValue]).toEqual([0, 0, 0, 1000])
    expect(r.parts.other).toBeCloseTo(0)
  })
  it('wiele pozycji: jedna z ceną (zysk 50), druga bez – znany składnik zostaje, koszt nieznanej osobno', () => {
    const tx: Tx[] = [deposit, buy(1, 200), { ...b, account: 'Test|1', date: '2026-03-02', type: 'BUY', symbol: 'XYZ', quantity: 1, price: 100 }]
    const { perf } = run(tx, new Map([['XYZ', { symbol: 'XYZ', price: 150, currency: 'PLN', asOf: today, source: 't' }]]))
    const r = perf()
    expect([r.incomplete, r.unpricedCost, r.parts.unrealized]).toEqual([1, 200, 50])
    expect(r.parts.other).toBeCloseTo(0)
  })
})
