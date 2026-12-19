import { describe, expect, it } from 'vitest'
import { oppositeSign, signProblem, signSuspects, signedAmount, txProblems } from '../src/core/validate'
import { parseCsv as parseTemplateCsv } from '../src/core/parsers/csv'
import { checkBackup } from '../src/core/backup'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { performance } from '../src/core/performance'
import type { Account, Tx } from '../src/core/types'

const base = { date: '2026-03-02T10:00:00.000Z', currency: 'PLN', quantity: 0, price: 0, fee: 0 }
const tx = (type: string, amount: number, extra: Record<string, unknown> = {}) => ({ ...base, type, amount, ...extra })

describe('A01: znak kwoty wynika z typu operacji', () => {
  it('wpłata ≤ 0 i wypłata ≥ 0 to błąd znaku', () => {
    expect(txProblems(tx('WITHDRAWAL', 4000)).join()).toMatch(/znak kwoty niezgodny z typem/)
    expect(txProblems(tx('WITHDRAWAL', 0)).length).toBe(1)
    expect(txProblems(tx('DEPOSIT', -100)).join()).toMatch(/znak kwoty niezgodny z typem/)
    expect(txProblems(tx('DEPOSIT', 0)).length).toBe(1)
    expect(txProblems(tx('WITHDRAWAL', -4000))).toEqual([])
    expect(txProblems(tx('DEPOSIT', 10000))).toEqual([])
  })
  it('przeciwny znak u opłaty, podatku, dywidendy i odsetek nie jest błędem (zwrot lub korekta); przelew dowolny', () => {
    for (const type of ['FEE', 'WHT', 'INTEREST_TAX', 'DIVIDEND', 'INTEREST', 'TRANSFER']) for (const a of [-7, 0, 7]) expect(txProblems(tx(type, a))).toEqual([])
    expect(oppositeSign(tx('FEE', 2))).toBe(true)
    expect(oppositeSign(tx('FEE', -2))).toBe(false)
    expect(oppositeSign(tx('DIVIDEND', -3))).toBe(true)
    expect(oppositeSign(tx('TRANSFER', -3))).toBe(false)
    expect(oppositeSign(tx('WHT', 0))).toBe(false)
  })
  it('wpisy z wyciągów brokera i kopia zapasowa nie są blokowane', () => {
    expect(signProblem(tx('DEPOSIT', -12.5, { source: 'xtb' }))).toBeNull()
    expect(signProblem(tx('WITHDRAWAL', 3, { source: 'mbank' }))).toBeNull()
    expect(txProblems(tx('WITHDRAWAL', 4000), false)).toEqual([])
  })
  it('formularz: kwota bez znaku dostaje znak typu; „zwrot lub korekta” odwraca go tylko tam, gdzie wolno', () => {
    expect(signedAmount('WITHDRAWAL', 4000)).toBe(-4000)
    expect(signedAmount('WITHDRAWAL', -4000)).toBe(-4000)
    expect(signedAmount('WITHDRAWAL', 9, true)).toBe(-9)
    expect(signedAmount('DEPOSIT', -250)).toBe(250)
    expect(signedAmount('DEPOSIT', 250, true)).toBe(250)
    expect(signedAmount('FEE', 9)).toBe(-9)
    expect(signedAmount('FEE', 9, true)).toBe(9)
    expect(signedAmount('DIVIDEND', 40)).toBe(40)
    expect(signedAmount('DIVIDEND', 40, true)).toBe(-40)
    expect(signedAmount('TRANSFER', -300)).toBe(-300)
  })
  it('lista nietypowych znaków: wpłaty i wypłaty z każdego źródła, pozostałe typy tylko ręczne i z CSV; bez potwierdzonych', () => {
    const rows = [
      { id: 1, ...tx('WITHDRAWAL', 4000, { source: 'manual' }) },
      { id: 2, ...tx('WITHDRAWAL', -4000, { source: 'manual' }) },
      { id: 3, ...tx('FEE', 2, { source: 'csv', extId: 'csv:abc' }) },
      { id: 4, ...tx('FEE', 2, { source: 'xtb', extId: 'x1', note: 'korekta opłaty' }) }, // korekta z XTB – nie na liście
      { id: 5, ...tx('DEPOSIT', -1, { source: 'xtb', extId: 'x2' }) },
      { id: 6, ...tx('DIVIDEND', -3, { source: 'manual' }) },
      { id: 7, ...tx('WITHDRAWAL', 50, { source: 'opening' }) },
      { id: 8, ...tx('TRANSFER', -50, { source: 'manual' }) },
    ]
    expect(signSuspects(rows).map(r => r.id)).toEqual([1, 3, 5, 6])
    expect(signSuspects(rows, ['id1', 'csv:abc']).map(r => r.id)).toEqual([5, 6])
  })
  it('CSV według szablonu: wypłata na plus dostaje znak typu i znacznik do ostrzeżenia; zero nadal zatrzymuje plik', () => {
    const head = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin;nazwa;notatka'
    const [w, d, ok, fee] = parseTemplateCsv(`${head}\n2026-03-02;Inny;R1;WYPLATA;;;;PLN;;4000;;;\n2026-03-02;Inny;R1;WPLATA;;;;PLN;;-50;;;\n2026-03-03;Inny;R1;WYPLATA;;;;PLN;;-10;;;\n2026-03-03;Inny;R1;FEE;;;;PLN;;2;;;`)
    expect([w.amount, w.signFixed]).toEqual([-4000, 4000])
    expect([d.amount, d.signFixed]).toEqual([50, -50])
    expect([ok.amount, ok.signFixed]).toEqual([-10, undefined])
    expect([fee.amount, fee.signFixed]).toEqual([2, undefined]) // zwrot opłaty: bez zmiany, trafi na listę nietypowych znaków
    expect(() => parseTemplateCsv(`${head}\n2026-03-02;Inny;R1;WYPLATA;;;;PLN;;0;;;`)).toThrow(/wiersz 2: znak kwoty niezgodny z typem/)
  })
  it('ustawienie signOk przechodzi kontrolę kopii; kopia z wypłatą na plus daje się sprawdzić', () => {
    const file = (extra: object) => ({ app: 'portfel', version: 2, exportedAt: '2026-03-02T10:00:00.000Z', accounts: [], tx: [], ...extra }) as any
    expect(checkBackup(file({ settings: { signOk: ['id1'] } }))).toBeTruthy()
    expect(() => checkBackup(file({ settings: { signOk: [1] } }))).toThrow()
    expect(checkBackup(file({ settings: {}, accounts: [{ key: 'B|1', broker: 'B', number: '1', label: 'R', wrapper: 'Zwykły' }], tx: [{ id: 1, account: 'B|1', source: 'manual', ...tx('WITHDRAWAL', 4000) }] })).counts.tx).toBe(1)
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
