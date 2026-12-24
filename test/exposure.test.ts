import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { closedPositions, currencyExposure } from '../src/core/exposure'
import { classify } from '../src/core/classify'
import type { Account, Tx } from '../src/core/types'

// Dane zmyślone. Kursy USD zapasowe: 4,00 przy zakupie nie są znane z NBP, więc wszystko liczy kurs zapasowy.
const accounts = new Map<string, Account>([['B|1', { key: 'B|1', broker: 'B', number: '1', label: 'B1', wrapper: 'Zwykły' }]])
const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const, account: 'B|1' }
const tx: Tx[] = [
  { ...b, date: '2025-01-03', type: 'BUY', symbol: 'AAA', quantity: 10, price: 100, fee: 5 },
  { ...b, date: '2025-03-03', type: 'SELL', symbol: 'AAA', quantity: 4, price: 120, fee: 5 },
  { ...b, date: '2025-04-03', type: 'DIVIDEND', symbol: 'AAA', amount: 30 },
  { ...b, date: '2025-04-03', type: 'WHT', symbol: 'AAA', amount: -5.7 },
  { ...b, date: '2025-05-03', type: 'BUY', symbol: 'BBB.US', quantity: 2, price: 50, currency: 'USD' },
]
const fx = new FX({ USD: { '2025-05-02': 4 } } as any, { USD: 4.5 })

describe('pozycje zamknięte i waluty', () => {
  const engine = new TaxEngine(tx, accounts, fx, new Map(), [])
  it('zysk zrealizowany po prowizjach, dywidendy osobno, część nadal w portfelu', () => {
    const [c] = closedPositions(engine, () => true, new Set(['B|1§AAA']))
    expect(c.quantity).toBe(4)
    expect(c.revenue).toBe(480)
    expect(c.cost).toBeCloseTo(4 * 100.5 + 5)
    expect(c.income).toBeCloseTo(480 - 407)
    expect(c.dividends).toBeCloseTo(0) // dywidenda wypłacona po sprzedaży 4 szt. należy do 6 szt., które zostały
    expect(c.partial).toBe(true)
  })
  it('ekspozycja i wpływ kursu od zakupu', () => {
    const hs = [{ account: 'B|1', value: 450, exposure: 'USD' }, { account: 'B|1', value: 603, exposure: 'PLN' }] as any
    const { rows, bought } = currencyExposure(engine, hs, [{ currency: 'USD', pln: 45 }], fx, () => true, '2026-01-02')
    const usd = rows.find(r => r.currency === 'USD')!
    expect(usd.value).toBe(495)
    expect(usd.minus10).toBeCloseTo(-49.5)
    // 100 USD kupione po kursie zakupu, dziś 4,5
    expect(bought.find(r => r.currency === 'USD')!.sinceBuy).toBeCloseTo(100 * 4.5 - 100 * fx.rate('USD', '2025-05-03'))
  })
  it('#218: wpływ od zakupu według waluty zakupu – nie zależy od ekspozycji ani od gotówki w tej walucie; filtr rachunku', () => {
    const since = (exposure: string, cash: { currency: string; pln: number }[], keep = (_: string) => true) =>
      currencyExposure(engine, [{ account: 'B|1', value: 450, exposure }] as any, cash, fx, keep, '2026-01-02').bought
    const want = since('USD', [])
    expect(want.map(r => r.currency)).toEqual(['USD'])
    expect(want[0].sinceBuy).toBeCloseTo(100 * 4.5 - 100 * fx.rate('USD', '2025-05-03'))
    expect(since('PLN', [])).toEqual(want) // ekspozycja w innej walucie niż zakup
    expect(since('EUR', [{ currency: 'USD', pln: 45 }])).toEqual(want)
    expect(since('USD', [], () => false)).toEqual([])
  })
  it('rynek i branża', () => {
    expect(classify('PKOBP', 'mBank', 'PLN')).toMatchObject({ market: 'WIG20', sector: 'Banki' })
    expect(classify('SCW.PL', 'XTB', 'PLN')).toMatchObject({ market: 'GPW – poza WIG20', sector: 'Kosmos i obronność' })
    expect(classify('IUSA', 'mBank', 'PLN').market).toBe('S&P 500')
    expect(classify('EDO0732', 'PKO', 'PLN').market).toBe('Obligacje skarbowe PL')
    expect(classify('XYZ.US', 'XTB', 'USD', { 'XYZ.US': { sector: 'Moja' } }).sector).toBe('Moja')
  })
})

