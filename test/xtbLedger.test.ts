import { describe, expect, it } from 'vitest'
import { parseXtbLedger, reconcileXtb } from '../src/core/parsers/xtbLedger'
import type { Sheet } from '../src/core/parsers/xtb'

// Fikcyjny eksport w układzie XTB z grudnia 2026 (Cash Operations / Open Positions / Closed Positions).
const d = (s: string) => new Date(s + 'Z')
const H = ['Type', 'Instrument', 'Ticker', 'Category', 'Time', 'Amount', 'ID', 'Comment', 'Product', 'Position ID']
const cash: unknown[][] = [['Account number', '11111111'], [], [], [], H,
  ['Deposit', '', '', '', d('2026-01-02T10:00:00'), 4000, '1', 'PAYU deposit', 'My Trades', ''],
  ['Stock purchase', 'Firma A', 'AAA.PL', 'STOCK', d('2026-01-05T10:00:00'), -2510, '2', 'OPEN BUY AAA.PL 10 @ 251.00', 'My Trades', '900'],
  ['Stock purchase', 'Firma A', 'AAA.PL', 'STOCK', d('2026-01-05T10:00:00'), -2510, '3', 'OPEN BUY AAA.PL 10 @ 251.00', 'My Trades', '901'],
  ['Stock sell', 'Firma A', 'AAA.PL', 'STOCK', d('2026-02-01T10:00:00'), 1904, '4', 'CLOSE BUY 7/10 @ 272.00', 'My Trades', '900'],
  ['Dividend', 'Firma A', 'AAA.PL', 'STOCK', d('2026-03-01T10:00:00'), 10, '5', 'AAA.PL PLN 0.7692/ SHR', 'My Trades', '901'],
  ['Withholding tax', 'Firma A', 'AAA.PL', 'STOCK', d('2026-03-01T10:00:00'), -1.9, '6', 'AAA.PL PLN WHT 19%', 'My Trades', '901'],
  ['Free funds interest', '', '', '', d('2026-03-03T10:00:00'), 4.02, '7', 'Free-funds Interest 2026-02', 'My Trades', ''],
  ['Free funds interest tax', '', '', '', d('2026-03-03T10:00:00'), -0.77, '8', 'Free-funds Interest Tax 2026-02', 'My Trades', ''],
  ['Subaccount transfer', '', '', '', d('2026-03-04T10:00:00'), -15, '9', 'Transfer from 11111111 to 22222222', 'My Trades', ''],
  ['Subaccount transfer', '', '', '', d('2026-03-04T10:00:00'), 15, '10', 'Transfer from 11111111 to 22222222', 'Investment Plans', ''],
  ['Tax IFTT', 'Firma B', 'BBB.FR', 'STOCK', d('2026-03-05T10:00:00'), -4.28, '11', 'FTT France adj BBB.FR', 'My Trades', '902'],
  ['SEC fee', 'Firma C', 'CCC.US', 'STOCK', d('2026-03-06T10:00:00'), -0.05, '12', 'Sec Fee adj CCC.US', 'My Trades', '903'],
  ['Correction', 'Firma C', 'CCC.US', 'STOCK', d('2026-03-07T10:00:00'), 0.05, '13', 'corr Sec Fee adj CCC.US', 'My Trades', '903'],
  ['Transfer', '', '', '', d('2026-03-08T10:00:00'), -100, '14', 'Currency conversion, PLN to USD', 'My Trades', ''],
  ['Withdrawal', '', '', '', d('2026-03-09T10:00:00'), -400, '15', 'XTB Card OT', 'My Trades', ''],
  ['Total', null, null, null, null, 391.07, null, '', null, null],
]
const open: unknown[][] = [['Account number', '11111111'], ['Open Positions', ''], ['Data as of report generated', d('2026-12-15T16:00:00')],
  ['Product', 'Metric', 'Amount', 'Currency'], ['My Trades', 'Open position value', 3000, 'PLN'], [],
  ['Product', 'Instrument/Position', 'Ticker', 'Category', 'Type', 'Volume', 'Value'],
  ['My Trades', 'Firma A', 'AAA.PL', 'STOCK', '', 13, 3000], ['My Trades', '901', 'AAA.PL', '', 'BUY', 10, 2300], ['My Trades', '900', 'AAA.PL', '', 'BUY', 3, 700]]
