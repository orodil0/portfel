import { describe, expect, it } from 'vitest'
import { dividendPayback } from '../src/core/dividendPayback'
import type { CashEv } from '../src/core/tax'

const ev = (date: string, type: 'DIVIDEND' | 'WHT', pln: number, symbol: string | null = 'BANK.PL', account = 'A'): CashEv =>
  ({ year: +date.slice(0, 4), date: date + 'T10:00:00.000Z', account, wrapper: 'Zwykły', type, symbol: symbol ?? undefined, amount: pln, currency: 'PLN', pln })
const part = (cost: number, firstLot: string, symbol = 'BANK.PL', account = 'A') => ({ account, symbol, cost, firstLot: firstLot + 'T10:00:00.000Z' })

describe('zwrot kosztu otwartej pozycji w dywidendach', () => {
  it('dywidendy netto (po podatku u źródła) od zakupu ÷ koszt', () => {
    const cash = [ev('2023-08-01', 'DIVIDEND', 400), ev('2023-08-01', 'WHT', -76), ev('2024-08-01', 'DIVIDEND', 600), ev('2024-08-01', 'WHT', -114)]
    const r = dividendPayback([part(1000, '2022-05-10')], cash)
    expect(r.net).toBeCloseTo(810, 6)
    expect(r.pct).toBeCloseTo(81, 6)
  })
  it('wypłaty sprzed najstarszego otwartego zakupu, innego waloru, innego rachunku i bez symbolu nie wchodzą', () => {
    const cash = [ev('2020-08-01', 'DIVIDEND', 999), ev('2023-08-01', 'DIVIDEND', 100), ev('2023-08-01', 'DIVIDEND', 50, 'INNA.PL'), ev('2023-08-01', 'DIVIDEND', 70, 'BANK.PL', 'B'), ev('2023-09-01', 'WHT', -30, null)]
    expect(dividendPayback([part(1000, '2022-05-10')], cash)).toEqual({ net: 100, pct: 10 })
  })
  it('wypłata w dniu zakupu wchodzi; ponad 100% gdy dywidendy przekroczyły koszt', () => {
    expect(dividendPayback([part(200, '2023-08-01')], [ev('2023-08-01', 'DIVIDEND', 250)])).toEqual({ net: 250, pct: 125 })
  })
  it('wiersz z kilku części: każda część od własnego zakupu, procent do łącznego kosztu', () => {
    const cash = [ev('2021-06-01', 'DIVIDEND', 100), ev('2021-06-01', 'DIVIDEND', 100, 'BANK.PL', 'B'), ev('2024-06-01', 'DIVIDEND', 40, 'BANK.PL', 'B')]
    expect(dividendPayback([part(500, '2021-01-01'), part(500, '2023-01-01', 'BANK.PL', 'B')], cash).pct).toBeCloseTo(14, 9)
  })
  it('koszt nieznany albo zerowy: kwota jest, procentu nie ma; brak wypłat = 0', () => {
    expect(dividendPayback([part(0, '2022-01-01')], [ev('2023-01-01', 'DIVIDEND', 10)])).toEqual({ net: 10, pct: null })
    expect(dividendPayback([part(300, '2022-01-01')], [ev('2023-01-01', 'DIVIDEND', 10)], false)).toEqual({ net: 10, pct: null })
    expect(dividendPayback([part(300, '2022-01-01')], [])).toEqual({ net: 0, pct: 0 })
  })
  for (const wrapper of ['IKE', 'IKZE', 'OKI']) it(`${wrapper}: bez zapisanego podatku wypłata brutto = netto (żadnej stawki 19%)`, () => {
    const cash = [{ ...ev('2024-08-01', 'DIVIDEND', 500), wrapper }, { ...ev('2025-08-01', 'DIVIDEND', 450), wrapper }]
    expect(dividendPayback([part(1000, '2022-05-10')], cash)).toEqual({ net: 950, pct: 95 })
  })
  it('IKE z papierem zagranicznym: odejmowany tylko podatek faktycznie pobrany u źródła (zapisany w operacjach)', () => {
    const cash = [{ ...ev('2024-08-01', 'DIVIDEND', 200), wrapper: 'IKE' }, { ...ev('2024-08-01', 'WHT', -30), wrapper: 'IKE' }]
    expect(dividendPayback([part(1000, '2022-05-10')], cash)).toEqual({ net: 170, pct: 17 })
  })
  it('rachunek zwykły: netto = wypłata minus zapisany podatek; bez zapisu podatku nic nie jest odejmowane', () => {
    expect(dividendPayback([part(1000, '2022-05-10')], [ev('2024-08-01', 'DIVIDEND', 500), ev('2024-08-01', 'WHT', -95)])).toEqual({ net: 405, pct: 40.5 })
    expect(dividendPayback([part(1000, '2022-05-10')], [ev('2024-08-01', 'DIVIDEND', 405)])).toEqual({ net: 405, pct: 40.5 })
  })
  it('pozycja znana tylko z raportu stanu: liczą się też wypłaty sprzed dnia raportu', () => {
    const cash = [ev('2023-08-01', 'DIVIDEND', 300), ev('2026-08-01', 'DIVIDEND', 100)]
    expect(dividendPayback([{ ...part(1000, '2026-01-31'), fromReport: '2026-01-31T12:00:00.000Z' }], cash)).toEqual({ net: 400, pct: 40 })
    expect(dividendPayback([part(1000, '2026-01-31')], cash)).toEqual({ net: 100, pct: 10 })
  })
})

