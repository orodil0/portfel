import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { performance } from '../src/core/performance'
import { reportHoldings } from '../src/core/reports'
import { assets, scopeKeep, scopeOptions } from '../src/core/view'
import type { Account, Snapshot, Tx } from '../src/core/types'

// Dane zmyślone.
const acc = (key: string, broker: string, wrapper: Account['wrapper'] = 'Zwykły'): Account => ({ key, broker, number: key, label: key, wrapper })
const accounts = new Map([acc('X|1', 'X'), acc('X|2', 'X'), acc('P|9', 'P', 'IKE')].map(a => [a.key, a]))
const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const tx: Tx[] = [
  { ...b, account: 'X|1', date: '2025-01-02', type: 'DEPOSIT', amount: 1000 },
  { ...b, account: 'X|1', date: '2025-01-03', type: 'BUY', symbol: 'AAA', quantity: 10, price: 50 },
  { ...b, account: 'X|2', date: '2025-01-02', type: 'DEPOSIT', amount: 300 },
]
const fx = new FX({}, {})
const prices = new Map([['AAA', { symbol: 'AAA', price: 60, currency: 'PLN', asOf: '2026-01-02', source: 't' }]])
const engine = new TaxEngine(tx, accounts, fx, prices, [])
const report: Snapshot = { account: 'P|9', broker: 'P', number: '9', asOf: '2026-01-02', cash: 50, positions: [
  { symbol: 'EDO0130', name: 'EDO0130', quantity: 10, price: 105, currency: 'PLN', value: 1050, valueCurrency: 'PLN', cost: null, category: 'Obligacje skarbowe' },
  { symbol: 'TOS0128', name: 'TOS0128', quantity: 5, price: 102, currency: 'PLN', value: 510, valueCurrency: 'PLN', cost: null },
  { symbol: 'ETFX', name: 'ETFX', quantity: 2, price: 100, currency: 'PLN', value: 200, valueCurrency: 'PLN', cost: 150 },
] }
const holdings = [...engine.holdings('2026-01-02'), ...reportHoldings(report, engine, fx)]

describe('widok portfela', () => {
  it('zakres: suma, broker, rachunek', () => {
    expect(scopeOptions(accounts.values()).map(o => o.value)).toEqual(['*', 'b:X', 'X|1', 'X|2', 'P|9'])
    const k = scopeKeep('b:X', accounts)
    expect([k('X|1'), k('X|2'), k('P|9')]).toEqual([true, true, false])
    expect(scopeKeep('P|9', accounts)('X|1')).toBe(false)
  })
  it('pozycje z raportu: wartość znana, wynik tylko gdy jest koszt', () => {
    const r = reportHoldings(report, engine, fx)
    expect(r.find(h => h.symbol === 'ETFX')!.gain).toBe(50)
    // obligacje bez kosztu w raporcie: koszt = liczba × 100 zł, zakup szacowany z serii (EDO = 10 lat przed wykupem)
    const edo = r.find(h => h.symbol === 'EDO0130')!
    expect(edo.gain).toBe(50)
    expect(edo.costNominal).toBe(true)
    expect(edo.firstLot).toBe('2020-01-01')
    expect(r.every(h => h.fromReport === '2026-01-02')).toBe(true)
    expect(r.find(h => h.symbol === 'ETFX')!.firstLot).toBe('2026-01-02')
  })
  it('wolne środki per rachunek; rachunek z raportu w wartości, ale nie w wyniku', () => {
    const p = performance(engine, tx, holdings, fx, () => true, '2026-01-02', [report])
    expect(p.cash.map(c => [c.account, c.amount])).toEqual([['X|1', 500], ['X|2', 300], ['P|9', 50]])
    // pozycje z raportu o znanym koszcie (ETFX z raportu, obligacje po 100 zł) wchodzą do wyniku; gotówka z raportu – nie
    expect(p.untracked).toBe(50)
    expect(p.endValue).toBe(600 + 500 + 300 + 1810)
    expect(p.result).toBeCloseTo(100 + 50 + 50 + 10) // AAA 600 − 500, ETFX 200 − 150, EDO 1050 − 1000, TOS 510 − 500
    expect(p.parts.unrealized).toBeCloseTo(210)
    expect(p.untrackedAccounts).toEqual(['P|9'])
    const only = performance(engine, tx, holdings, fx, scopeKeep('X|2', accounts), '2026-01-02', [report])
    expect(only.endValue).toBe(300)
    expect(only.result).toBeCloseTo(0)
  })
  it('obligacje skarbowe jako jeden walor albo osobno', () => {
    const together = assets(holdings, true)
    const bonds = together.find(a => a.name === 'Obligacje skarbowe')!
    expect(bonds.symbols.sort()).toEqual(['EDO0130', 'TOS0128'])
    expect(bonds.value).toBe(1560)
    expect(bonds.gain).toBe(60)
    expect(bonds.gainPct).toBeCloseTo(4)
    expect(bonds.annualPct).not.toBeNull()
    expect(assets(holdings, false).some(a => a.name === 'Obligacje skarbowe')).toBe(false)
    const aaa = together.find(a => a.name === 'AAA')!
    expect(aaa.gainPct).toBeCloseTo(20)
  })
})

describe('wynik: % od sumy wniesionych pieniędzy', () => {
  it('prawie wszystko wypłacone – % nie wychodzi absurdalny', () => {
    const acc = new Map([['Z|1', { key: 'Z|1', broker: 'Z', number: '1', label: 'Z', wrapper: 'Zwykły' } as Account]])
    const t: Tx[] = [
      { account: 'Z|1', date: '2025-01-02', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 1000 } as Tx,
      { account: 'Z|1', date: '2025-06-02', type: 'WITHDRAWAL', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: -950 } as Tx,
    ]
    const e = new TaxEngine(t, acc, new FX({}, {}), new Map(), [])
    const p = performance(e, t, [], new FX({}, {}), () => true, '2026-01-02')
    expect(p.result).toBeCloseTo(0)
    expect(p.paidIn).toBe(1000)
    expect(p.resultPct).toBeCloseTo(0)
  })
})

describe('zalecenie 01: rachunek docelowy nowej operacji', () => {
  const a = (key: string, broker: string, archived?: string) => ({ key, broker, number: key, label: key, wrapper: 'Zwykły' as const, archived })
  const list = [a('X|1', 'X'), a('Y|1', 'Y', '2026-01-01'), a('Y|2', 'Y'), a('Z|1', 'Z')]
  it('filtr listy transakcji ma pierwszeństwo', async () => {
    const { defaultTxAccount } = await import('../src/core/view')
    expect(defaultTxAccount('Z|1', 'Y|2', list)).toBe('Z|1')
    expect(defaultTxAccount('', 'Y|2', list)).toBe('Y|2')
    expect(defaultTxAccount('', 'b:Y', list)).toBe('Y|2') // pierwszy AKTYWNY rachunek brokera
    expect(defaultTxAccount('', '*', list)).toBe('X|1')
  })
  it('rachunek w archiwum i nieznany nie są celem', async () => {
    const { defaultTxAccount } = await import('../src/core/view')
    expect(defaultTxAccount('Y|1', '*', list)).toBe('X|1')
    expect(defaultTxAccount('', 'Y|1', list)).toBe('X|1')
    expect(defaultTxAccount('', 'usunięty', list)).toBe('X|1')
    expect(defaultTxAccount('', '*', [a('Y|1', 'Y', '2026-01-01')])).toBeUndefined()
  })
})
