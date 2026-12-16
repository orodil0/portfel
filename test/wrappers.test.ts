import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { asTaxable, contributions, limitFor, savings } from '../src/core/wrappers'
import type { Account, Tx } from '../src/core/types'

// Dane zmyślone. Wszystko w PLN, więc kurs = 1.
const acc = (key: string, wrapper: Account['wrapper']): Account => ({ key, broker: key.split('|')[0], number: key.split('|')[1], label: key, wrapper })
const accounts = new Map([acc('B|1', 'Zwykły'), acc('B|2', 'IKE'), acc('B|3', 'IKZE')].map(a => [a.key, a]))
const base = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const tx: Tx[] = [
  { ...base, account: 'B|2', date: '2026-01-10', type: 'DEPOSIT', amount: 20000 },
  { ...base, account: 'B|2', date: '2026-02-01', type: 'DEPOSIT', amount: 10000 },
  { ...base, account: 'B|3', date: '2026-03-01', type: 'DEPOSIT', amount: 10000 },
  { ...base, account: 'B|2', date: '2026-03-02', type: 'BUY', symbol: 'AAA', quantity: 100, price: 100 },
  { ...base, account: 'B|2', date: '2026-06-02', type: 'SELL', symbol: 'AAA', quantity: 50, price: 140 },
  { ...base, account: 'B|2', date: '2026-07-01', type: 'DIVIDEND', symbol: 'AAA', amount: 300 },
  { ...base, account: 'B|1', date: '2026-04-01', type: 'BUY', symbol: 'BBB', quantity: 10, price: 100 },
  { ...base, account: 'B|1', date: '2026-05-01', type: 'SELL', symbol: 'BBB', quantity: 10, price: 150 },
]
const fx = new FX({}, {})
const prices = new Map([['AAA', { symbol: 'AAA', price: 160, currency: 'PLN', asOf: '2026-12-15', source: 'test' }]])
const real = new TaxEngine(tx, accounts, fx, prices, [])
const hypo = new TaxEngine(tx, asTaxable(accounts), fx, prices, [])

describe('opakowania', () => {
  it('limity wg roku i JDG', () => {
    expect(limitFor('IKE', 2027, false)).toBe(30099)
    expect(limitFor('IKZE', 2027, true)).toBe(18059.4)
    expect(limitFor('OKI', 2027, false)).toBeNull()
  })
  it('liczy wpłaty i przekroczenie limitu', () => {
    const r = contributions(real, 2026, false)
    const ike = r.find(x => x.wrapper === 'IKE')!
    expect(ike.paid).toBe(30000)
    expect(ike.over).toBe(30000 - 28260)
    expect(r.find(x => x.wrapper === 'IKZE')!.left).toBe(1304)
  })
  it('wylicza oszczędność względem zwykłego rachunku', () => {
    const h = real.holdings('2026-12-15')
    const s = savings(real, hypo, 0.32, h)
    // sprzedaż na IKE: dochód 2000 → 380 zł; dywidenda PL 300 → 57 zł
    expect(s.years[0]).toMatchObject({ year: 2026, sales: 380, income: 57, ikzeRefund: 3200 })
    // 50 szt. AAA na IKE: zysk 50*(160-100)=3000 → 570 zł
    expect(s.unrealized).toBeCloseTo(570)
    expect(s.net).toBeCloseTo(380 + 57 + 3200 + 570)
  })
})

import { allocate, okiKind, okiTax, simulate } from '../src/core/wrappers'
describe('kalkulator opakowań', () => {
  const base = { amount: 30099, yearly: 30099, years: 20, ret: 0.06, div: 0, pitRate: 0.19, okiQualified: true, exitTaxNow: 0 }
  it('IKE vs zwykły: ok. 108,6 tys. zł różnicy przy 6% przez 20 lat', () => {
    const r = Object.fromEntries(simulate(base).map(x => [x.wrapper, x.net]))
    expect(r['IKE'] - r['Zwykły']).toBeCloseTo(108616, -1)
  })
  it('globalny ETF w OKI wypada gorzej niż na zwykłym rachunku', () => {
    const r = Object.fromEntries(simulate({ ...base, amount: 10000, yearly: 0, okiQualified: false }).map(x => [x.wrapper, x.net]))
    expect(r['OKI']).toBeLessThan(r['Zwykły'])
  })
  it('kwalifikacja do OKI i podatek od nadwyżki', () => {
    expect(okiKind({ assetClass: 'Akcje', region: 'Polska', exposure: 'PLN' })).toBe('inwestycyjne')
    expect(okiKind({ assetClass: 'ETF', region: 'USA', exposure: 'USD' })).toBe('niekwalifikowane')
    expect(okiKind({ assetClass: 'Obligacje skarbowe PL', region: 'Polska', exposure: 'PLN' })).toBe('bezpieczne')
    expect(okiTax({ inwestycyjne: 90000, bezpieczne: 30000, niekwalifikowane: 0 }).base).toBe(20000)
    expect(okiTax({ inwestycyjne: 50000, bezpieczne: 0, niekwalifikowane: 10000 }).base).toBe(10000)
  })
  it('kolejność wpłat IKZE → IKE → OKI → zwykły', () => {
    const a = allocate(100000, 2027, true, {}, 0.3, 0)
    expect(a.map(x => x.wrapper)).toEqual(['IKZE', 'IKE', 'OKI', 'Zwykły'])
    expect(a[0].amount).toBeCloseTo(18059.4)
    expect(a[2].amount).toBeCloseTo((100000 - 18059.4 - 30099) * 0.3)
  })
})

