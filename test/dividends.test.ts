import { describe, expect, it } from 'vitest'
import { dividendSummary, dividendYears } from '../src/core/dividends'
import type { CashEv } from '../src/core/tax'

const ev = (date: string, type: CashEv['type'], pln: number, symbol?: string, account = 'A'): CashEv =>
  ({ year: +date.slice(0, 4), date, account, wrapper: 'Zwykły', type, symbol, amount: pln, currency: 'PLN', pln })
const cash = [
  ev('2024-05-10', 'DIVIDEND', 100, 'AAA'), ev('2024-05-10', 'WHT', -15, 'AAA'),
  ev('2025-06-01', 'DIVIDEND', 50, 'BBB'), ev('2025-07-01', 'DIVIDEND', 30, 'AAA', 'B'),
  ev('2025-07-02', 'DEPOSIT', 1000), ev('2025-08-01', 'WHT', -5),
]
const names = new Map([['AAA', 'Spółka A']])

describe('dywidendy', () => {
  it('sumuje brutto, podatek i netto per walor i rok', () => {
    const s = dividendSummary(cash, names, a => a, () => true)
    expect(s.gross).toBe(180); expect(s.wht).toBe(20); expect(s.net).toBe(160)
    expect(s.assets.map(a => [a.name, a.net, a.payments])).toEqual([['Spółka A', 115, 2], ['BBB', 50, 1]])
    expect(s.assets[0].accounts).toEqual(['A', 'B'])
    expect(s.years.map(y => [y.year, y.net])).toEqual([[2024, 85], [2025, 75]])
  })
  it('filtruje okres i rachunki', () => {
    const s = dividendSummary(cash, names, a => a, a => a === 'A', '2025-01-01', '2025-12-31')
    expect(s.assets.map(a => a.symbol)).toEqual(['BBB'])
    expect(s.net).toBe(45)
    expect(dividendYears(cash, () => true)).toEqual([2025, 2024])
  })
})
