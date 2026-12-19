import { describe, expect, it } from 'vitest'
import { buildManualReport, snapshotPrices, type ManualRow } from '../src/core/manualReport'
import { amountPriceSuspects } from '../src/core/identity'
import { settled, capitalOf, confirmCapital, type CapitalFlows } from '../src/core/capital'
import { reportHoldings } from '../src/core/reports'
import { performance } from '../src/core/performance'
import { confirmedSeries, periodGain, valueSeries } from '../src/core/history'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Tx } from '../src/core/types'

// Przykłady z ponownego przeglądu audytora 18.12 (dane fikcyjne).
const acc = (key: string): Account => ({ key, broker: key.split('|')[0], number: '1', label: key, wrapper: 'Zwykły', manual: true, currency: 'PLN' })
const fx = new FX({}, {})
const row = (p: Partial<ManualRow>): ManualRow => ({ kind: 'units', symbol: 'X', name: 'X', quantity: 1, price: 100, currency: 'PLN', cost: null, ...p })

describe('#106: kwota aktywa nie staje się ceną papieru', () => {
  const B = acc('B|1')
  // stary zapis: aktywo kwotowe pod symbolem z nazwy (dane sprzed #106 B)
  const s = buildManualReport(B, '2026-12-18', [row({ kind: 'amount', symbol: 'ABC', name: 'ABC', price: 5000 })], null, undefined, '2026-12-18')
  it('zapis stanu z aktywem kwotowym (pusty symbol albo jawny) nie daje wpisu do tabeli cen', () => {
    expect(s.positions[0].symbol).toBe('ABC')
    const fresh = buildManualReport(B, '2026-12-18', [row({ kind: 'amount', symbol: '', name: 'ABC', price: 5000 })], null, undefined, '2026-12-18')
    // #106 B: nowe aktywo ma własny identyfikator – jego kwota może być ceną, bo żaden papier nie nosi tego symbolu
    expect(fresh.positions[0].symbol).toMatch(/^@/); expect(snapshotPrices(fresh)).toEqual([{ symbol: fresh.positions[0].symbol, price: 5000, currency: 'PLN' }])
    expect(snapshotPrices(s)).toEqual([])
    const named = buildManualReport(B, '2026-12-18', [row({ kind: 'amount', symbol: 'abc', name: 'Lokata', price: 5000 }), row({ symbol: 'XYZ', quantity: 2, price: 10 })], null, undefined, '2026-12-18')
    expect(snapshotPrices(named)).toEqual([{ symbol: 'XYZ', price: 10, currency: 'PLN' }])
  })
  it('A: 2 × 100 zł, B: 5 000 zł kwotą – razem 5 200 zł, ABC na A nadal po 100 zł', () => {
    const tx: Tx[] = [{ account: 'A|1', date: '2026-12-01', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 200, source: 'manual' },
      { account: 'A|1', date: '2026-12-02', type: 'BUY', symbol: 'ABC', quantity: 2, price: 100, currency: 'PLN', fee: 0, amount: 0, source: 'manual' }]
    const prices = new Map([['ABC', { symbol: 'ABC', price: 100, currency: 'PLN', asOf: '2026-12-17', source: 'ręcznie' }]])
    const engine = new TaxEngine(tx, new Map([['A|1', acc('A|1')], ['B|1', B]]), fx, prices, [])
    const holdings = [...engine.holdings('2026-12-18'), ...reportHoldings(s, engine, fx, prices)]
    expect(holdings.map(h => [h.account, h.value])).toEqual([['A|1', 200], ['B|1', 5000]])
    expect(performance(engine, tx, holdings, fx, () => true, '2026-12-18', [s]).endValue).toBe(5200)
  })
  it('stare dane: cena równa kwocie aktywa, wyceniająca sztuki na innym rachunku, trafia do sprawdzenia; poprawiona – znika', () => {
    const bad = [{ symbol: 'ABC', price: 5000, currency: 'PLN', asOf: s.asOf, source: 'ręcznie' }]
    const units = [{ account: 'A|1', symbol: 'ABC' }]
    expect(amountPriceSuspects(bad, [s], units)).toEqual([{ symbol: 'ABC', price: 5000, currency: 'PLN', asOf: s.asOf, from: 'B|1', used: ['A|1'] }])
    expect(amountPriceSuspects(bad, [s], [])).toEqual([]) // nikt nie trzyma sztuk – cena niczego nie psuje
    expect(amountPriceSuspects([{ ...bad[0], price: 100, asOf: '2026-12-18T12:00:00.000Z' }], [s], units)).toEqual([])
    expect(amountPriceSuspects([{ ...bad[0], source: 'GPW' }], [s], units)).toEqual([]) // cena z notowań nie jest podejrzana
  })
})

