/** A13: rodzaj opłaty i jej miejsce w kosztach PIT-38. Dane fikcyjne. */
import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { feeKindOf, feeKey } from '../src/core/fees'
import { parseXtbLedger } from '../src/core/parsers/xtbLedger'
import { checkBackup, SETTINGS } from '../src/core/backup'
import type { Sheet } from '../src/core/parsers/xtb'
import type { Account, Tx } from '../src/core/types'

const d = (s: string) => new Date(s + 'Z')
const H = ['Type', 'Instrument', 'Ticker', 'Category', 'Time', 'Amount', 'ID', 'Comment', 'Product', 'Position ID']
const ledger = (rows: unknown[][]) => {
  const sheets: Sheet[] = [{ sheet: 'Closed Positions', data: [] }, { sheet: 'Cash Operations', data: [['Account number', '11111111'], [], [], [], H, ...rows] }, { sheet: 'Open Positions', data: [] }]
  return parseXtbLedger(sheets, 'PLN_11111111_2006-01-01_2026-12-15.xlsx').tx
}
const ACC = 'XTB|11111111'
const accounts = (key: string) => new Map<string, Account>([[key, { key, broker: 'XTB', number: '1', label: 'XTB', wrapper: 'Zwykły' }]])
const fx = new FX({}, {})
const engine = (tx: Tx[], feeCost: Record<string, boolean> = {}) => new TaxEngine(tx, accounts(tx[0]?.account ?? ACC), fx, new Map(), [], {}, false, false, feeCost)
const b = { account: ACC, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const trade: Tx[] = [{ ...b, id: 1, date: '2026-01-10', type: 'BUY', symbol: 'AAA.PL', quantity: 1, price: 100 }, { ...b, id: 2, date: '2026-02-10', type: 'SELL', symbol: 'AAA.PL', quantity: 1, price: 300 }]

describe('A13: opłaty w kosztach PIT-38', () => {
  it('nieznany typ XTB −5 zł: nie wchodzi do kosztów, licznik „do sprawdzenia” +1; po zaznaczeniu „koszt podatkowy” koszty rosną o 5 zł', () => {
    const fee = ledger([['Mystery charge', '', '', '', d('2026-03-01T10:00:00'), -5, '78', 'something', 'My Trades', '']])
    expect(fee).toMatchObject([{ type: 'FEE', amount: -5, extId: 'xtb:11111111:78', note: 'nieznany typ XTB: Mystery charge' }])
    const tx = [...trade.map(t => ({ ...t, account: fee[0].account })), { ...fee[0], id: 3 }]
    const before = engine(tx).pit38(2026)
    expect(before).toMatchObject({ cost: 100, income: 200, fees: 0, feesOther: 0, feesToVerify: 1, feesToVerifyAmount: 5 })
    expect(engine(tx).feeRows(2026)).toMatchObject([{ key: 'xtb:11111111:78', kind: 'nieznana', cost: false, pln: -5 }])
    const after = engine(tx, { 'xtb:11111111:78': true }).pit38(2026)
    expect(after).toMatchObject({ cost: 105, income: 195, fees: 5, feesOther: 5, feesToVerify: 0, feesToVerifyAmount: 0 })
    // świadome „nie” też zamyka sprawę: opłata poza kosztami, licznik 0
    expect(engine(tx, { 'xtb:11111111:78': false }).pit38(2026)).toMatchObject({ cost: 100, feesToVerify: 0 })
  })

  it('ręczna opłata za prowadzenie rachunku −10 zł: w kosztach, wiersz „w tym opłaty poza transakcjami” 10 zł', () => {
    const p = engine([...trade, { ...b, id: 3, date: '2026-04-01', type: 'FEE', amount: -10, note: 'prowadzenie rachunku' }]).pit38(2026)
    expect(p).toMatchObject({ cost: 110, fees: 10, feesOther: 10, feesToVerify: 0 })
  })

  it('opłata SEC i podatek FTT z XTB: w kosztach bez potwierdzenia, jako transakcyjne; korekta opłaty SEC dzieli jej rodzaj', () => {
    const rows = ledger([
      ['Tax IFTT', 'Firma B', 'BBB.FR', 'STOCK', d('2026-03-05T10:00:00'), -4.28, '11', 'FTT France adj BBB.FR', 'My Trades', '902'],
      ['SEC fee', 'Firma C', 'CCC.US', 'STOCK', d('2026-03-06T10:00:00'), -0.05, '12', 'Sec Fee adj CCC.US', 'My Trades', '903'],
      ['Correction', 'Firma C', 'CCC.US', 'STOCK', d('2026-03-07T10:00:00'), 0.05, '13', 'corr Sec Fee adj CCC.US', 'My Trades', '903']])
    expect(rows.map(feeKindOf)).toEqual(['transakcyjna', 'transakcyjna', 'transakcyjna'])
    const tx = [...trade.map(t => ({ ...t, account: rows[0].account })), ...rows.map((r, i) => ({ ...r, id: 10 + i, currency: 'PLN' }))]
    const p = engine(tx).pit38(2026)
    expect(p).toMatchObject({ fees: 4.28, feesOther: 0, feesToVerify: 0 })
    expect(p.cost).toBeCloseTo(104.28)
  })

  it('rodzaj z opisu: opłata z pliku bez opisu i z nierozpoznanym opisem = nieznana; ręczna bez opisu = rachunkowa; przechowywanie i przelew = rachunkowa; prowizja = transakcyjna', () => {
    expect(feeKindOf({ source: 'csv' })).toBe('nieznana')
    expect(feeKindOf({ source: 'csv', note: 'coś innego' })).toBe('nieznana')
    expect(feeKindOf({ source: 'xtb', note: 'korekta opłaty · adj' })).toBe('nieznana')
    expect(feeKindOf({ source: 'manual' })).toBe('rachunkowa')
    expect(feeKindOf({ source: 'csv', note: 'Opłata za przechowywanie papierów' })).toBe('rachunkowa')
    expect(feeKindOf({ source: 'csv', note: 'opłata za przelew' })).toBe('rachunkowa')
    expect(feeKindOf({ source: 'csv', note: 'Prowizja dodatkowa' })).toBe('transakcyjna')
    expect(feeKindOf({ source: 'manual', note: 'nieznany typ XTB: X' })).toBe('nieznana')
  })

  it('klucz decyzji: identyfikator z importu (przetrwa ponowny import – nowy numer wpisu, ta sama decyzja), a dla wpisu ręcznego numer wpisu', () => {
    expect(feeKey({ extId: 'xtb:1:78', id: 5 })).toBe('xtb:1:78')
    expect(feeKey({ id: 5 })).toBe('id:5')
    const fee: Tx = { ...b, source: 'csv', extId: 'csv:abc', date: '2026-03-01', type: 'FEE', amount: -7 }
    for (const id of [3, 99]) expect(engine([...trade, { ...fee, id }], { 'csv:abc': true }).pit38(2026).fees).toBe(7)
  })

  it('opłata nieznana nie tworzy straty do przeniesienia, dopóki nie zostanie uznana za koszt; rachunek IKE poza PIT-38', () => {
    const fee: Tx = { ...b, source: 'csv', extId: 'csv:f', id: 1, date: '2025-03-01', type: 'FEE', amount: -50 }
    expect([...engine([fee]).lossCandidates()]).toEqual([])
    expect([...engine([fee], { 'csv:f': true }).lossCandidates()]).toEqual([[2025, 50]])
    const ike = new TaxEngine([fee], new Map([[ACC, { key: ACC, broker: 'XTB', number: '1', label: 'IKE', wrapper: 'IKE' as const }]]), fx, new Map(), [])
    expect(ike.feeRows(2025)).toEqual([])
    expect(ike.pit38(2025).feesToVerify).toBe(0)
  })

  it('opłata w walucie obcej liczona po kursie; kopia zapasowa przyjmuje decyzje tak/nie i odrzuca inne wartości', () => {
    const usd = new FX({ USD: { '2026-02-27': 4 } }, {})
    const e = new TaxEngine([{ ...b, id: 1, date: '2026-03-01', type: 'FEE', amount: -2, currency: 'USD', note: 'custody fee' }], accounts(ACC), usd, new Map(), [])
    expect(e.pit38(2026)).toMatchObject({ fees: 8, feesOther: 8 })
    expect(SETTINGS.feeCost({ 'xtb:1:78': true, 'id:3': false })).toBe(true)
    expect(SETTINGS.feeCost({ 'xtb:1:78': 'tak' })).toBe(false)
    const file = { app: 'portfel', version: 2, exportedAt: '2026-12-01T10:00:00.000Z', settings: { feeCost: { 'id:3': true } }, tx: [], accounts: [], snapshots: [], prices: [], issues: [], valuations: [], losses: [] }
    expect(checkBackup(file).settings).toEqual({ feeCost: { 'id:3': true } })
  })
})
