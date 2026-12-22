import { describe, it, expect } from 'vitest'
import { TaxEngine, type DivSource } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Tx } from '../src/core/types'

// Dane zmyślone.
const A = 'B|1'
const accounts = new Map<string, Account>([[A, { key: A, broker: 'B', number: '1', label: 'Zwykły', wrapper: 'Zwykły' }], ['B|2', { key: 'B|2', broker: 'B', number: '2', label: 'IKE', wrapper: 'IKE' }]])
const b = { account: A, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const fx = new FX({}, { EUR: 4, USD: 4 }, null)
const engine = (tx: Tx[], src: Record<string, DivSource> = {}) => new TaxEngine(tx, accounts, fx, new Map(), [], src)
const div = (symbol: string | undefined, amount: number, currency = 'PLN', date = '2026-01-02'): Tx => ({ ...b, date, type: 'DIVIDEND', symbol, amount, currency })
const wht = (symbol: string | undefined, amount: number, currency = 'PLN', date = '2026-01-02'): Tx => ({ ...b, date, type: 'WHT', symbol, amount, currency })

describe('#61: źródło dywidendy to jawna decyzja, nie waluta wypłaty', () => {
  it('walor bez żadnej przesłanki (bez ISIN i końcówki giełdy) wypłacony w PLN: źródło do potwierdzenia, bez zerowej dopłaty', () => {
    const e = engine([div('XYZ', 100)])
    expect(e.dividends(2026)[0]).toMatchObject({ source: null, basis: 'brak danych', domestic: false, due: null })
    expect(e.dividendIssues(2026)).toMatchObject([{ symbol: 'XYZ', kind: 'źródło do potwierdzenia', amount: 100 }])
    expect(e.pit38(2026)).toMatchObject({ taxDividends: 0, dividendsToVerify: 1 })
  })
  it('decyzja użytkownika rozstrzyga: zagranica → dopłata 19 zł, Polska → 0 zł', () => {
    expect(engine([div('XYZ.US', 100)], { 'XYZ.US': 'zagranica' }).dividends(2026)[0]).toMatchObject({ source: 'zagranica', basis: 'użytkownik', due: 19 })
    const pl = engine([div('XYZ.US', 100)], { 'XYZ.US': 'PL' })
    expect(pl.dividends(2026)[0]).toMatchObject({ source: 'PL', due: 0 })
    expect(pl.pit38(2026).dividendsToVerify).toBe(0)
  })
  it('propozycje z jawną podstawą: symbol GPW w PLN = Polska, wypłata w walucie obcej = zagranica; użytkownik może odwrócić', () => {
    const e = engine([div('AAA.PL', 100), wht('AAA.PL', -19), div('BBB.DE', 100, 'EUR'), wht('BBB.DE', -15, 'EUR')])
    const [pl, de] = e.dividends(2026)
    expect(pl).toMatchObject({ source: 'PL', basis: 'symbol GPW (.PL), pobrany podatek 19%', due: 0 })
    expect(de).toMatchObject({ source: 'zagranica', basis: 'giełda zagraniczna (.DE)' })
    expect(de.due).toBeCloseTo(0.19 * 400 - 60)
    expect(e.dividendIssues(2026)).toEqual([])
    expect(engine([div('AAA.PL', 100)], { 'AAA.PL': 'zagranica' }).dividends(2026)[0].due).toBe(19) // zagraniczny emitent notowany na GPW
  })
  it('sam podatek, podatek bez symbolu i dywidenda bez symbolu są widoczne jako nieuzgodnione', () => {
    const e = engine([wht('CCC.US', -5), wht(undefined, -7), div(undefined, 50)])
    expect(e.dividendIssues(2026).map(i => [i.symbol, i.kind, i.amount]).sort()).toEqual([
      ['CCC.US', 'podatek bez dywidendy', -5], [null, 'dywidenda bez symbolu', 50]].sort())
    // podatek bez symbolu łączy się z dywidendą bez symbolu na tym samym rachunku – nadal jako jedna pozycja do sprawdzenia
    expect(engine([wht(undefined, -7)]).dividendIssues(2026)).toMatchObject([{ symbol: null, kind: 'podatek bez symbolu', amount: -7 }])
  })
  it('podatek pobrany od innego waloru nie obniża dopłaty', () => {
    const e = engine([div('BBB.DE', 100, 'EUR'), wht('DDD.DE', -50, 'EUR')])
    expect(e.dividends(2026).find(d => d.symbol === 'BBB.DE')!.due).toBeCloseTo(76)
  })
})

describe('#62: lata do wyboru w widoku podatku', () => {
  it('rok z samą dywidendą, samym pobranym podatkiem albo opłatą jest na liście; rachunki IKE nie dodają lat', () => {
    const e = engine([div('BBB.DE', 100, 'EUR', '2025-02-01'), wht('AAA.PL', -19, 'PLN', '2024-03-01'), { ...b, date: '2023-05-05', type: 'FEE', amount: -3 },
      { ...b, account: 'B|2', date: '2021-05-05', type: 'DIVIDEND', symbol: 'AAA.PL', amount: 10 },
      { ...b, date: '2022-01-03', type: 'BUY', symbol: 'AAA.PL', quantity: 1, price: 10 }, { ...b, date: '2022-06-03', type: 'SELL', symbol: 'AAA.PL', quantity: 1, price: 12 }])
    expect(e.taxYears(2026)).toEqual([2026, 2025, 2024, 2023, 2022])
    expect(e.dividends(2025)[0].due).toBeCloseTo(76)
  })
  it('pusta baza: tylko bieżący rok', () => { expect(engine([]).taxYears(2026)).toEqual([2026]) })
})

describe('A07: propozycja źródła dywidendy – ISIN, giełda, stawka pobranego podatku', () => {
  const buy = (symbol: string, isin: string, account = A): Tx => ({ ...b, account, date: '2025-05-05', type: 'BUY', symbol, quantity: 1, price: 10, isin })
  it('symbol .PL, brutto 100 zł, pobrane 15 zł, bez ISIN: źródło do sprawdzenia, licznik +1, dopłata nieustalona', () => {
    const e = engine([div('ZAGR.PL', 100), wht('ZAGR.PL', -15)])
    expect(e.dividends(2026)[0]).toMatchObject({ source: null, basis: 'symbol GPW, pobrany podatek 15%', domestic: false, due: null })
    expect(e.dividendIssues(2026)).toEqual([{ account: A, label: 'Zwykły', symbol: 'ZAGR.PL', amount: 100, kind: 'źródło do potwierdzenia', note: 'symbol GPW, pobrany podatek 15%' }])
    expect(e.pit38(2026)).toMatchObject({ taxDividends: 0, dividendsToVerify: 1 })
    expect(engine([div('ZAGR.PL', 100), wht('ZAGR.PL', -15)], { 'ZAGR.PL': 'zagranica' }).dividends(2026)[0].due).toBe(4)
  })
  it('symbol .PL bez pobranego podatku też jest do sprawdzenia (0%); granice 18,5% i 19,5% należą do „Polska”', () => {
    expect(engine([div('AAA.PL', 100)]).dividends(2026)[0]).toMatchObject({ source: null, basis: 'symbol GPW, pobrany podatek 0%' })
    expect(engine([div('AAA.PL', 200), wht('AAA.PL', -37)]).dividends(2026)[0]).toMatchObject({ source: 'PL', basis: 'symbol GPW (.PL), pobrany podatek 18,5%' })
    expect(engine([div('AAA.PL', 200), wht('AAA.PL', -39)]).dividends(2026)[0].source).toBe('PL')
    expect(engine([div('AAA.PL', 200), wht('AAA.PL', -39.2)]).dividends(2026)[0].source).toBeNull()
    expect(engine([div('AAA.PL', 200), wht('AAA.PL', -36.8)]).dividends(2026)[0].source).toBeNull()
  })
  it('mała wypłata krajowa: podatek 19% zaokrąglony do pełnych złotych (10 zł → 2 zł) to nadal Polska; 15% w groszach (1,50 zł) – do sprawdzenia', () => {
    expect(engine([div('AAA.PL', 10), wht('AAA.PL', -2)]).dividends(2026)[0]).toMatchObject({ source: 'PL', basis: 'symbol GPW (.PL), pobrany podatek 20%' })
    expect(engine([div('AAA.PL', 3.2), wht('AAA.PL', -1), div('AAA.PL', 3.2, 'PLN', '2026-07-02'), wht('AAA.PL', -1, 'PLN', '2026-07-02')]).dividends(2026)[0].source).toBe('PL')
    expect(engine([div('AAA.PL', 10), wht('AAA.PL', -1.5)]).dividends(2026)[0].source).toBeNull()
    expect(engine([div('AAA.PL', 100), wht('AAA.PL', -15)]).dividends(2026)[0].source).toBeNull()
  })
  it('symbol .US, wypłata w zł, brutto 100 zł, pobrane 15 zł: zagranica, dopłata 4,00 zł', () => {
    const e = engine([div('XYZ.US', 100), wht('XYZ.US', -15)])
    expect(e.dividends(2026)[0]).toMatchObject({ source: 'zagranica', basis: 'giełda zagraniczna (.US)', due: 4 })
    expect(e.pit38(2026)).toMatchObject({ taxDividends: 4, dividendsToVerify: 0 })
  })
  it('symbol .PL z ISIN LU…: zagranica; symbol .PL z ISIN PL… i 19%: Polska, dopłata 0; symbol .UK z ISIN IE…: zagranica', () => {
    expect(engine([buy('ZAGR.PL', 'LU0000000001'), div('ZAGR.PL', 100), wht('ZAGR.PL', -15)]).dividends(2026)[0]).toMatchObject({ source: 'zagranica', basis: 'ISIN (kraj LU)', due: 4 })
    expect(engine([buy('KRAJ.PL', 'PLKRAJ000017'), div('KRAJ.PL', 100), wht('KRAJ.PL', -19)]).dividends(2026)[0]).toMatchObject({ source: 'PL', basis: 'ISIN (kraj PL)', due: 0 })
    expect(engine([buy('ETF.UK', 'IE00B0000001'), div('ETF.UK', 100)]).dividends(2026)[0]).toMatchObject({ source: 'zagranica', basis: 'ISIN (kraj IE)', due: 19 })
  })
  it('ISIN z operacji na innym rachunku też się liczy; dwa różne ISIN dla symbolu (#68) wyłączają tę przesłankę', () => {
    expect(engine([buy('ZAGR.PL', 'LU0000000001', 'B|2'), div('ZAGR.PL', 100), wht('ZAGR.PL', -19)]).dividends(2026)[0]).toMatchObject({ source: 'zagranica', basis: 'ISIN (kraj LU)' })
    const two = engine([buy('ZAGR.PL', 'LU0000000001'), buy('ZAGR.PL', 'PLKRAJ000017'), div('ZAGR.PL', 100), wht('ZAGR.PL', -19)])
    expect(two.dividends(2026)[0]).toMatchObject({ source: 'PL', basis: 'symbol GPW (.PL), pobrany podatek 19%' })
    // ISIN z rachunku wypłaty ma pierwszeństwo przed innym ISIN tego symbolu na drugim rachunku
    expect(engine([buy('ZAGR.PL', 'LU0000000001'), buy('ZAGR.PL', 'PLKRAJ000017', 'B|2'), div('ZAGR.PL', 100)]).dividends(2026)[0].basis).toBe('ISIN (kraj LU)')
  })
  it('wybór użytkownika wygrywa z każdą przesłanką; wypłata w walucie obcej bez innych przesłanek = zagranica', () => {
    expect(engine([buy('ZAGR.PL', 'LU0000000001'), div('ZAGR.PL', 100)], { 'ZAGR.PL': 'PL' }).dividends(2026)[0]).toMatchObject({ source: 'PL', basis: 'użytkownik', due: 0 })
    expect(engine([div('ABC', 100, 'USD')]).dividends(2026)[0]).toMatchObject({ source: 'zagranica', basis: 'wypłata w walucie obcej' })
  })
})
