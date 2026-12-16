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

describe('#67: wykres i suma netto mówią to samo', () => {
  const sum = (c: CashEv[], from = '2026-01-01', to = '2026-12-31') => dividendSummary(c, new Map(), a => a, () => true, from, to)
  const check = (s: ReturnType<typeof sum>) => expect(s.chart + s.others.reduce((x, o) => x + o.amount, 0)).toBeCloseTo(s.net)
  it('100 zł dywidendy i 19 zł podatku bez symbolu: netto 81, wykres 100, różnica nazwana', () => {
    const s = sum([ev('2026-03-01', 'DIVIDEND', 100, 'AAA.PL'), ev('2026-03-01', 'WHT', -19)])
    expect([s.net, s.chart]).toEqual([81, 100])
    expect(s.others).toMatchObject([{ label: 'podatek u źródła bez przypisania do waloru', amount: -19, count: 1 }])
    expect(s.assets[0].net).toBe(100) // podatek nie jest przypisany przypadkowemu walorowi
    check(s)
  })
  it('zwrot podatku, sam podatek w okresie, ujemna korekta i wypłata bez symbolu sumują się do netto', () => {
    const s = sum([ev('2026-02-01', 'DIVIDEND', 200, 'AAA'), ev('2026-02-01', 'WHT', -30, 'AAA'), ev('2026-04-01', 'WHT', 10, 'AAA'), // zwrot części podatku
      ev('2026-05-01', 'WHT', -8, 'BBB'), // sam podatek w okresie
      ev('2026-06-01', 'DIVIDEND', -5, 'CCC'), // ujemna korekta
      ev('2026-07-01', 'DIVIDEND', 40)]) // wypłata bez symbolu
    expect(s.net).toBe(200 - 20 - 8 - 5 + 40)
    expect(s.chart).toBe(180)
    expect(s.others.map(o => [o.amount, o.count])).toEqual([[-13, 2], [40, 1]])
    check(s)
  })
  it('okres bez dodatnich wypłat: wykres 0, zdarzenia opisane; rok z samym podatkiem jest do wyboru', () => {
    const c = [ev('2026-05-01', 'WHT', -8, 'BBB')]
    const s = sum(c)
    expect(s.chart).toBe(0); expect(s.others.length).toBe(1); check(s)
    expect(dividendYears(c, () => true)).toEqual([2026])
  })
  it('ponad sześć walorów: wszystkie dodatnie są podstawą wykresu', () => {
    const s = sum(Array.from({ length: 8 }, (_, i) => ev('2026-03-01', 'DIVIDEND', 10 + i, 'S' + i)))
    expect(s.assets.length).toBe(8); expect(s.chart).toBe(s.net); expect(s.others).toEqual([])
  })
})
