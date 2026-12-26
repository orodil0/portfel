import { setPaperNames } from '../src/core/paperId'
import { paperNames, type SymbolSplits } from '../src/core/symbolSplit'
import { describe, it, expect, vi } from 'vitest'
import { marketOf, settleDay, settlementOf, settlesNextYear } from '../src/core/settlement'

describe('dzień rozrachunku na przełomie roku', () => {
  it('GPW 2026: sesja 28.12 rozlicza się 30.12, sesje 29 i 30.12 dopiero 4 i 5.01.2027 (31.12 i 1.01 bez rozrachunku)', () => {
    expect(settleDay('2026-12-28', 'PL')).toBe('2026-12-30')
    expect(settleDay('2026-12-29', 'PL')).toBe('2027-01-04')
    expect(settleDay('2026-12-30', 'PL')).toBe('2027-01-05')
    expect(settleDay('2026-12-23', 'PL')).toBe('2026-12-29')
  })
  it('USA (T+1): 30.12 rozlicza się 31.12, sesja 31.12 dopiero 4.01.2027', () => {
    expect(settleDay('2026-12-30', 'US')).toBe('2026-12-31')
    expect(settleDay('2026-12-31', 'US')).toBe('2027-01-04')
    expect(settleDay('2024-05-24', 'US')).toBe('2024-05-29') // przed zmianą na T+1: T+2, a 27.05 to Memorial Day
  })
  it('Europa (T+2): 29.12 rozlicza się 31.12, sesja 30.12 dopiero 4.01.2027', () => {
    expect(settleDay('2026-12-29', 'EU')).toBe('2026-12-31')
    expect(settleDay('2026-12-30', 'EU')).toBe('2027-01-04')
  })
  it('od 11.10.2027 GPW i Europa rozliczają w T+1', () => {
    expect(settleDay('2027-10-08', 'PL')).toBe('2027-10-12')
    expect(settleDay('2027-10-11', 'PL')).toBe('2027-10-12')
    expect(settleDay('2027-12-30', 'PL')).toBe('2028-01-03')
    expect(settleDay('2027-12-29', 'PL')).toBe('2027-12-30')
  })
  it('rynek z końcówki symbolu, a bez niej z waluty', () => {
    expect([marketOf('CDR.PL', 'PLN'), marketOf('AAPL.US', 'USD'), marketOf('IWDA.NL', 'EUR'), marketOf('XYZ', 'PLN'), marketOf('XYZ', 'USD'), marketOf(undefined, 'EUR')]).toEqual(['PL', 'US', 'EU', 'PL', 'US', 'EU'])
  })
  it('settlesNextYear: tylko sprzedaże, których rozrachunek przechodzi na kolejny rok', () => {
    expect(settlesNextYear({ date: '2026-12-28T10:00:00', symbol: 'CDR.PL', currency: 'PLN' })).toBeNull()
    expect(settlesNextYear({ date: '2026-12-29T10:00:00', symbol: 'CDR.PL', currency: 'PLN' })).toBe('2027-01-04')
    expect(settlesNextYear({ date: '2026-12-30', symbol: 'AAPL.US', currency: 'USD' })).toBeNull()
    expect(settlesNextYear({ date: '2026-12-30', symbol: 'IWDA.NL', currency: 'EUR' })).toBe('2027-01-04')
    expect(settlesNextYear({ date: '2026-06-30', symbol: 'CDR.PL', currency: 'PLN' })).toBeNull()
  })
  it('obligacje detaliczne i aktywa kwotowe nie są sprzedawane na sesji – bez dnia rozrachunku', () => {
    expect(settlesNextYear({ date: '2026-12-30', symbol: 'EDO1036', currency: 'PLN' })).toBeNull()
    expect(settlesNextYear({ date: '2026-12-30', symbol: 'TOZ0128', currency: 'PLN' })).toBeNull()
    expect(settlesNextYear({ date: '2026-12-30', symbol: '@Lokata', currency: 'PLN' })).toBeNull()
    expect(settlesNextYear({ date: '2026-12-30', symbol: 'EDOX.PL', currency: 'PLN' })).toBe('2027-01-05')
  })
})

