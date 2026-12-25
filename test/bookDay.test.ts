import { describe, expect, it } from 'vitest'
import { bookTx, warsawWall } from '../src/core/bookDay'
import { parseCsv } from '../src/core/parsers/csv'
import { warsawIso } from '../src/core/warsaw'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Tx } from '../src/core/types'

// #52: dzień operacji w czasie polskim, reguła per źródło. Dane fikcyjne.
const acc: Account = { key: 'D|a', broker: 'D', number: 'a', label: 'D', wrapper: 'Zwykły' }
const b = { account: 'D|a', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 100 }
const tx = (date: string, source: Tx['source'], type: Tx['type'] = 'DIVIDEND'): Tx => ({ ...b, date, source, type, symbol: 'AAA.PL' })

describe('#52: czas ścienny w Polsce', () => {
  it('zima +1 h, lato +2 h, milisekundy zostają; błędna data bez zmian', () => {
    expect(warsawWall('2025-12-31T23:30:00.000Z')).toBe('2026-01-01T00:30:00.000Z')
    expect(warsawWall('2026-06-30T22:15:45.123Z')).toBe('2026-07-01T00:15:45.123Z')
    expect(warsawWall('2026-01-01T12:00:00.000Z')).toBe('2026-01-01T13:00:00.000Z')
    expect(warsawWall('nie-data')).toBe('nie-data')
  })
  it('zmiana czasu: noc 29.03.2026 (02:00 → 03:00) i 25.10.2026 (03:00 → 02:00)', () => {
    expect(warsawWall('2026-03-29T00:59:59.000Z')).toBe('2026-03-29T01:59:59.000Z')
    expect(warsawWall('2026-03-29T01:00:00.000Z')).toBe('2026-03-29T03:00:00.000Z')
    expect(warsawWall('2026-10-24T22:30:00.000Z')).toBe('2026-10-25T00:30:00.000Z')
    expect(warsawWall('2026-10-25T01:30:00.000Z')).toBe('2026-10-25T02:30:00.000Z')
  })
  it('odwrotność zapisu mBanku: godzina z pliku wraca co do sekundy', () => {
    for (const [d, t] of [['2026-01-01', '00:30:00'], ['2026-07-15', '23:59:59'], ['2026-03-29', '03:30:00']]) expect(warsawWall(warsawIso(d, t))).toBe(`${d}T${t}.000Z`)
  })
})

describe('#52: reguła per źródło', () => {
  it('mBank, CSV i formularz: chwila UTC → dzień polski; XTB i bilans otwarcia bez zmian', () => {
    const out = bookTx([tx('2025-12-31T23:30:00.000Z', 'mbank'), tx('2025-12-31T23:30:00.000Z', 'csv'), tx('2025-12-31T23:30:00.000Z', 'manual'), tx('2025-12-31T23:30:00.000Z', 'xtb'), tx('2025-12-31T23:30:00.000Z', 'opening')])
    expect(out.map(t => t.date.slice(0, 10))).toEqual(['2026-01-01', '2026-01-01', '2026-01-01', '2025-12-31', '2025-12-31'])
    expect(out.map(t => t.at)).toEqual(['2025-12-31T23:30:00.000Z', '2025-12-31T23:30:00.000Z', '2025-12-31T23:30:00.000Z', undefined, undefined])
  })
  it('wejście nie jest zmieniane; ponowne przeliczenie zapisu z bazy daje to samo', () => {
    const src = [tx('2025-12-31T23:30:00.000Z', 'csv')]
    const once = bookTx(src)
    expect(src[0].date).toBe('2025-12-31T23:30:00.000Z')
    expect(bookTx(src)).toEqual(once)
  })
  it('lista przesuniętych dni: tylko wpisy między północą a 1:00 zimą lub 2:00 latem', () => {
    const moved = bookTx([tx('2025-12-31T23:30:00.000Z', 'csv'), tx('2026-01-01T11:00:00.000Z', 'csv'), tx('2026-06-30T22:15:00.000Z', 'mbank'), tx('2026-06-30T21:59:00.000Z', 'mbank'), tx('2026-06-30T23:30:00.000Z', 'xtb')]).filter(t => t.at && t.at.slice(0, 10) !== t.date.slice(0, 10))
    expect(moved.map(t => [t.at!.slice(0, 10), t.date.slice(0, 10)])).toEqual([['2025-12-31', '2026-01-01'], ['2026-06-30', '2026-07-01']])
  })
  it('przykład audytora: wiersz CSV z 1 stycznia 2026 00:30 trafia do roku 2026 (strefa urządzenia = Polska)', () => {
    const [row] = parseCsv('data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n2026-01-01 00:30:00;D;a;DIVIDEND;AAA.PL;;;PLN;;100\n')
    const { broker: _b, number: _n, ...rest } = row
    const stored = { ...rest, account: 'D|a', source: 'csv' as const }
    const e = (list: Tx[]) => new TaxEngine(list, new Map([[acc.key, acc]]), new FX({}, {}), new Map(), [])
    if ((globalThis as any).process?.env?.TZ === 'Europe/Warsaw' || new Date('2026-01-01T00:30:00').toISOString() === '2025-12-31T23:30:00.000Z') {
      expect(stored.date).toBe('2025-12-31T23:30:00.000Z')
      expect(e([stored]).cash[0].year).toBe(2025) // tak było: rok z zapisu UTC
    }
    const booked = bookTx([tx('2025-12-31T23:30:00.000Z', 'csv')])
    expect(e(booked).cash[0].year).toBe(2026)
    expect(e(booked).cash[0].date.slice(0, 10)).toBe('2026-01-01')
  })
})
