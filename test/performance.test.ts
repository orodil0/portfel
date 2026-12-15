import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { performance, xirr } from '../src/core/performance'
import type { Account, Tx } from '../src/core/types'

// Dane zmyślone, wszystko w PLN.
const acc = (key: string, wrapper: Account['wrapper']): Account => ({ key, broker: 'B', number: key, label: key, wrapper })
const accounts = new Map([acc('B|1', 'Zwykły'), acc('B|2', 'IKE')].map(a => [a.key, a]))
const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const tx: Tx[] = [
  { ...b, account: 'B|1', date: '2025-01-02', type: 'DEPOSIT', amount: 10000 },
  { ...b, account: 'B|1', date: '2025-01-03', type: 'BUY', symbol: 'AAA', quantity: 100, price: 50, fee: 10 },
  { ...b, account: 'B|1', date: '2025-06-03', type: 'SELL', symbol: 'AAA', quantity: 50, price: 60, fee: 10 },
  { ...b, account: 'B|1', date: '2025-07-01', type: 'DIVIDEND', symbol: 'AAA', amount: 100 },
  { ...b, account: 'B|1', date: '2025-07-01', type: 'WHT', symbol: 'AAA', amount: -19 },
  { ...b, account: 'B|1', date: '2025-08-01', type: 'FEE', amount: -5 },
  { ...b, account: 'B|1', date: '2025-09-01', type: 'TRANSFER', amount: -1000 },
  { ...b, account: 'B|2', date: '2025-09-01', type: 'TRANSFER', amount: 1000 },
  { ...b, account: 'B|1', date: '2025-10-01', type: 'WITHDRAWAL', amount: -2000 },
]
const fx = new FX({}, {})
const prices = new Map([['AAA', { symbol: 'AAA', price: 70, currency: 'PLN', asOf: '2026-01-02', source: 't' }]])
const engine = new TaxEngine(tx, accounts, fx, prices, [])
const holdings = engine.holdings('2026-01-02')

describe('wynik portfela', () => {
  it('XIRR: 100 → 110 po roku = 10%', () => {
    expect(xirr([{ date: '2025-01-01', amount: -100 }, { date: '2026-01-01', amount: 110 }])).toBeCloseTo(0.0999, 3)
  })
  it('wpłaty nie są zyskiem, składniki sumują się do wyniku', () => {
    const p = performance(engine, tx, holdings, fx, () => true, '2026-01-02')
    expect(p.netInvested).toBe(8000)
    // gotówka: 10000 − 5010 + 2990 + 100 − 19 − 5 − 1000 + 1000 − 2000 = 6056; akcje 50 × 70 = 3500
    expect(p.endValue).toBeCloseTo(9556)
    expect(p.result).toBeCloseTo(1556)
    expect(p.parts.realized).toBeCloseTo(2990 - 2505)
    expect(p.parts.unrealized).toBeCloseTo(3500 - 2505)
    expect(p.parts.other).toBeCloseTo(0)
    expect(p.xirr).toBeGreaterThan(0.15)
  })
  it('przelew między rachunkami jest neutralny dla całości, ale jest wpłatą dla jednego rachunku', () => {
    const ike = performance(engine, tx, holdings, fx, a => a === 'B|2', '2026-01-02')
    expect(ike.netInvested).toBe(1000)
    expect(ike.result).toBeCloseTo(0)
  })
})