import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Tx } from '../src/core/types'

describe('sprzedaże z przełomu roku w silniku podatkowym: rok według dnia rozrachunku', () => {
  const acc = (key: string, wrapper: Account['wrapper'] = 'Zwykły'): Account => ({ key, broker: key.split('|')[0], number: key, label: key, wrapper })
  const accounts = new Map([acc('Test|1'), acc('IKE|3', 'IKE')].map(a => [a.key, a]))
  const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
  const buy = (account: string, symbol: string): Tx => ({ ...b, account, date: '2026-01-10', type: 'BUY', symbol, quantity: 3, price: 100 })
  const sell = (account: string, symbol: string, date: string, price: number): Tx => ({ ...b, account, date, type: 'SELL', symbol, quantity: 1, price })
  const e = new TaxEngine([buy('Test|1', 'AAA.PL'), buy('IKE|3', 'AAA.PL'),
    sell('Test|1', 'AAA.PL', '2026-12-28', 150), sell('Test|1', 'AAA.PL', '2026-12-29', 160), sell('Test|1', 'AAA.PL', '2026-12-30', 90), sell('IKE|3', 'AAA.PL', '2026-12-30', 500)],
  accounts, new FX({}, {}), new Map(), [], {})

  it('rok 2026: dwie sprzedaże (29 i 30.12) z rozrachunkiem w 2027; sprzedaż z 28.12 i sprzedaż na IKE poza listą', () => {
    const { out, into } = e.yearEdge(2026)
    expect(out.map(s => [s.date, s.settles, s.income])).toEqual([['2026-12-29', '2027-01-04', 60], ['2026-12-30', '2027-01-05', -10]])
    expect(into).toEqual([])
  })
  it('rok 2027 pokazuje te same sprzedaże jako rozliczone w tym roku', () => {
    expect(e.yearEdge(2027).into.map(s => s.date)).toEqual(['2026-12-29', '2026-12-30'])
    expect(e.yearEdge(2027).out).toEqual([])
  })
  it('PIT-38: sprzedaż z 28.12 w 2026, sprzedaże z 29 i 30.12 w 2027; rachunek IKE zostaje w roku transakcji', () => {
    expect([e.pit38(2026).revenue, e.pit38(2026).income]).toEqual([150, 50])
    expect([e.pit38(2027).revenue, e.pit38(2027).income]).toEqual([250, 50])
    expect(e.taxYears(2026)).toEqual(expect.arrayContaining([2026, 2027]))
    expect(e.sales.map(s => [s.account, s.date, s.year, s.settle])).toEqual([['Test|1', '2026-12-28', 2026, '2026-12-30'], ['Test|1', '2026-12-29', 2027, '2027-01-04'],
      ['Test|1', '2026-12-30', 2027, '2027-01-05'], ['IKE|3', '2026-12-30', 2026, undefined]])
  })
  it('symulacja sprzedaży 29.12.2026 liczy podatek za 2027; 28.12 – za 2026', () => {
    expect(e.simulateSale('Test|1', 'AAA.PL', 1, 100, 'PLN', '2026-12-29T10:00:00.000Z').year).toBe(2027)
    expect(e.simulateSale('Test|1', 'AAA.PL', 1, 100, 'PLN', '2026-12-28T10:00:00.000Z').year).toBe(2026)
    expect(e.simulateSale('IKE|3', 'AAA.PL', 1, 100, 'PLN', '2026-12-29T10:00:00.000Z').year).toBe(2026)
  })
  it('symulacja sprzedaży 29.12.2026 podaje dzień rozrachunku w 2027; 28.12 i rachunek IKE – nie', () => {
    expect(e.simulateSale('Test|1', 'AAA.PL', 1, 100, 'PLN', '2026-12-29T10:00:00.000Z').settles).toBe('2027-01-04')
    expect(e.simulateSale('Test|1', 'AAA.PL', 1, 100, 'PLN', '2026-12-28T10:00:00.000Z').settles).toBeNull()
    expect(e.simulateSale('IKE|3', 'AAA.PL', 1, 100, 'PLN', '2026-12-29T10:00:00.000Z').settles).toBeNull()
  })
})