describe('#68: wykres wycenia partię ceną jej rachunku', () => {
  const b = { currency: 'PLN', fee: 0, amount: 0, source: 'opening' as const, type: 'BUY' as const, quantity: 1 }
  const tx = (order: string[]): Tx[] => order.map(k => k === 'A' ? { ...b, account: 'A|1', date: '2026-12-01', symbol: 'ABC', price: 100 } : k === 'B' ? { ...b, account: 'B|1', date: '2026-12-01', symbol: 'ABC', price: 200 } : { ...b, account: 'A|1', date: '2026-12-01', symbol: 'AAA.PL', price: 10 })
  const pins: Record<string, number> = { 'A|1§ABC': 100, 'B|1§ABC': 200, 'A|1§AAA.PL': 10 }
  const priceAt = (pinned: Record<string, number>) => (s: string, _d: string, account?: string) => { const v = pinned[`${account}§${s}`]; return v === undefined ? null : { value: v, currency: 'PLN' } }
  const end = (order: string[], keep: (a: string) => boolean, pinned = pins) => valueSeries(tx(order), keep, priceAt(pinned), fx, ['2026-12-02', '2026-12-18'], true).points.at(-1)!
  it('A = 110, B = 200, A+B = 310 zł – także po odwróceniu kolejności', () => {
    for (const order of [['A', 'B', 'N'], ['N', 'B', 'A']]) {
      expect(end(order, a => a === 'A|1').value).toBe(110)
      expect(end(order, a => a === 'B|1').value).toBe(200)
      expect(end(order, () => true).value).toBe(310)
    }
  })
  it('po odpięciu ceny B: pozycja B po koszcie i oznaczona jako szacunek, A bez zmian', () => {
    const p = end(['A', 'B', 'N'], () => true, { 'A|1§ABC': 100, 'A|1§AAA.PL': 10 })
    expect(p.value).toBe(310); expect(p.atCost).toBe(200)
  })
})

describe('#93: wpłata nowsza niż ostatnia wycena nie tworzy straty', () => {
  const A = acc('A|1')
  const engine = new TaxEngine([], new Map([[A.key, A]]), fx, new Map(), [])
  const state = (day: string, cash: number) => buildManualReport(A, day, [], cash, undefined, '2026-12-18')
  // wpisy z potwierdzoną kompletnością do dnia wyceny (#93 etap 2)
  const run = (snap: ReturnType<typeof state>, capital: CapitalFlows) => performance(engine, [], reportHoldings(snap, engine, fx), fx, () => true, '2026-12-18', [snap], capital,
    Object.fromEntries(Object.entries(capital).map(([a, e]) => [a, confirmCapital(e, snap.asOf.slice(0, 10), '2026-12-18T00:00:00Z')])))
  const E = (when: string, amount: number) => ({ mode: 'day' as const, when, amount })
  it('stan 1 000 zł z 1.12, wpłata 1 000 zł z 1.02: wynik 0', () => {
    const p = run(state('2026-12-01', 1000), { [A.key]: [E('2026-02-01', 1000)] })
    expect([p.endValue, p.result, p.pendingCapital]).toEqual([1000, 0, []])
  })
  it('dopisana wpłata 500 zł z 10.12 bez nowego stanu: nadal 1 000 zł i wynik 0 (nie −500), wpis czeka', () => {
    const p = run(state('2026-12-01', 1000), { [A.key]: [E('2026-02-01', 1000), E('2026-12-10', 500)] })
    expect([p.endValue, p.result, p.netInvested]).toEqual([1000, 0, 1000])
    expect(p.resultPct).toBe(0)
    expect(p.pendingCapital).toEqual([{ account: A.key, date: '2026-12-10', amount: 500, asOf: '2026-12-01' }])
  })
  it('po nowym stanie 1 500 zł z 11.12 wpłata wchodzi do kapitału: wynik 0', () => {
    const p = run(state('2026-12-11', 1500), { [A.key]: [E('2026-02-01', 1000), E('2026-12-10', 500)] })
    expect([p.endValue, p.result, p.netInvested, p.pendingCapital.length]).toEqual([1500, 0, 1500, 0])
  })
  it('wypłata po wycenie nie tworzy zysku; operacja w dniu raportu jest objęta saldem', () => {
    const out = run(state('2026-12-01', 1000), { [A.key]: [E('2026-02-01', 1000), E('2026-12-10', -300)] })
    expect([out.result, out.pendingCapital.length]).toEqual([0, 1])
    const same = run(state('2026-12-01', 1500), { [A.key]: [E('2026-02-01', 1000), E('2026-12-01', 500)] })
    expect([same.result, same.pendingCapital.length]).toEqual([0, 0])
  })
  it('seria: wartość nie skacze 1 500 → 1 000, wynik okresu 0', () => {
    const c = settled(capitalOf([E('2026-02-01', 1000), E('2026-12-10', 500)])!, '2026-12-01T23:59:59')
    expect(c.flows).toEqual([{ date: '2026-02-01', amount: 1000 }]); expect(c.net).toBe(1000)
    const dates = ['2026-11-30', '2026-12-05', '2026-12-10', '2026-12-17', '2026-12-18']
    const pts = confirmedSeries([{ points: [{ date: '2026-12-01', value: 1000 }, { date: '2026-12-18', value: 1000 }], flows: c.flows }], dates)
    expect(pts.map(p => p.value)).toEqual([1000, 1000, 1000, 1000, 1000])
    expect(periodGain(pts)).toBe(0)
  })
})
