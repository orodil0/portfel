import { describe, expect, it } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Tx } from '../src/core/types'

// #165: silnik symulacji odrzuca błędną ilość i cenę zamiast zwracać kwoty. Dane fikcyjne.
const accounts = new Map<string, Account>([['A|1', { key: 'A|1', broker: 'A', number: '1', label: 'A', wrapper: 'Zwykły' }]])
const buy: Tx = { account: 'A|1', date: '2026-01-02', type: 'BUY', symbol: 'ABC', quantity: 1, price: 200, currency: 'PLN', fee: 0, amount: 0, source: 'manual' }
const eng = () => new TaxEngine([buy], accounts, new FX({}, {}), new Map(), [])

describe('simulateSale: walidacja wejścia (#165)', () => {
  it('cena ujemna, nieskończona i NaN oraz ilość ≤ 0 lub nieskończona dają RangeError', () => {
    for (const [q, p] of [[1, -10], [1, Infinity], [1, NaN], [0, 150], [-1, 150], [Infinity, 150], [NaN, 150]])
      expect(() => eng().simulateSale('A|1', 'ABC', q, p, 'PLN'), `${q} × ${p}`).toThrow(RangeError)
  })
  it('1 × 150 daje −50 zł, a cena 0 jest dozwolona (strata równa kosztowi)', () => {
    expect(eng().simulateSale('A|1', 'ABC', 1, 150, 'PLN').gain).toBeCloseTo(-50)
    expect(eng().simulateSale('A|1', 'ABC', 1, 0, 'PLN').gain).toBeCloseTo(-200)
  })
})