describe('kurs NBP sprzedaży z dnia roboczego przed rozrachunkiem; kurs zakupu z dnia przed transakcją', () => {
  const acc = (key: string, wrapper: Account['wrapper'] = 'Zwykły'): Account => ({ key, broker: key.split('|')[0], number: key, label: key, wrapper })
  const accounts = new Map([acc('Test|1'), acc('IKE|3', 'IKE')].map(a => [a.key, a]))
  const b = { quantity: 0, price: 0, currency: 'USD', fee: 0, amount: 0, source: 'manual' as const }
  // tabele: każdy dzień ma inny kurs, żeby było widać, z którego dnia pochodzi
  const usd = { '2024-03-01': 4.01, '2024-03-04': 4.04, '2024-03-05': 4.05, '2024-03-06': 4.06, '2024-03-07': 4.07, '2024-03-08': 4.08, '2024-06-03': 4.63, '2024-06-04': 4.64, '2024-06-05': 4.65, '2024-06-06': 4.66,
    '2024-12-27': 4.27, '2024-12-30': 4.3, '2024-12-31': 4.31, '2025-01-02': 5.02 }
  const fx = () => new FX({ USD: usd }, {})
  const tx = (account: string, type: 'BUY' | 'SELL', date: string, price: number, fee = 0): Tx => ({ ...b, account, date, type, symbol: 'ABC.US', quantity: 1, price, fee })

  it('USA przed 28.05.2024 (T+2): sprzedaż 5.03 rozlicza się 7.03 – kurs z 6.03; zakup 4.03 – kurs z 1.03 (dzień przed transakcją)', () => {
    const e = new TaxEngine([tx('Test|1', 'BUY', '2024-03-04', 100), tx('Test|1', 'SELL', '2024-03-05', 200, 2)], accounts, fx(), new Map(), [], {})
    const [s] = e.sales
    expect([s.settle, s.year, s.rate, s.rateOpen]).toEqual(['2024-03-07', 2024, 4.06, undefined])
    expect(s.revenue).toBeCloseTo(200 * 4.06, 9)
    // koszt: zakup po kursie z 1.03, prowizja sprzedaży po kursie sprzedaży
    expect(s.cost).toBeCloseTo(100 * 4.01 + 2 * 4.06, 9)
  })
  it('USA od 28.05.2024 (T+1): sprzedaż 4.06 rozlicza się 5.06 – kurs z 4.06 (wcześniej byłby z 3.06)', () => {
    const e = new TaxEngine([tx('Test|1', 'BUY', '2024-03-04', 100), tx('Test|1', 'SELL', '2024-06-04', 200)], accounts, fx(), new Map(), [], {})
    expect([e.sales[0].settle, e.sales[0].rate]).toEqual(['2024-06-05', 4.64])
  })
  it('rachunek IKE: rok i kurs według dnia transakcji, bez dnia rozrachunku', () => {
    const e = new TaxEngine([tx('IKE|3', 'BUY', '2024-03-04', 100), tx('IKE|3', 'SELL', '2024-03-05', 200)], accounts, fx(), new Map(), [], {})
    expect([e.sales[0].settle, e.sales[0].rate]).toEqual([undefined, 4.04])
  })
  it('sprzedaż 31.12.2024 w USA rozlicza się 2.01.2025: rok 2025, kurs z 31.12.2024', () => {
    const e = new TaxEngine([tx('Test|1', 'BUY', '2024-03-04', 100), tx('Test|1', 'SELL', '2024-12-31', 200)], accounts, fx(), new Map(), [], {})
    expect([e.sales[0].settle, e.sales[0].settles, e.sales[0].year, e.sales[0].rate]).toEqual(['2025-01-02', '2025-01-02', 2025, 4.31])
    expect(e.pit38(2024).revenue).toBe(0)
    expect(e.pit38(2025).revenue).toBeCloseTo(200 * 4.31, 2)
  })
  it('rozrachunek jeszcze przed nami: kurs wstępny (ostatni znany), sprzedaż oznaczona; po rozrachunku oznaczenie znika', () => {
    vi.useFakeTimers({ now: new Date('2024-06-04T15:00:00') })
    try {
      const open = new TaxEngine([tx('Test|1', 'BUY', '2024-03-04', 100), tx('Test|1', 'SELL', '2024-06-04', 200)], accounts, fx(), new Map(), [], {})
      expect([open.sales[0].settle, open.sales[0].rateOpen, open.sales[0].rate]).toEqual(['2024-06-05', true, 4.64])
      vi.setSystemTime(new Date('2024-06-05T09:00:00'))
      const done = new TaxEngine([tx('Test|1', 'BUY', '2024-03-04', 100), tx('Test|1', 'SELL', '2024-06-04', 200)], accounts, fx(), new Map(), [], {})
      expect([done.sales[0].rateOpen, done.sales[0].rate]).toEqual([undefined, 4.64])
      // sprzedaż w zł nie ma kursu – nie jest oznaczana
      vi.setSystemTime(new Date('2024-06-04T15:00:00'))
      const pln = new TaxEngine([{ ...tx('Test|1', 'BUY', '2024-03-04', 100), currency: 'PLN', symbol: 'AAA.PL' }, { ...tx('Test|1', 'SELL', '2024-06-04', 200), currency: 'PLN', symbol: 'AAA.PL' }], accounts, fx(), new Map(), [], {})
      expect([pln.sales[0].settle, pln.sales[0].rateOpen]).toEqual(['2024-06-06', undefined])
    } finally { vi.useRealTimers() }
  })
})