// #164: wypłaty sprzed sprzedaży części akcji mogły przypadać na sprzedane sztuki – wskaźnik dostaje znacznik `mixed`
const sale = (date: string, symbol = 'BANK.PL', account = 'A') => ({ account, symbol, date: date + 'T10:00:00.000Z' })
describe('znacznik wypłat sprzed sprzedaży (#164)', () => {
  const cash = [ev('2024-08-01', 'DIVIDEND', 150)]
  it('bez sprzedaży i ze sprzedażą przed dywidendą: bez znacznika; ze sprzedażą po dywidendzie: znacznik, liczby bez zmian', () => {
    expect(dividendPayback([part(10000, '2024-01-15')], cash)).toEqual({ net: 150, pct: 1.5 })
    expect(dividendPayback([part(10000, '2024-01-15')], cash, true, [sale('2024-09-01')])).toMatchObject({ mixed: true })
    expect(dividendPayback([part(10000, '2024-01-15')], cash, true, [sale('2024-07-01')])).toEqual({ net: 150, pct: 1.5 })
  })
  it('częściowa sprzedaż po dywidendzie: koszt maleje, procent rośnie, a znacznik ostrzega (150 ÷ 100 = 150%)', () => {
    const r = dividendPayback([part(100, '2024-01-15')], cash, true, [sale('2024-09-01')])
    expect(r.pct).toBeCloseTo(150, 9); expect(r.mixed).toBe(true)
  })
  it('sprzedaż innego waloru, innego rachunku albo sprzed najstarszego otwartego zakupu nie ustawia znacznika', () => {
    expect(dividendPayback([part(100, '2024-01-15')], cash, true, [sale('2024-09-01', 'INNA.PL'), sale('2024-09-01', 'BANK.PL', 'B'), sale('2023-01-01')]).mixed).toBeUndefined()
  })
  it('ponowny zakup po sprzedaży: firstLot to najstarszy otwarty zakup, więc wcześniejsza sprzedaż nie liczy się; późniejsza tak', () => {
    expect(dividendPayback([part(100, '2024-10-01')], [ev('2024-11-01', 'DIVIDEND', 20)], true, [sale('2024-09-01')]).mixed).toBeUndefined()
    expect(dividendPayback([part(100, '2024-10-01')], [ev('2024-11-01', 'DIVIDEND', 20)], true, [sale('2024-12-01')]).mixed).toBe(true)
  })
  it('wiele rachunków: znacznik tylko gdy sprzedaż dotyczy rachunku, z którego jest dywidenda; brak kosztu: kwota bez procentu, znacznik zostaje', () => {
    const two = [part(100, '2024-01-15'), part(100, '2024-01-15', 'BANK.PL', 'B')]
    const c = [ev('2024-08-01', 'DIVIDEND', 10, 'BANK.PL', 'B')]
    expect(dividendPayback(two, c, true, [sale('2024-09-01', 'BANK.PL', 'A')]).mixed).toBeUndefined()
    expect(dividendPayback(two, c, true, [sale('2024-09-01', 'BANK.PL', 'B')]).mixed).toBe(true)
    expect(dividendPayback([part(0, '2024-01-15')], cash, true, [sale('2024-09-01')])).toEqual({ net: 150, pct: null, mixed: true })
  })
})

