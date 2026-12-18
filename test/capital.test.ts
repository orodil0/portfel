import { describe, expect, it } from 'vitest'
import { capitalConflicts, capitalOf, validEntry, type CapitalEntry, type CapitalFlows } from '../src/core/capital'
import { buildManualReport, type ManualRow } from '../src/core/manualReport'
import { reportHoldings } from '../src/core/reports'
import { performance } from '../src/core/performance'
import { addSeries, confirmedSeries, periodGain, reportedSeries, twr, valueLines } from '../src/core/history'
import { SETTINGS } from '../src/core/backup'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account } from '../src/core/types'

// dane fikcyjne
const acc: Account = { key: 'Dom|1', broker: 'Dom', number: '1', label: 'Dom maklerski', wrapper: 'IKE', manual: true, currency: 'PLN' }
const fx = new FX({}, {})
const engine = new TaxEngine([], new Map([[acc.key, acc]]), fx, new Map(), [])
const row = (p: Partial<ManualRow>): ManualRow => ({ kind: 'units', symbol: 'X', name: 'X', quantity: 10, price: 200, currency: 'PLN', cost: null, ...p })
/** Rachunek tylko z raportu: papiery 2 000 zł (w tym obligacje z kosztem 1 000 zł) i 50 zł gotówki = 2 050 zł. */
const snap = buildManualReport(acc, '2026-12-01', [row({ quantity: 5, price: 200 }), row({ symbol: 'EDO1234', name: 'EDO1234', quantity: 10, price: 100, cost: 1000 })], 50, undefined, '2026-12-16')
const run = (capital: CapitalFlows) => performance(engine, [], reportHoldings(snap, engine, fx), fx, () => true, '2026-12-16', [snap], capital)
const E = (mode: CapitalEntry['mode'], when: string, amount: number): CapitalEntry => ({ mode, when, amount })

describe('#93: potwierdzone wpłaty na rachunku z raportów', () => {
  it('bez wpisów: jak dotąd – do wyniku wchodzi tylko pozycja o znanym koszcie', () => {
    const p = run({})
    expect(p.endValue).toBe(2050); expect(p.untracked).toBe(1050); expect(p.capitalAccounts).toEqual([])
  })
  it('wpłaty 2 000, wypłaty 200, wycena 2 050 (gotówka 50): wkład netto 1 800, wynik 250 – suma zbiorcza', () => {
    const p = run({ [acc.key]: [E('upto', '2026-11-30', 2000), E('day', '2026-12-01', -200)] })
    expect(p.netInvested).toBe(1800); expect(p.result).toBe(250); expect(p.endValue).toBe(2050); expect(p.untracked).toBe(0)
    expect(p.openingInKind).toBe(0) // koszt obligacji nie jest doliczany drugi raz
    expect(p.xirr).toBeNull(); expect(p.xirrExcluded).toEqual([acc.key]) // bez dat nie ma XIRR
  })
  it('wariant roczny daje ten sam wynik końcowy', () => {
    const p = run({ [acc.key]: [E('year', '2024', 1200), E('year', '2025', 800), E('year', '2026', -200)] })
    expect([p.netInvested, p.result, p.endValue]).toEqual([1800, 250, 2050])
  })
  it('+100 zł potwierdzonych wpłat zmniejsza wynik o 100 zł i nie zmienia wyceny', () => {
    const p = run({ [acc.key]: [E('upto', '2026-11-30', 2100), E('day', '2026-12-01', -200)] })
    expect([p.result, p.endValue]).toEqual([150, 2050])
  })
  it('operacje z datami: jest XIRR', () => {
    const p = run({ [acc.key]: [E('day', '2025-12-16', 1800)] })
    expect(p.result).toBe(250); expect(p.xirrExcluded).toEqual([]); expect(p.xirr).toBeCloseTo(250 / 1800, 2)
  })
  it('pokrywające się okresy są odrzucane, dwie operacje jednego dnia – nie', () => {
    const have = [E('year', '2025', 1000), E('day', '2026-03-01', 500)]
    expect(capitalConflicts(have, E('day', '2025-06-01', 100), '2026-12-16')[0]).toMatch(/rok 2025/)
    expect(capitalConflicts(have, E('upto', '2025-06-30', 100), '2026-12-16').length).toBe(1)
    expect(capitalConflicts(have, E('year', '2026', 100), '2026-12-16')[0]).toMatch(/01\.03\.2026/)
    expect(capitalConflicts(have, E('day', '2026-03-01', 50), '2026-12-16')).toEqual([])
    expect(capitalConflicts(have, E('year', '2024', 100), '2026-12-16')).toEqual([])
    expect(capitalConflicts([], E('day', '2027-01-01', 100), '2026-12-16')[0]).toMatch(/przyszłości/)
  })
  it('walidacja wpisu i kopii', () => {
    expect(validEntry(E('year', '2025', 100))).toBe(true); expect(validEntry(E('year', '2025-01', 100))).toBe(false); expect(validEntry(E('day', '2025-13-40', 100))).toBe(false); expect(validEntry(E('day', '2025-01-01', 0))).toBe(false)
    expect(SETTINGS.capitalFlows({ 'Dom|1': [E('day', '2025-01-01', 100)] })).toBe(true)
    expect(SETTINGS.capitalFlows({ 'Dom|1': [{ mode: 'day', when: 'wczoraj', amount: 1 }] })).toBe(false)
    expect(capitalOf([])).toBeNull()
  })
})