describe('kalendarz rozrachunku w ciągu roku', () => {
  it('GPW: Wielkanoc 2024 (29.03 Wielki Piątek, 1.04 Poniedziałek Wielkanocny), majówka, Boże Ciało 30.05.2024, 11 listopada', () => {
    expect(settleDay('2024-03-27', 'PL')).toBe('2024-04-02')
    expect(settleDay('2024-04-30', 'PL')).toBe('2024-05-06')
    expect(settleDay('2024-05-29', 'PL')).toBe('2024-06-03')
    expect(settleDay('2024-11-08', 'PL')).toBe('2024-11-13')
  })
  it('USA: święta ruchome (M.L. King 15.01.2024, Dziękczynienie 28.11.2024), 4 lipca w sobotę 2026 przeniesiony na piątek 3.07, Juneteenth dopiero od 2022', () => {
    expect(settleDay('2024-01-12', 'US')).toBe('2024-01-17')
    expect(settleDay('2024-11-27', 'US')).toBe('2024-11-29')
    expect(settleDay('2026-07-02', 'US')).toBe('2026-07-06')
    expect(settleDay('2021-06-17', 'US')).toBe('2021-06-21')
    expect(settleDay('2022-06-16', 'US')).toBe('2022-06-21')
  })
  it('cykle historyczne: GPW T+3 do 5.10.2014, USA T+3 do 4.09.2017', () => {
    expect(settleDay('2014-10-03', 'PL')).toBe('2014-10-08')
    expect(settleDay('2014-10-06', 'PL')).toBe('2014-10-08')
    expect(settleDay('2017-09-01', 'US')).toBe('2017-09-07') // 4.09 Labor Day
    expect(settleDay('2017-09-05', 'US')).toBe('2017-09-07')
  })
  it('settlementOf: papier spoza sesji rozlicza się w dniu transakcji', () => {
    expect(settlementOf({ date: '2026-12-30T10:00:00', symbol: 'EDO1036', currency: 'PLN' })).toBe('2026-12-30')
    expect(settlementOf({ date: '2026-06-01T10:00:00', symbol: 'CDR.PL', currency: 'PLN' })).toBe('2026-06-03')
  })
})

import { ledger } from '../src/core/ledger'
import { partId } from '../src/core/symbolSplit'

