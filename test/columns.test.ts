import { describe, expect, it } from 'vitest'
import { learnAliases, matchHeader, norm, toDate, toNum } from '../src/core/parsers/columns'
import { parseXtbLedger, reconcileXtb, resolveXtb, XTB_CASH, XtbLayoutError } from '../src/core/parsers/xtbLedger'
import type { Sheet } from '../src/core/parsers/xtb'

// Fikcyjne pliki w różnych układach eksportu XTB.
const d = (s: string) => new Date(s + 'Z')

describe('pomocnicze', () => {
  it('normalizacja nagłówków bez polskich znaków i interpunkcji', () => {
    expect(norm(' Kwota [PLN] ')).toBe('kwota pln'); expect(norm('Wpłata IKE')).toBe('wplata ike'); expect(norm('Open Time (UTC)')).toBe('open time utc')
  })
  it('liczby i daty z tekstu', () => {
    expect(toNum('1 234,56')).toBe(1234.56); expect(toNum('-2,510.00')).toBe(-2510); expect(toNum(-3)).toBe(-3)
    expect(toDate('14.12.2026 10:05')?.toISOString()).toBe('2026-12-14T10:05:00.000Z')
    expect(toDate('2026-01-02 08:00:01')?.toISOString()).toBe('2026-01-02T08:00:01.000Z')
  })
  it('dokładna nazwa wygrywa z podobną, kolumna użyta raz', () => {
    const m = matchHeader(['ID', 'Position ID', 'Type', 'Time', 'Amount', 'Comment'], XTB_CASH.fields, {}, 'xtb.cash')
    expect(m.cols).toMatchObject({ id: 0, position: 1, type: 2, time: 3, amount: 4, comment: 5 })
    expect(m.unsure).toEqual([])
  })
})

describe('eksport IKE (nazwa pliku IKE_…, brak waluty, inny numer w arkuszu pozycji)', () => {
  const H = ['Type', 'Instrument', 'Ticker', 'Category', 'Time', 'Amount', 'ID', 'Comment', 'Product', 'Position ID']
  const cash = [['Account number', '33333333'], [], [], [], H,
    ['IKE deposit', '', '', '', d('2026-01-02T10:00:00'), 1000, '1', 'Transfer in', 'IKE', ''],
    ['Stock purchase', 'ETF A', 'AAA.PL', 'ETF', d('2026-01-05T10:00:00'), -500, '2', 'OPEN BUY 4.5/4.5 @ 111.11', 'IKE', '9'],
    ['Stocks/ETF sale', 'ETF A', 'AAA.PL', 'ETF', d('2026-02-05T10:00:00'), 120, '3', 'CLOSE BUY 1/4.5 @ 120.00', 'IKE', '9'],
    ['Total', null, null, null, null, 620, null, null, null, null]]
  const open = [['Account number', '999'], ['Open Positions', ''], ['Data as of report generated', d('2026-12-16T09:00:00')],
    ['Product', 'Metric', 'Amount', 'Currency'], ['IKE', 'Open position value', 400, ''], [],
    ['Product', 'Instrument/Position', 'Ticker', 'Category', 'Type', 'Volume', 'Value'],
    ['IKE', 'ETF A', 'AAA.PL', 'ETF', '', 3.5, 400], ['IKE', '9', 'AAA.PL', '', 'BUY', 3.5, 400]]
  const sheets: Sheet[] = [{ sheet: 'Closed Positions', data: [] }, { sheet: 'Cash Operations', data: cash }, { sheet: 'Open Positions', data: open }]
  const l = parseXtbLedger(sheets, 'IKE_33333333_2006-01-01_2026-12-16.xlsx')
  it('rachunek z arkusza operacji, waluta PLN, propozycja IKE', () => {
    expect([l.number, l.currency, l.wrapper]).toEqual(['33333333', 'PLN', 'IKE'])
    expect(l.tx.map(t => t.type)).toEqual(['DEPOSIT', 'BUY', 'SELL'])
    expect(l.unknown).toEqual([])
    expect(reconcileXtb(l)).toMatchObject({ diffs: [], cashDiff: 0 })
  })
})