describe('zysk zrealizowany w walucie i po kursie z dnia sprzedaży', () => {
  const t2: Tx[] = [
    { ...b, date: '2025-05-05', type: 'BUY', symbol: 'CCC.US', quantity: 10, price: 100, fee: 1, currency: 'USD' },
    { ...b, date: '2025-09-10', type: 'SELL', symbol: 'CCC.US', quantity: 10, price: 120, fee: 1, currency: 'USD' },
  ]
  const fx2 = new FX({ USD: { '2025-05-02': 4, '2025-09-09': 3.6 } } as any, {})
  const [c] = closedPositions(new TaxEngine(t2, accounts, fx2, new Map(), []), () => true, new Set())
  it('w walucie: przychód − koszt − prowizje', () => {
    expect([c.currency, c.incomeCcy]).toEqual(['USD', 198])
    expect(c.incomeAtSaleRate).toBeCloseTo(198 * 3.6)
  })
  it('PIT-38: koszt po kursie zakupu, różnica = wpływ kursu', () => {
    expect(c.income).toBeCloseTo(1200 * 3.6 - 1001 * 4 - 3.6)
    expect(c.income - c.incomeAtSaleRate!).toBeCloseTo(-1001 * 0.4)
    expect(c.detail).toEqual([{ date: '2025-09-10', quantity: 10, incomeCcy: 198, rate: 3.6, income: c.income }])
  })
})

describe('dywidendy w pozycji zamkniętej tylko za sprzedane sztuki', () => {
  const t3: Tx[] = [
    { ...b, date: '2025-01-03', type: 'BUY', symbol: 'DDD', quantity: 10, price: 100 },
    { ...b, date: '2025-02-03', type: 'DIVIDEND', symbol: 'DDD', amount: 30 },
    { ...b, date: '2025-03-03', type: 'SELL', symbol: 'DDD', quantity: 4, price: 120 },
    { ...b, date: '2025-04-03', type: 'DIVIDEND', symbol: 'DDD', amount: 18 },
    { ...b, date: '2025-05-03', type: 'BUY', symbol: 'DDD', quantity: 6, price: 110 },
    { ...b, date: '2025-06-03', type: 'DIVIDEND', symbol: 'DDD', amount: 24 },
  ]
  const closed = (extra: Tx[] = []) => closedPositions(new TaxEngine([...t3, ...extra], accounts, fx, new Map(), []), () => true, new Set(['B|1§DDD']))[0]
  it('sprzedano 4 z 10: 40% wypłaty sprzed sprzedaży, nic z późniejszych', () => {
    expect(closed().dividends).toBeCloseTo(12)
  })
  it('kolejna sprzedaż zabiera najstarsze sztuki (FIFO) razem z ich udziałem we wcześniejszych wypłatach', () => {
    // sprzedaż 6 szt. z pierwszej partii: cała pierwsza wypłata (10/10), cała druga (6/6), połowa trzeciej (6/12)
    expect(closed([{ ...b, date: '2025-07-03', type: 'SELL', symbol: 'DDD', quantity: 6, price: 130 }]).dividends).toBeCloseTo(30 + 18 + 12)
  })
  it('podział akcji po wypłacie nie zmienia udziału', () => {
    expect(closed([{ ...b, date: '2025-06-10', type: 'SPLIT', symbol: 'DDD', quantity: 10 }]).dividends).toBeCloseTo(12)
  })
})