describe('#68: rozdzielenie walorów pod jednym symbolem nie zmienia rynku, dnia rozrachunku, roku ani kursu sprzedaży', () => {
  const account: Account = { key: 'Test|1', broker: 'Test', number: '1', label: 'Test', wrapper: 'Zwykły' }
  const accounts = new Map([[account.key, account]])
  const b = { account: account.key, quantity: 1, fee: 0, amount: 0, source: 'manual' as const }
  // symbol z końcówką rynku innego, niż sugeruje waluta: papier z giełdy europejskiej albo GPW rozliczany w USD
  const stored = (symbol: string, isin: string): Tx[] => [
    { ...b, id: 1, date: '2025-12-01T10:00:00.000Z', type: 'BUY', symbol, isin, price: 100, currency: 'USD' },
    { ...b, id: 2, date: '2025-12-30T10:00:00.000Z', type: 'SELL', symbol, isin, price: 120, currency: 'USD' }]
  const usd = { '2025-11-28': 4, '2025-12-29': 4.05, '2025-12-30': 4.1, '2025-12-31': 4.2, '2026-01-02': 4.3 }
  const split = (symbol: string, isin: string) => ({ [symbol]: { symbol, parts: [{ id: partId(symbol, isin), name: 'Wydzielony', isins: [isin] }], accounts: {}, ops: {}, at: '2026-01-10T10:00:00.000Z' } })
  const sale = (symbol: string, isin: string, symbolSplits: unknown) => {
    const tx = ledger(stored(symbol, isin), { txEdits: {}, symbolSplits })
    setPaperNames(paperNames(symbolSplits as SymbolSplits))
    const [s] = new TaxEngine(tx, accounts, new FX({ USD: usd }, {}), new Map(), [], {}).sales
    return { id: s.symbol, market: marketOf(s.symbol, s.currency), settle: s.settle, year: s.year, rate: s.rate, income: +s.income.toFixed(2) }
  }

  for (const [symbol, isin, market, settle, year, rate] of [['ABC.DE', 'DE0000000002', 'EU', '2026-01-02', 2026, 4.2], ['ABC.PL', 'PL0000000003', 'PL', '2026-01-05', 2026, 4.3]] as const) {
    it(`${symbol} w USD: rynek ${market} przed rozdziałem, po nim i po cofnięciu`, () => {
      const before = sale(symbol, isin, {}), after = sale(symbol, isin, split(symbol, isin)), undone = sale(symbol, isin, {})
      expect(before).toMatchObject({ id: symbol, market, settle, year, rate })
      // rozdział zmienia tylko identyfikator waloru w obliczeniach
      expect(after.id).toBe(partId(symbol, isin))
      expect({ ...after, id: symbol }).toEqual(before)
      expect(undone).toEqual(before)
    })
  }
  it('wydzielony walor: rynek i papier spoza sesji są czytane z symbolu z pliku', () => {
    setPaperNames(['ABC.DE~DE0000000002', 'ABC.US~US0000000001', 'ABC~XX0000000001', 'EDO1036~PL0000000001'].map(id => [id, 'x']))
    expect([marketOf('ABC.DE~DE0000000002', 'USD'), marketOf('ABC.US~US0000000001', 'EUR'), marketOf('ABC~XX0000000001', 'USD')]).toEqual(['EU', 'US', 'US'])
    expect(settlementOf({ date: '2026-12-30', symbol: 'EDO1036~PL0000000001', currency: 'PLN' })).toBe('2026-12-30')
    expect(settlesNextYear({ date: '2025-12-30', symbol: 'ABC.DE~DE0000000002', currency: 'USD' })).toBe('2026-01-02')
  })
})