describe('#93: przykład audytora z potwierdzoną wpłatą 500 zł na B w D1', () => {
  const d = ['2025-01-01', '2025-01-02', '2025-01-03']
  const A = [1000, 1000, 1100].map((value, i) => ({ date: d[i], value, flow: 0, flows: [] }))
  const pts = [0, 500, 525].map((value, i) => ({ date: d[i], value }))
  const B = confirmedSeries([{ points: pts, flows: [{ date: d[1], amount: 500 }] }], d)
  it('A+B: 125 zł i 8,33% TWR; B osobno: 25 zł i 5%', () => {
    const all = addSeries(A, B)
    expect(periodGain(all)).toBe(125); expect(twr(all).at(-1)!.value).toBeCloseTo(8.3333, 3)
    expect(periodGain(B)).toBe(25); expect(twr(B).at(-1)!.value).toBeCloseTo(5, 9)
    const l = valueLines(all, null, () => 1); expect([l.result, l.flows, l.loose]).toEqual([125, 500, 0])
  })
  it('okres D1–D2: początkowe 1 500 zł zawiera już wpłatę; wynik nadal 125 zł', () => {
    const d2 = d.slice(1)
    expect(periodGain(addSeries(A.slice(1), confirmedSeries([{ points: pts, flows: [{ date: d[1], amount: 500 }] }], d2)))).toBe(125)
  })
  it('bez potwierdzenia: brak wyniku łącznego – tylko wynik A i osobna zmiana wyceny B', () => {
    const l = valueLines(A, reportedSeries([{ points: pts }], d), () => 1)
    expect([l.result, l.loose]).toEqual([100, 525])
  })
  it('wpłata bez zmiany cen i między raportami nie tworzy wyniku ani dołka', () => {
    const dd = ['2025-01-01', '2025-01-10', '2025-01-20', '2025-01-31']
    const s = confirmedSeries([{ points: [{ date: '2025-01-01', value: 1000 }, { date: '2025-01-31', value: 1500 }], flows: [{ date: '2025-01-05', amount: 700 }, { date: '2025-01-15', amount: -200 }] }], dd)
    expect(s.map(p => p.value)).toEqual([1000, 1700, 1500, 1500]); expect(periodGain(s)).toBe(0); expect(twr(s).at(-1)!.value).toBeCloseTo(0, 9)
  })
  it('wpłata sprzed pierwszej wyceny: do wyceny kapitał leży po koszcie', () => {
    const s = confirmedSeries([{ points: [{ date: '2025-01-03', value: 520 }], flows: [{ date: '2025-01-02', amount: 500 }] }], d)
    expect(s.map(p => p.value)).toEqual([0, 500, 520]); expect(periodGain(s)).toBe(20)
  })
})

describe('wpłaty odtworzone z serii obligacji (brak wpisów użytkownika)', () => {
  const h = (p: Partial<{ account: string; fromReport?: string; value: number | null; gain: number | null; cost: number; firstLot: string }>) =>
    ({ account: 'PKO|1', fromReport: '2026-12-15', value: 1100, gain: 100, cost: 1000, firstLot: '2024-04-01', ...p })
  it('EDO0434 (zakup 04.2024) i COI1228 (zakup 12.2024): koszt w miesiącu zakupu, gotówka z pierwszej wyceny jak wpłata', async () => {
    const { inferredFlows } = await import('../src/core/history')
    const { reportHoldings } = await import('../src/core/reports')
    const pko: Account = { key: 'PKO|1', broker: 'PKO', number: '1', label: 'PKO', wrapper: 'IKE', manual: false, currency: 'PLN' }
    const eng = new TaxEngine([], new Map([[pko.key, pko]]), fx, new Map(), [])
    const s = { account: pko.key, asOf: '2026-12-15', cash: 30, positions: [
      { symbol: 'EDO0434', name: 'EDO0434', quantity: 10, price: 110, currency: 'PLN', value: 1100, valueCurrency: 'PLN', cost: null },
      { symbol: 'COI1228', name: 'COI1228', quantity: 5, price: 104, currency: 'PLN', value: 520, valueCurrency: 'PLN', cost: null }] } as any
    const hs = reportHoldings(s, eng, fx)
    expect(inferredFlows(hs, pko.key, { date: '2025-01-10', amount: 30 })).toEqual([
      { date: '2024-04-01', amount: 1000 }, { date: '2024-12-01', amount: 500 }, { date: '2025-01-10', amount: 30 }])
  })
  it('pozycja bez kosztu (nie obligacja) – nie zgadujemy', async () => {
    const { inferredFlows } = await import('../src/core/history')
    expect(inferredFlows([h({}), h({ gain: null })], 'PKO|1', null)).toBeNull()
    expect(inferredFlows([h({ fromReport: undefined })], 'PKO|1', null)).toBeNull()
  })
})
