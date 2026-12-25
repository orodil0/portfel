/** P1-1/P1-2: dopłata od dywidend zagranicznych liczona osobno dla każdej wypłaty; podatek ze stycznia od grudniowej dywidendy w roku dywidendy. Dane fikcyjne. */
import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Tx } from '../src/core/types'

const A = 'B|1', I = 'B|2'
const accounts = new Map<string, Account>([[A, { key: A, broker: 'B', number: '1', label: 'Zwykły', wrapper: 'Zwykły' }], [I, { key: I, broker: 'B', number: '2', label: 'IKE', wrapper: 'IKE' }]])
const b = { account: A, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const div = (date: string, amount: number, symbol = 'AAA.US', account = A): Tx => ({ ...b, account, date, type: 'DIVIDEND', symbol, amount })
const wht = (date: string, amount: number, symbol = 'AAA.US', account = A): Tx => ({ ...b, account, date, type: 'WHT', symbol, amount: -amount })
const engine = (tx: Tx[], src: Record<string, 'PL' | 'zagranica'> = {}) => new TaxEngine(tx, accounts, new FX({}, { EUR: 4, USD: 4 }, null), new Map(), [], src)

describe('P1-1: zaliczenie podatku zagranicznego osobno dla każdej wypłaty', () => {
  it('100 zł z podatkiem 30 i 100 zł bez podatku: dopłata 0 + 19 = 19 zł (łącznie było 8 zł)', () => {
    const e = engine([div('2026-03-02', 100), wht('2026-03-02', 30), div('2026-09-02', 100)])
    const [d] = e.dividends(2026)
    expect([d.gross, d.wht, d.due]).toEqual([200, 30, 19])
    expect(e.pit38(2026).taxDividends).toBe(19)
  })
  it('każda wypłata z podatkiem 15%: dopłata 4% od każdej, razem jak dotąd', () => {
    const e = engine([div('2026-03-02', 100), wht('2026-03-02', 15), div('2026-09-02', 200), wht('2026-09-02', 30)])
    expect(e.dividends(2026)[0].due).toBeCloseTo(12, 9)
  })
  it('dwie dywidendy tego samego dnia i jeden wspólny podatek to jedna wypłata', () => {
    const e = engine([div('2026-03-02T10:00:00', 100), div('2026-03-02T10:00:01', 100), wht('2026-03-02T10:00:02', 30)])
    expect(e.dividends(2026)[0].due).toBeCloseTo(8, 9)
  })
  it('podatek zaksięgowany kilka dni po dywidendzie albo dzień przed nią trafia do tej wypłaty', () => {
    expect(engine([div('2026-03-02', 100), wht('2026-03-05', 15), div('2026-09-02', 100)]).dividends(2026)[0].due).toBeCloseTo(4 + 19, 9)
    expect(engine([wht('2026-03-01', 15), div('2026-03-02', 100)]).dividends(2026)[0].due).toBeCloseTo(4, 9)
  })
  it('korekta podatku w tym samym roku, długo po wypłacie, nadal należy do ostatniej wypłaty', () => {
    const e = engine([div('2026-03-02', 100), wht('2026-03-02', 30), wht('2026-08-20', -15)])
    expect(e.dividends(2026)[0]).toMatchObject({ wht: 15, due: 4 })
    expect(e.dividendIssues(2026)).toEqual([])
  })
  it('dywidenda krajowa i rachunek IKE: bez dopłaty i bez wpływu na PIT-38', () => {
    const e = engine([div('2026-03-02', 100, 'KRA.PL'), wht('2026-03-02', 19, 'KRA.PL'), div('2026-03-02', 100, 'AAA.US', I)])
    expect(e.dividends(2026).map(d => [d.symbol, d.source, d.due])).toEqual([['KRA.PL', 'PL', 0]])
    expect(e.pit38(2026).taxDividends).toBe(0)
  })
})

describe('P1-2: podatek pobrany w styczniu od dywidendy z grudnia', () => {
  const e = engine([div('2025-12-31', 100), wht('2026-01-02', 15)])
  it('dopłata za 2025 = 19 − 15 = 4 zł', () => {
    expect(e.dividends(2025)[0]).toMatchObject({ gross: 100, wht: 15, due: 4 })
  })
  it('rok 2026 nie ma ani wiersza, ani sprawy „podatek bez dywidendy”, ani pozycji na liście lat', () => {
    expect(e.dividends(2026)).toEqual([])
    expect(e.dividendIssues(2026)).toEqual([])
    expect(e.taxYears(2025)).toEqual([2025])
  })
  it('podatek z innego roku, ponad 60 dni po ostatniej wypłacie, zostaje sprawą do wyjaśnienia i nie obniża dopłaty', () => {
    const x = engine([div('2025-06-30', 100), wht('2026-03-15', 15)])
    expect(x.dividends(2025)[0].due).toBe(19)
    expect(x.dividendIssues(2026)).toEqual([{ account: A, label: 'Zwykły', symbol: 'AAA.US', amount: -15, kind: 'podatek bez dywidendy' }])
    expect(x.taxYears(2025)).toEqual([2026, 2025])
  })
  it('podatek bez żadnej dywidendy waloru: sprawa jak dotąd', () => {
    expect(engine([wht('2026-03-15', 15)]).dividendIssues(2026)).toHaveLength(1)
  })
})
