/** Audyt #93 (po #150): początek okresu „Max” – gotówka i raporty niezależnie od notowań. */
import { describe, expect, it } from 'vitest'
import { pricedFrom, trendRange } from '../src/core/trendRange'
import { sampleDates, withFlowDays } from '../src/core/history'

const today = '2026-12-19'
describe('#93: zakres wykresu bez notowań', () => {
  it('próba audytora: A sama wpłata z 1.06.2026, B wycena z 1.02.2025 – A od wpłaty, B od wyceny, A+B od 1.02.2025', () => {
    expect(trendRange({ today, firstTx: '2026-06-01' }).earliest).toBe('2026-06-01')
    expect(trendRange({ today, firstRep: '2025-02-01' }).earliest).toBe('2025-02-01')
    expect(trendRange({ today, firstTx: '2026-06-01', firstRep: '2025-02-01' }).earliest).toBe('2025-02-01')
    // notowania innych papierów (np. benchmark w tej samej paczce) niczego tu nie ograniczają
    expect(trendRange({ today, firstTx: '2026-06-01', firstRep: '2025-02-01', coverage: '2026-11-01' }).earliest).toBe('2025-02-01')
  })
  it('bez zmian dla papierów: zasięg notowań ogranicza operacje i – gdy operacje są starsze niż notowania – także raporty', () => {
    expect(trendRange({ today, firstTx: '2024-01-10', pricedFrom: '2024-01-10', coverage: '2025-03-01' }).earliest).toBe('2025-03-01')
    expect(trendRange({ today, firstTx: '2024-01-10', pricedFrom: '2024-01-10', coverage: '2023-01-01' }).earliest).toBe('2024-01-10')
    expect(trendRange({ today, firstTx: '2024-01-10', pricedFrom: '2024-01-10', coverage: '2025-03-01', firstRep: '2023-05-01' }).earliest).toBe('2025-03-01')
    expect(trendRange({ today, firstTx: '2025-06-10', pricedFrom: '2025-06-10', coverage: '2025-03-01', firstRep: '2023-05-01' }).earliest).toBe('2023-05-01')
    expect(trendRange({ today, firstTx: '2024-01-10', pricedFrom: '2024-01-10' }).earliest).toBe(today) // papiery bez żadnych notowań: jak dotąd
    expect(trendRange({ today, firstRep: '2025-02-01', firstBond: '2024-07-01' }).earliest).toBe('2024-07-01')
  })
  const t = (account: string, date: string, type: string, extra: Record<string, unknown> = {}) => ({ account, date: date + 'T10:00:00.000Z', type, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual', ...extra }) as any
  const all = () => true
  it('weryfikacja f73a015: pozycja kupiona i sprzedana tego samego dnia nie wymaga cen – zakres identyczny jak bez niej', () => {
    const cash = [t('A', '2026-06-01', 'DEPOSIT', { amount: 2000 })]
    const day = [...cash, t('A', '2026-06-02', 'BUY', { symbol: 'ABC', quantity: 1, price: 100, id: 2 }), t('A', '2026-06-02', 'SELL', { symbol: 'ABC', quantity: 1, price: 100, id: 3 })]
    expect(pricedFrom(cash, all)).toEqual({ from: undefined, symbols: new Set() })
    expect(pricedFrom(day, all)).toEqual({ from: undefined, symbols: new Set() })
    const base = trendRange({ today, firstTx: '2026-06-01', pricedFrom: pricedFrom(cash, all).from, firstRep: '2025-02-01' })
    expect(trendRange({ today, firstTx: '2026-06-01', pricedFrom: pricedFrom(day, all).from, firstRep: '2025-02-01' })).toEqual(base)
    expect(base.earliest).toBe('2025-02-01')
    // sam rachunek A, bez raportów: od wpłaty
    expect(trendRange({ today, firstTx: '2026-06-01', pricedFrom: pricedFrom(day, all).from }).earliest).toBe('2026-06-01')
  })
  it('pierwszy dzień z papierami na koniec dnia: sprzedaż następnego dnia, częściowa sprzedaż tego samego dnia, podział, inny rachunek poza widokiem', () => {
    const buy = (d: string, q = 1, account = 'A') => t(account, d, 'BUY', { symbol: 'ABC', quantity: q, price: 100 }), sell = (d: string, q = 1) => t('A', d, 'SELL', { symbol: 'ABC', quantity: q, price: 100 })
    expect(pricedFrom([buy('2026-06-02'), sell('2026-06-03')], all)).toEqual({ from: '2026-06-02', symbols: new Set(['ABC']) })
    expect(pricedFrom([buy('2026-06-02', 2), sell('2026-06-02', 1)], all).from).toBe('2026-06-02')
    expect(pricedFrom([buy('2026-06-02'), sell('2026-06-02'), buy('2026-07-01')], all).from).toBe('2026-07-01')
    expect(pricedFrom([buy('2026-06-02', 1, 'B')], a => a === 'A').from).toBeUndefined()
    // podział następnego dnia i sprzedaż wszystkich nowych sztuk dzień później: papiery były trzymane od zakupu
    expect(pricedFrom([buy('2026-06-02'), t('A', '2026-06-03', 'SPLIT', { symbol: 'ABC', quantity: 10 }), sell('2026-06-04', 10)], all).from).toBe('2026-06-02')
  })
  it('pozycja otwarta bez notowań: wcześniejsza historia (gotówka, raporty) zostaje, okres bez ceny jest wskazany osobno', () => {
    const r = trendRange({ today, firstTx: '2026-06-01', pricedFrom: '2026-06-02', firstRep: '2025-02-01' })
    expect(r).toEqual({ earliest: '2025-02-01', cov: '2026-06-01', unquotedFrom: '2026-06-02' })
    // sama gotówka dzień przed zakupem też jest znaną historią
    expect(trendRange({ today, firstTx: '2026-06-01', pricedFrom: '2026-06-02' })).toEqual({ earliest: '2026-06-01', cov: '2026-06-01', unquotedFrom: '2026-06-02' })
    // notowania zaczynają się po pierwszym dniu z papierami: jak dotąd początek od zasięgu notowań
    expect(trendRange({ today, firstTx: '2026-06-01', pricedFrom: '2026-06-02', coverage: '2026-09-01', firstRep: '2025-02-01' }).earliest).toBe('2026-09-01')
    // notowania sięgają pierwszego dnia z papierami: bez ograniczenia
    expect(trendRange({ today, firstTx: '2026-06-01', pricedFrom: '2026-06-02', coverage: '2026-06-02', firstRep: '2025-02-01' })).toEqual({ earliest: '2025-02-01', cov: '2026-06-01' })
    // gotówka wcześniejsza niż notowania, papiery kupione już w zasięgu notowań: gotówka nie jest przycinana
    expect(trendRange({ today, firstTx: '2024-01-10', pricedFrom: '2025-06-01', coverage: '2025-03-01' }).earliest).toBe('2024-01-10')
  })
  it('dni wycen z raportów zostają w próbkach także przy kroku co 7 dni', () => {
    const dates = withFlowDays(sampleDates('2023-01-01', today, 7), ['2025-02-01', '2026-12-10'])
    expect(dates).toContain('2025-02-01'); expect(dates).toContain('2026-12-10')
  })
})
