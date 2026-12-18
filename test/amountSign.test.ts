import { describe, expect, it } from 'vitest'
import { signProblem, signSuspects, signedAmount, txProblems } from '../src/core/validate'
import { parseCsv as parseTemplateCsv } from '../src/core/parsers/csv'
import { checkBackup } from '../src/core/backup'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { performance } from '../src/core/performance'
import type { Account, Tx } from '../src/core/types'

const base = { date: '2026-03-02T10:00:00.000Z', currency: 'PLN', quantity: 0, price: 0, fee: 0 }
const tx = (type: string, amount: number, extra: Record<string, unknown> = {}) => ({ ...base, type, amount, ...extra })

describe('A01: znak kwoty wynika z typu operacji', () => {
  it('odrzuca wypłatę na plus i wpłatę na minus', () => {
    expect(txProblems(tx('WITHDRAWAL', 4000)).join()).toMatch(/wypłata musi mieć kwotę ujemną/)
    expect(txProblems(tx('WITHDRAWAL', 0)).length).toBe(1)
    expect(txProblems(tx('DEPOSIT', -100)).join()).toMatch(/wpłata musi mieć kwotę dodatnią/)
    expect(txProblems(tx('DEPOSIT', 0)).length).toBe(1)
    expect(txProblems(tx('WITHDRAWAL', -4000))).toEqual([])
    expect(txProblems(tx('DEPOSIT', 10000))).toEqual([])
  })
  it('opłata i podatek: ujemne albo zero; plus tylko jako potwierdzony zwrot', () => {
    for (const type of ['FEE', 'WHT', 'INTEREST_TAX']) {
      expect(txProblems(tx(type, -5))).toEqual([])
      expect(txProblems(tx(type, 0))).toEqual([])
      expect(txProblems(tx(type, 5)).length).toBe(1)
      expect(txProblems(tx(type, 5), true, true)).toEqual([])
    }
    expect(txProblems(tx('WITHDRAWAL', 5), true, true).length).toBe(1) // „zwrot” nie dotyczy wypłaty
  })
  it('typy bez reguły przyjmują oba znaki', () => {
    for (const type of ['DIVIDEND', 'INTEREST', 'TRANSFER']) for (const a of [-7, 7]) expect(txProblems(tx(type, a))).toEqual([])
  })
  it('wpisy z plików brokera i kopia zapasowa nie są blokowane', () => {
    expect(signProblem(tx('WHT', 12.5, { source: 'xtb' }))).toBeNull()
    expect(signProblem(tx('FEE', 3, { source: 'mbank' }))).toBeNull()
    expect(txProblems(tx('WITHDRAWAL', 4000), false)).toEqual([])
  })
  it('formularz: kwota bez znaku dostaje znak typu', () => {
    expect(signedAmount('WITHDRAWAL', 4000)).toBe(-4000)
    expect(signedAmount('WITHDRAWAL', -4000)).toBe(-4000)
    expect(signedAmount('DEPOSIT', -250)).toBe(250)
    expect(signedAmount('FEE', 9)).toBe(-9)
    expect(signedAmount('FEE', 9, true)).toBe(9)
    expect(signedAmount('WITHDRAWAL', 9, true)).toBe(-9)
    expect(signedAmount('TRANSFER', -300)).toBe(-300)
    expect(signedAmount('DIVIDEND', 40)).toBe(40)
  })
  it('lista do potwierdzenia: tylko wpisy ręczne i CSV o złym znaku, bez już potwierdzonych', () => {
    const rows = [
      { id: 1, ...tx('WITHDRAWAL', 4000, { source: 'manual' }) },
      { id: 2, ...tx('WITHDRAWAL', -4000, { source: 'manual' }) },
      { id: 3, ...tx('FEE', 2, { source: 'csv', extId: 'csv:abc' }) },
      { id: 4, ...tx('WHT', 2, { source: 'xtb', extId: 'x1' }) },
      { id: 5, ...tx('DEPOSIT', -1, { source: 'manual' }) },
    ]
    expect(signSuspects(rows).map(r => r.id)).toEqual([1, 3, 5])
    expect(signSuspects(rows, ['id1', 'csv:abc']).map(r => r.id)).toEqual([5])
  })
  it('CSV według szablonu: wypłata na plus zatrzymuje plik z numerem wiersza', () => {
    const head = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin;nazwa;notatka'
    expect(() => parseTemplateCsv(`${head}\n2026-03-02;Inny;R1;WYPLATA;;;;PLN;;4000;;;`)).toThrow(/wiersz 2: wypłata musi mieć kwotę ujemną/)
    expect(parseTemplateCsv(`${head}\n2026-03-02;Inny;R1;WYPLATA;;;;PLN;;-4000;;;`)[0].amount).toBe(-4000)
  })
  it('ustawienie signOk przechodzi kontrolę kopii', () => {
    const ok = checkBackup({ app: 'portfel', version: 2, exportedAt: '2026-03-02T10:00:00.000Z', accounts: [], tx: [], settings: { signOk: ['id1'] } } as any)
    expect(ok).toBeTruthy()
    expect(() => checkBackup({ app: 'portfel', version: 2, exportedAt: '2026-03-02T10:00:00.000Z', accounts: [], tx: [], settings: { signOk: [1] } } as any)).toThrow()
  })
  it('silnik: formularz zapisuje wypłatę 4000 jako −4000 – gotówka 6000, wpłaty netto 6000 (dowód z audytu odwrócony)', () => {
    const a: Account = { key: 'B|1', broker: 'B', number: '1', label: 'R', wrapper: 'Zwykły' }
    const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, source: 'manual' as const, account: a.key }
    const rows: Tx[] = [
      { ...b, date: '2026-01-02', type: 'DEPOSIT', amount: signedAmount('DEPOSIT', 10000) },
      { ...b, date: '2026-02-02', type: 'WITHDRAWAL', amount: signedAmount('WITHDRAWAL', 4000) },
    ]
    for (const r of rows) expect(txProblems(r as unknown as Record<string, unknown>)).toEqual([])
    const fx = new FX({}, {})
    const engine = new TaxEngine(rows, new Map([[a.key, a]]), fx, new Map(), [])
    const p = performance(engine, rows, engine.holdings('2026-03-01'), fx, () => true, '2026-03-01')
    expect(p.cashValue).toBeCloseTo(6000, 2)
    expect(p.netInvested).toBeCloseTo(6000, 2)
    expect(p.result).toBeCloseTo(0, 2)
  })
})