describe('starszy / polski układ: inne nazwy, kolejność, nagłówek w kolumnie B, daty i kwoty jako tekst', () => {
  const cash = [['', 'Numer rachunku', '44444444'], ['', 'Waluta', 'PLN'], [],
    ['', 'ID', 'Typ', 'Czas', 'Komentarz', 'Symbol', 'Kwota'],
    ['', '11', 'Wpłata', '02.01.2026 10:00', 'wpłata', '', '1 000,00'],
    ['', '12', 'Zakup akcji', '05.01.2026 10:00', 'OPEN BUY 10 @ 50.00', 'BBB.PL', '-500,00'],
    ['', '', 'Suma', '', '', '', '500,00']]
  const sheets: Sheet[] = [{ sheet: 'Operacje gotówkowe', data: cash }]
  it('rozpoznaje bez pytania', () => {
    const r = resolveXtb(sheets, 'eksport.xlsx')
    expect('layout' in r && r.layout).toMatchObject({ number: '44444444', currency: 'PLN', open: null, cash: { sheet: 'Operacje gotówkowe', header: 3 } })
    const l = parseXtbLedger(sheets, 'eksport.xlsx')
    expect(l.tx.map(t => [t.type, t.symbol, t.quantity, t.price, t.amount])).toEqual([['DEPOSIT', undefined, 0, 0, 1000], ['BUY', 'BBB.PL', 10, 50, 0]])
    expect(l.reportedCash).toBe(500)
  })
})

describe('wątpliwości: pytamy użytkownika i zapamiętujemy wybór', () => {
  const cash = [['Account number', '55555555'], [],
    ['Type', 'Time', 'Kwota [PLN]', 'Uwagi', 'ID'],
    ['Deposit', d('2026-01-02T10:00:00'), 100, 'x', '1']]
  const sheets: Sheet[] = [{ sheet: 'Arkusz1', data: cash }]
  it('podobna nazwa = niepewne, brak komentarza = brakujące; nic nie importujemy', () => {
    const r = resolveXtb(sheets, 'PLN_55555555_x.xlsx')
    expect('need' in r).toBe(true)
    if (!('need' in r)) return
    expect(r.need.recognized).toBe(true)
    expect(r.need.unsure.cash).toContain('amount')
    expect(r.need.missing.cash).toEqual(['comment'])
    expect(() => parseXtbLedger(sheets, 'PLN_55555555_x.xlsx')).toThrow(XtbLayoutError)
  })
  it('wybór użytkownika → import, a zapamiętane nazwy działają przy kolejnym pliku', () => {
    const pick = { cash: { sheet: 'Arkusz1', header: 2, cols: { type: 0, time: 1, amount: 2, comment: 3, id: 4 } } }
    const r = resolveXtb(sheets, 'PLN_55555555_x.xlsx', {}, pick)
    expect('layout' in r).toBe(true)
    if (!('layout' in r)) return
    expect(parseXtbLedger(sheets, 'x', r.layout).tx[0]).toMatchObject({ type: 'DEPOSIT', amount: 100, account: 'XTB|55555555' })
    const aliases = learnAliases({}, 'xtb', XTB_CASH, sheets, r.layout.cash)
    expect(aliases['xtb.cash.comment']).toEqual(['uwagi'])
    const again = resolveXtb(sheets, 'PLN_55555555_y.xlsx', aliases)
    expect('layout' in again && again.layout.cash.cols).toMatchObject({ amount: 2, comment: 3 })
  })
  it('zupełnie inny plik = pytanie o format', () => {
    const r = resolveXtb([{ sheet: 'Dane', data: [['Imię', 'Nazwisko'], ['A', 'B']] }], 'lista.xlsx')
    expect('need' in r && r.need.recognized).toBe(false)
  })
})
