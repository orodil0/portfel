import type { Sheet } from '../../src/core/parsers/xtb'

// Fikcyjny eksport w układzie XTB z grudnia 2026 (Cash Operations / Open Positions / Closed Positions).
const d = (s: string) => new Date(s + 'Z')
const H = ['Type', 'Instrument', 'Ticker', 'Category', 'Time', 'Amount', 'ID', 'Comment', 'Product', 'Position ID']
export const cash: unknown[][] = [['Account number', '11111111'], [], [], [], H,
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
export const open: unknown[][] = [['Account number', '11111111'], ['Open Positions', ''], ['Data as of report generated', d('2026-12-15T16:00:00')],
  ['Product', 'Metric', 'Amount', 'Currency'], ['My Trades', 'Open position value', 3000, 'PLN'], [],
  ['Product', 'Instrument/Position', 'Ticker', 'Category', 'Type', 'Volume', 'Value'],
  ['My Trades', 'Firma A', 'AAA.PL', 'STOCK', '', 13, 3000], ['My Trades', '901', 'AAA.PL', '', 'BUY', 10, 2300], ['My Trades', '900', 'AAA.PL', '', 'BUY', 3, 700]]
export const sheets: Sheet[] = [{ sheet: 'Closed Positions', data: [] }, { sheet: 'Cash Operations', data: cash }, { sheet: 'Open Positions', data: open }]