describe('wpłaty wpisane ręcznie', () => {
  it('zastępują wpłaty z historii w danym roku (limit i zwrot IKZE)', () => {
    const r = contributions(real, 2026, false, { 'IKE|2026': 5000 })
    const ike = r.find(x => x.wrapper === 'IKE')!
    expect(ike.paid).toBe(5000); expect(ike.imported).toBe(30000); expect(ike.manual).toBe(5000); expect(ike.over).toBe(0)
    const s = savings(real, hypo, 0.32, real.holdings('2026-12-15'), { 'IKZE|2026': 5000, 'IKZE|2025': 1000 })
    expect(s.years.find(y => y.year === 2026)!.ikzeRefund).toBeCloseTo(1600)
    expect(s.years.find(y => y.year === 2025)!.ikzeRefund).toBeCloseTo(320)
  })
  it('bilans otwarcia nie jest wpłatą', () => {
    const t2: Tx[] = [...tx, { ...base, account: 'B|2', date: '2026-08-01', type: 'DEPOSIT', amount: 999, source: 'opening' }]
    const e = new TaxEngine(t2, accounts, fx, prices, [])
    expect(contributions(e, 2026, false).find(x => x.wrapper === 'IKE')!.paid).toBe(30000)
  })
})

describe('#59: zwolnienie OKI – część bezpieczna do 25 tys. zł, łącznie do 100 tys. zł', () => {
  it('podstawa dla S/I = 25/0, 30/0, 30/50, 30/90, 0/110 tys. zł: 0, 5, 5, 20, 10 tys. zł', () => {
    const base = (s: number, i: number, n = 0) => okiTax({ bezpieczne: s * 1000, inwestycyjne: i * 1000, niekwalifikowane: n * 1000 }).base
    expect([base(25, 0), base(30, 0), base(30, 50), base(30, 90), base(0, 110)]).toEqual([0, 5000, 5000, 20000, 10000])
    expect(base(10, 95)).toBe(5000) // niewykorzystana część bezpieczna powiększa miejsce dla inwestycyjnej
    expect(base(30, 50, 7)).toBe(12000) // część bez zwolnienia w całości
    expect(okiTax({ bezpieczne: 30000, inwestycyjne: 0, niekwalifikowane: 0 }).tax).toBeCloseTo(42.5)
  })
})

describe('#60: zwrot z IKZE tylko od wpłat do limitu', () => {
  const real = new TaxEngine(tx, accounts, new FX({}, {}), new Map(), []), hypo = new TaxEngine(tx, asTaxable(accounts), new FX({}, {}), new Map(), [])
  const refund = (paid: number, jdg: boolean) => savings(real, hypo, 0.19, [], { 'IKZE|2026': paid }, jdg).years.find(y => y.year === 2026)!
  it('20 000 zł w 2026 przy 19%: najwyżej 2 147,76 zł, a z limitem dla działalności 3 221,64 zł', () => {
    expect(refund(20000, false).ikzeRefund).toBeCloseTo(2147.76)
    expect(refund(20000, true).ikzeRefund).toBeCloseTo(3221.64)
    expect(refund(20000, false)).toMatchObject({ ikzePaid: 20000, ikzeDeductible: 11304 }) // wpis zostaje, ograniczona jest podstawa
    expect(contributions(real, 2026, false, { 'IKZE|2026': 20000 }).find(r => r.wrapper === 'IKZE')!.over).toBeCloseTo(8696)
  })
  it('próg ±0,01 zł', () => {
    expect(refund(11303.99, false).ikzeDeductible).toBe(11303.99)
    expect(refund(11304, false).ikzeDeductible).toBe(11304)
    expect(refund(11304.01, false).ikzeDeductible).toBe(11304)
  })
  it('wpłaty z historii bez wpisu ręcznego: 10 000 zł, bez podwojenia', () => {
    expect(savings(real, hypo, 0.19, [], {}, false).years.find(y => y.year === 2026)!.ikzeRefund).toBeCloseTo(1900)
  })
})
