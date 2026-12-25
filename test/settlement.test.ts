import { describe, it, expect } from 'vitest'
import { marketOf, settleDay, settlesNextYear } from '../src/core/settlement'

describe('dzień rozrachunku na przełomie roku', () => {
  it('GPW 2026: sesja 28.12 rozlicza się 30.12, sesje 29 i 30.12 dopiero 4 i 5.01.2027 (31.12 i 1.01 bez rozrachunku)', () => {
    expect(settleDay('2026-12-28', 'PL')).toBe('2026-12-30')
    expect(settleDay('2026-12-29', 'PL')).toBe('2027-01-04')
    expect(settleDay('2026-12-30', 'PL')).toBe('2027-01-05')
    expect(settleDay('2026-12-23', 'PL')).toBe('2026-12-29')
  })
  it('USA (T+1): 30.12 rozlicza się 31.12, sesja 31.12 dopiero 4.01.2027', () => {
    expect(settleDay('2026-12-30', 'US')).toBe('2026-12-31')
    expect(settleDay('2026-12-31', 'US')).toBe('2027-01-04')
    expect(settleDay('2024-05-24', 'US')).toBe('2024-05-28') // przed zmianą na T+1
  })
  it('Europa (T+2): 29.12 rozlicza się 31.12, sesja 30.12 dopiero 4.01.2027', () => {
    expect(settleDay('2026-12-29', 'EU')).toBe('2026-12-31')
    expect(settleDay('2026-12-30', 'EU')).toBe('2027-01-04')
  })
  it('od 11.10.2027 GPW i Europa rozliczają w T+1', () => {
    expect(settleDay('2027-10-08', 'PL')).toBe('2027-10-12')
    expect(settleDay('2027-10-11', 'PL')).toBe('2027-10-12')
    expect(settleDay('2027-12-30', 'PL')).toBe('2028-01-03')
    expect(settleDay('2027-12-29', 'PL')).toBe('2027-12-30')
  })
  it('rynek z końcówki symbolu, a bez niej z waluty', () => {
    expect([marketOf('CDR.PL', 'PLN'), marketOf('AAPL.US', 'USD'), marketOf('IWDA.NL', 'EUR'), marketOf('XYZ', 'PLN'), marketOf('XYZ', 'USD'), marketOf(undefined, 'EUR')]).toEqual(['PL', 'US', 'EU', 'PL', 'US', 'EU'])
  })
  it('settlesNextYear: tylko sprzedaże, których rozrachunek przechodzi na kolejny rok', () => {
    expect(settlesNextYear({ date: '2026-12-28T10:00:00', symbol: 'CDR.PL', currency: 'PLN' })).toBeNull()
    expect(settlesNextYear({ date: '2026-12-29T10:00:00', symbol: 'CDR.PL', currency: 'PLN' })).toBe('2027-01-04')
    expect(settlesNextYear({ date: '2026-12-30', symbol: 'AAPL.US', currency: 'USD' })).toBeNull()
    expect(settlesNextYear({ date: '2026-12-30', symbol: 'IWDA.NL', currency: 'EUR' })).toBe('2027-01-04')
    expect(settlesNextYear({ date: '2026-06-30', symbol: 'CDR.PL', currency: 'PLN' })).toBeNull()
  })
  it('obligacje detaliczne i aktywa kwotowe nie są sprzedawane na sesji – bez dnia rozrachunku', () => {
    expect(settlesNextYear({ date: '2026-12-30', symbol: 'EDO1036', currency: 'PLN' })).toBeNull()
    expect(settlesNextYear({ date: '2026-12-30', symbol: 'TOZ0128', currency: 'PLN' })).toBeNull()
    expect(settlesNextYear({ date: '2026-12-30', symbol: '@Lokata', currency: 'PLN' })).toBeNull()
    expect(settlesNextYear({ date: '2026-12-30', symbol: 'EDOX.PL', currency: 'PLN' })).toBe('2027-01-05')
  })
})

import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Tx } from '../src/core/types'

describe('sprzedaże z przełomu roku w silniku podatkowym (ostrzeżenie, bez zmiany liczenia)', () => {
  const acc = (key: string, wrapper: Account['wrapper'] = 'Zwykły'): Account => ({ key, broker: key.split('|')[0], number: key, label: key, wrapper })
  const accounts = new Map([acc('Test|1'), acc('IKE|3', 'IKE')].map(a => [a.key, a]))
  const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
  const buy = (account: string, symbol: string): Tx => ({ ...b, account, date: '2026-01-10', type: 'BUY', symbol, quantity: 3, price: 100 })
  const sell = (account: string, symbol: string, date: string, price: number): Tx => ({ ...b, account, date, type: 'SELL', symbol, quantity: 1, price })
  const e = new TaxEngine([buy('Test|1', 'AAA.PL'), buy('IKE|3', 'AAA.PL'),
    sell('Test|1', 'AAA.PL', '2026-12-28', 150), sell('Test|1', 'AAA.PL', '2026-12-29', 160), sell('Test|1', 'AAA.PL', '2026-12-30', 90), sell('IKE|3', 'AAA.PL', '2026-12-30', 500)],
  accounts, new FX({}, {}), new Map(), [], {})

  it('rok 2026: dwie sprzedaże (29 i 30.12) z rozrachunkiem w 2027; sprzedaż z 28.12 i sprzedaż na IKE poza listą', () => {
    const { out, into } = e.yearEdge(2026)
    expect(out.map(s => [s.date, s.settles, s.income])).toEqual([['2026-12-29', '2027-01-04', 60], ['2026-12-30', '2027-01-05', -10]])
    expect(into).toEqual([])
  })
  it('rok 2027 pokazuje te same sprzedaże jako rozliczone w tym roku', () => {
    expect(e.yearEdge(2027).into.map(s => s.date)).toEqual(['2026-12-29', '2026-12-30'])
    expect(e.yearEdge(2027).out).toEqual([])
  })
  it('liczenie bez zmian: wszystkie trzy sprzedaże są w PIT-38 za 2026', () => {
    expect(e.pit38(2026).revenue).toBe(400)
    expect(e.pit38(2027).revenue).toBe(0)
  })
  it('symulacja sprzedaży 29.12.2026 podaje dzień rozrachunku w 2027; 28.12 i rachunek IKE – nie', () => {
    expect(e.simulateSale('Test|1', 'AAA.PL', 1, 100, 'PLN', '2026-12-29T10:00:00.000Z').settles).toBe('2027-01-04')
    expect(e.simulateSale('Test|1', 'AAA.PL', 1, 100, 'PLN', '2026-12-28T10:00:00.000Z').settles).toBeNull()
    expect(e.simulateSale('IKE|3', 'AAA.PL', 1, 100, 'PLN', '2026-12-29T10:00:00.000Z').settles).toBeNull()
  })
})