describe('symulacja i zapis tej samej sprzedaży walutowej: ten sam kurs, rok i wynik', () => {
  const account: Account = { key: 'Test|1', broker: 'Test', number: '1', label: 'Test', wrapper: 'Zwykły' }
  const accounts = new Map([[account.key, account]])
  const b = { account: account.key, quantity: 1, fee: 0, amount: 0, source: 'manual' as const, currency: 'USD' }
  const buy = (symbol: string): Tx => ({ ...b, date: '2026-06-10T12:00:00', type: 'BUY', symbol, price: 100 })
  const sell = (symbol: string): Tx => ({ ...b, date: '2026-06-15T16:30:00', type: 'SELL', symbol, price: 100 })
  const tables = { '2026-06-09': 4, '2026-06-12': 3.9, '2026-06-15': 4.1 }
  /** Symulacja przed zapisem i ta sama sprzedaż po zapisie – na tej samej pamięci kursów. */
  const both = (symbol: string, usd: Record<string, number>) => {
    const sim = new TaxEngine([buy(symbol)], accounts, new FX({ USD: usd }, {}), new Map(), [], {}).simulateSale(account.key, symbol, 1, 100, 'USD')
    const [s] = new TaxEngine([buy(symbol), sell(symbol)], accounts, new FX({ USD: usd }, {}), new Map(), [], {}).sales
    return { sim: { settle: sim.settle, year: sim.year, rate: sim.fx.rate, gain: +sim.gain.toFixed(2), open: sim.fx.open }, saved: { settle: s.settle, year: s.year, rate: s.rate, gain: +s.income.toFixed(2), open: !!s.rateOpen } }
  }
  const at = (now: string, run: () => void) => { vi.useFakeTimers({ now: new Date(now) }); try { run() } finally { vi.useRealTimers() } }

  it('15.06 o 16:30, rozrachunek 16.06: obie drogi biorą dostępną tabelę z 15.06 (4,10) jako kurs wstępny – wynik +10 zł, nie −10 zł', () => at('2026-06-15T16:30:00', () => {
    const r = both('B.US', tables)
    expect(r.saved).toEqual({ settle: '2026-06-16', year: 2026, rate: 4.1, gain: 10, open: true })
    expect(r.sim).toEqual(r.saved)
  }))
  it('brak dzisiejszej tabeli: obie drogi biorą ostatnią znaną (3,90), obie oznaczone jako szacunek', () => at('2026-06-15T09:00:00', () => {
    const { '2026-06-15': _today, ...earlier } = tables
    const r = both('B.US', earlier)
    expect(r.saved).toMatchObject({ rate: 3.9, gain: -10, open: true })
    expect(r.sim).toEqual(r.saved)
  }))
  it('rozrachunek w dniu transakcji (papier spoza sesji): kurs z dnia roboczego przed nim (3,90), bez oznaczenia szacunku', () => at('2026-06-15T16:30:00', () => {
    const r = both('@Lokata', tables)
    expect(r.saved).toEqual({ settle: '2026-06-15', year: 2026, rate: 3.9, gain: -10, open: false })
    expect(r.sim).toEqual(r.saved)
  }))
  it('po rozrachunku (17.06) zapisana sprzedaż ma kurs z 15.06 i nie jest już szacunkiem – taki sam, jaki pokazywała symulacja', () => at('2026-06-17T10:00:00', () => {
    const [s] = new TaxEngine([buy('B.US'), sell('B.US')], accounts, new FX({ USD: tables }, {}), new Map(), [], {}).sales
    expect([s.rate, s.rateOpen, +s.income.toFixed(2)]).toEqual([4.1, undefined, 10])
  }))
  it('symulacja bez podanego dnia liczy od dnia użytkownika, tego samego co oszczędność: 28.12 o 23:59 rok 2026, 29.12 o 00:30 i 01:01 rok 2027', () => {
    const pln = { ...b, currency: 'PLN' }
    const e = () => new TaxEngine([{ ...pln, date: '2026-01-05', type: 'BUY', symbol: 'B.PL', price: 200 }], accounts, new FX({}, {}), new Map(), [], {})
    const h = { wrapper: 'Zwykły', gain: -100, symbol: 'B.PL', priceCurrency: 'PLN' }
    for (const [now, year, later] of [['2026-12-28T23:59:00', 2026, 0], ['2026-12-29T00:30:00', 2027, 1], ['2026-12-29T01:01:00', 2027, 1]] as const) at(now, () => {
      expect([now, e().simulateSale(account.key, 'B.PL', 1, 100, 'PLN').year]).toEqual([now, year])
      expect([now, e().harvest(2026, [h]).later.count]).toEqual([now, later])
    })
  })
})