const sheets: Sheet[] = [{ sheet: 'Closed Positions', data: [] }, { sheet: 'Cash Operations', data: cash }, { sheet: 'Open Positions', data: open }]

describe('XTB: księga z operacji gotówkowych', () => {
  const l = parseXtbLedger(sheets, 'PLN_11111111_2006-01-01_2026-12-15.xlsx')
  it('rozpoznaje rachunek, walutę i wszystkie typy operacji', () => {
    expect([l.number, l.currency]).toEqual(['11111111', 'PLN'])
    expect(l.unknown).toEqual([])
    expect(l.tx.map(t => t.type)).toEqual(['DEPOSIT', 'BUY', 'BUY', 'SELL', 'DIVIDEND', 'WHT', 'INTEREST', 'INTEREST_TAX', 'TRANSFER', 'TRANSFER', 'FEE', 'FEE', 'FEE', 'TRANSFER', 'WITHDRAWAL'])
  })
  it('dwa identyczne zakupy to dwie transakcje (ID operacji, nie treść wiersza)', () => {
    const buys = l.tx.filter(t => t.type === 'BUY')
    expect(buys.map(b => [b.quantity, b.price])).toEqual([[10, 251], [10, 251]])
    expect(new Set(l.tx.map(t => t.extId)).size).toBe(l.tx.length)
  })
  it('częściowe zamknięcie bez tickera w opisie: ilość 7 z lotu 10', () => {
    const s = l.tx.find(t => t.type === 'SELL')!
    expect([s.symbol, s.quantity, s.price]).toEqual(['AAA.PL', 7, 272])
  })
  it('wpłaty i wypłaty to przepływy, przelewy wewnętrzne są neutralne', () => {
    const sum = (t: string) => l.tx.filter(x => x.type === t).reduce((a, x) => a + x.amount, 0)
    expect(sum('DEPOSIT')).toBe(4000); expect(sum('WITHDRAWAL')).toBe(-400)
    expect(l.tx.filter(x => x.type === 'TRANSFER' && x.note?.includes('podkontami')).reduce((a, x) => a + x.amount, 0)).toBe(0)
  })
  it('uzgodnienie: ilości i gotówka zgodne z raportem', () => {
    const r = reconcileXtb(l)
    expect(r.diffs).toEqual([])
    expect(r.cashDiff).toBe(0)
  })
  it('wykrywa brak historii (eksport za krótki okres)', () => {
    const cut: Sheet[] = sheets.map(s => s.sheet === 'Cash Operations' ? { ...s, data: cash.filter(r => r[6] !== '2') } : s)
    const r = reconcileXtb(parseXtbLedger(cut, 'PLN_11111111.xlsx'))
    expect(r.diffs).toEqual([{ symbol: 'AAA.PL', ledger: 3, reported: 13 }])
  })
})

describe('XTB: problemy importu wskazują miejsce w pliku', () => {
  const bad = [...cash.slice(0, 5),
    ['Stock purchase', 'Firma A', 'AAA.PL', 'STOCK', d('2026-01-05T10:00:00'), -2510, '77', 'OPEN BUY coś dziwnego', 'My Trades', '900'],
    ['Nowy typ', '', '', '', d('2026-01-06T10:00:00'), -3, '78', 'opłata X', 'My Trades', '']]
  const l = parseXtbLedger([{ sheet: 'Cash Operations', data: bad }, { sheet: 'Open Positions', data: open }], 'PLN_11111111_x.xlsx')
  it('nierozpoznana transakcja = błąd z numerem wiersza i ID', () => {
    expect(l.unknown[0]).toMatchObject({ level: 'error', where: 'Cash Operations, wiersz 6, ID 77', symbol: 'AAA.PL', amount: -2510 })
    expect(l.tx.find(t => t.extId?.endsWith(':77'))).toBeUndefined()
  })
  it('nieznany typ = zaimportowany warunkowo, do sprawdzenia', () => {
    expect(l.unknown[1]).toMatchObject({ level: 'warning', where: 'Cash Operations, wiersz 7, ID 78', extId: 'xtb:11111111:78' })
    expect(l.tx.find(t => t.extId === 'xtb:11111111:78')?.type).toBe('FEE')
  })
})
