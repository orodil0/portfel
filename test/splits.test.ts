import { describe, expect, it } from 'vitest'
import { FX } from '../src/core/fx'
import { TaxEngine } from '../src/core/tax'
import { heldReturn, periodGain, twr, valueSeries } from '../src/core/history'
import { confirmedSplits, priceJumps, splitHints, splitTx, splitViews } from '../src/core/splits'
import { txProblems } from '../src/core/validate'
import { performance } from '../src/core/performance'
import { parseCsv } from '../src/core/parsers/csv'
import { ledgerAt } from '../src/core/opening'
import type { Account, Tx } from '../src/core/types'

// dane fikcyjne: spółka ABC dzieli akcje 1:10 dnia 2025-07-31 (kurs 500 → 50)
const acc: Account = { key: 'T|1', broker: 'T', number: '1', label: 'Test', wrapper: 'Zwykły', manual: true, currency: 'PLN' }
const b = { account: 'T|1', currency: 'PLN', symbol: undefined as string | undefined, quantity: 0, price: 0, fee: 0, amount: 0, source: 'manual' as const }
const buy: Tx[] = [{ ...b, id: 1, date: '2025-01-10T10:00:00.000Z', type: 'DEPOSIT', amount: 4000 }, { ...b, id: 2, date: '2025-01-10T10:00:00.000Z', type: 'BUY', symbol: 'ABC', quantity: 10, price: 400 }]
const split: Tx = { ...b, id: 3, date: '2025-07-31T00:00:00.000Z', type: 'SPLIT', symbol: 'ABC', quantity: 10 }
const raw = [['2025-01-10', 400], ['2025-07-29', 498], ['2025-07-30', 500], ['2025-07-31', 50], ['2025-08-01', 51], ['2026-12-15', 38]].map(([date, value]) => ({ date: date as string, value: value as number }))
const fx = new FX({}, {})
const engine = (tx: Tx[]) => new TaxEngine(tx, new Map([[acc.key, acc]]), fx, new Map([['ABC', { price: 38, currency: 'PLN', asOf: '2026-12-15' }]]) as any, [])
const dates = ['2025-01-10', '2025-07-30', '2025-07-31', '2026-12-15']
const price = (pts: { date: string; value: number }[]) => (_s: string, d: string) => { const p = pts.filter(x => x.date <= d).at(-1); return p ? { value: p.value, currency: 'PLN' } : null }

describe('podział akcji 1:10', () => {
  it('bez operacji „Podział”: 10 sztuk po nowym kursie – fałszywa strata 90%', () => {
    const h = engine(buy).holdings('2026-12-16')[0]
    expect([h.quantity, h.value]).toEqual([10, 380])
  })
  it('z operacją: 100 sztuk, koszt i data zakupu bez zmian, strata 200 zł', () => {
    const h = engine([...buy, split]).holdings('2026-12-16')[0]
    expect([h.quantity, h.cost, h.value, h.gain]).toEqual([100, 4000, 3800, -200])
    expect(h.firstLot.slice(0, 10)).toBe('2025-01-10')
  })
  it('sprzedaż po podziale: koszt z partii sprzed podziału, podział nie jest zdarzeniem podatkowym', () => {
    const e = engine([...buy, split, { ...b, id: 4, date: '2025-09-01T10:00:00.000Z', type: 'SELL', symbol: 'ABC', quantity: 40, price: 55 }])
    expect(e.sales.map(s => [s.quantity, s.revenue, s.cost, s.income])).toEqual([[40, 2200, 1600, 600]])
    expect(e.cash.some(c => (c.type as string) === 'SPLIT')).toBe(false)
    expect(e.holdings('2026-12-16')[0].quantity).toBe(60)
  })
  it('wartość w czasie: bez skoku w dniu podziału; wynik i TWR jak naprawdę', () => {
    const vs = valueSeries([...buy, split], () => true, price(raw), fx, dates, true)
    expect(vs.points.map(p => p.value)).toEqual([4000, 5000, 5000, 3800])
    expect(periodGain(vs.points)).toBe(-200); expect(twr(vs.points).at(-1)!.value).toBeCloseTo(-5, 9)
    const bad = valueSeries(buy, () => true, price(raw), fx, dates, true)
    expect(bad.points.map(p => p.value)).toEqual([4000, 5000, 500, 380])
  })
  it('scalenie 10:1 (przelicznik 0,1) działa odwrotnie', () => {
    const h = engine([...buy, { ...split, quantity: 0.1 }]).holdings('2026-12-16')[0]
    expect([h.quantity, h.cost]).toEqual([1, 4000])
  })
  it('stan z historii (uzgodnienia) uwzględnia podział niezależnie od kolejności wpisów', () => {
    expect(ledgerAt([split, ...buy], 'T|1', '2026-01-01').qty.get('ABC')).toBe(100)
    expect(ledgerAt([split, ...buy], 'T|1', '2025-07-30T23:00:00.000Z').qty.get('ABC')).toBe(10)
  })
})

describe('ostrzeżenie o możliwym podziale', () => {
  it('skok o okrągłą krotność jest wykrywany, zwykły spadek nie', () => {
    expect(priceJumps(raw)).toEqual([{ date: '2025-07-31', ratio: 10 }])
    expect(priceJumps([{ date: '2025-01-01', value: 100 }, { date: '2025-01-02', value: 70 }, { date: '2025-01-03', value: 100 }])).toEqual([])
    expect(priceJumps([{ date: '2025-01-01', value: 1 }, { date: '2025-01-02', value: 10.2 }])).toEqual([{ date: '2025-01-02', ratio: 0.1 }])
  })
  it('podpowiedź tylko dla rachunku, który trzymał walor w dniu podziału i nie ma operacji', () => {
    const v = splitViews(raw, undefined, [])
    const [h] = splitHints(buy, 'ABC', v.events, () => true)
    expect(h).toMatchObject({ account: 'T|1', symbol: 'ABC', date: '2025-07-31', ratio: 10, held: 10 })
    expect(txProblems(splitTx(h) as any)).toEqual([])
    expect(splitHints([...buy, split], 'ABC', v.events, () => true)).toEqual([])
    const later = buy.map(t => ({ ...t, date: '2025-08-05T10:00:00.000Z' }))
    expect(splitHints(later, 'ABC', v.events, () => true)).toEqual([]) // kupione po podziale
    expect(splitHints(buy, 'ABC', v.events, () => true, ['T|1§ABC§2025-07-31'])).toEqual([]) // odrzucone przez użytkownika
  })
  it('seria surowa: zmiana ceny w okresie liczona na kursie ciągłym po potwierdzeniu', () => {
    const c = confirmedSplits([...buy, { ...split, date: '2025-08-02T00:00:00.000Z' }], 'ABC') // data wpisana z 2-dniową różnicą
    const v = splitViews(raw, undefined, c)
    expect(v.pending).toEqual([]); expect(v.adjusted.map(p => p.value)).toEqual([40, 49.8, 50, 50, 51, 38])
    expect(heldReturn(v.adjusted, '2025-01-10', '2025-01-10')!.ret).toBeCloseTo(-5, 9)
    expect(heldReturn(raw, '2025-01-10', '2025-01-10')!.ret).toBeCloseTo(-90.5, 9)
  })
  it('seria skorygowana (Yahoo): po potwierdzeniu kurs sprzed podziału wraca do starych sztuk', () => {
    const adj = raw.map(p => ({ date: p.date, value: p.date < '2025-07-31' ? p.value / 10 : p.value }))
    const listed = [{ date: '2025-07-31', ratio: 10 }]
    expect(splitViews(adj, listed, []).pending).toEqual(listed)
    const v = splitViews(adj, listed, confirmedSplits([...buy, split], 'ABC'))
    expect(v.pending).toEqual([]); expect(v.raw).toEqual(raw)
    expect(valueSeries([...buy, split], () => true, price(v.raw), fx, dates, true).points.map(p => p.value)).toEqual([4000, 5000, 5000, 3800])
  })
})

describe('podział w formularzu i CSV', () => {
  it('walidacja: wymaga papieru i przelicznika różnego od 1', () => {
    expect(txProblems({ ...split })).toEqual([])
    expect(txProblems({ ...split, quantity: 1 }).length).toBe(1)
    expect(txProblems({ ...split, symbol: '' }).length).toBe(1)
  })
  it('CSV: typ PODZIAL z przelicznikiem w kolumnie ilosc, bez kwoty', () => {
    const csv = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin;nazwa;notatka\n2025-07-31;T;1;PODZIAL;ABC;10;;PLN;;;;;\n'
    const [r] = parseCsv(csv)
    expect([r.type, r.symbol, r.quantity]).toEqual(['SPLIT', 'ABC', 10])
    expect(() => parseCsv(csv.replace(';10;', ';;'))).toThrow(/przelicznika/)
  })
})

describe('#107: podział z kwotą nie tworzy gotówki', () => {
  const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
  const base = H + '2026-03-01;D;a;DEPOSIT;;;;PLN;;200\n2026-03-10;D;a;BUY;ABC;10;20;PLN;0;\n'
  it('plik: sprzeczny wiersz zatrzymuje import ze wskazaniem wiersza i przyczyny; czysty podział i scalenie przechodzą', () => {
    expect(() => parseCsv(base + '2026-03-12;D;a;SPLIT;ABC;2;;PLN;;500\n')).toThrow(/wiersz 4: podział nie może mieć kwoty/)
    expect(() => parseCsv(base + '2026-03-12;D;a;SPLIT;ABC;2;7;PLN;;\n')).toThrow(/wiersz 4: podział nie może mieć kwoty/)
    expect(parseCsv(base + '2026-03-12;D;a;SPLIT;ABC;2;;PLN;;\n').length).toBe(3)
    expect(parseCsv(base + '2026-03-12;D;a;SPLIT;ABC;0,1;;PLN;;0\n')[2].quantity).toBe(0.1)
  })
  it('formularz i kopia: nowy wpis odrzucony, własna kopia ze starym wpisem daje się odtworzyć', () => {
    const bad = { ...split, amount: 500 }
    expect(txProblems(bad as any).join()).toMatch(/podział nie może mieć kwoty/)
    expect(txProblems(bad as any, false)).toEqual([])
  })
  for (const [name, ratio, shares] of [['podział 2', 2, 20], ['scalenie 0,1', 0.1, 1]] as const) it(`dane już zapisane (${name}, kwota 500): sztuki, wynik, seria i saldo zgodne; ostrzeżenie zamiast gotówki`, () => {
    const day = (d: string) => `${d}T10:00:00.000Z`
    const tx: Tx[] = [{ ...b, id: 1, date: day('2026-03-01'), type: 'DEPOSIT', amount: 200 }, { ...b, id: 2, date: day('2026-03-10'), type: 'BUY', symbol: 'ABC', quantity: 10, price: 20 },
      { ...b, id: 3, date: day('2026-03-12'), type: 'SPLIT', symbol: 'ABC', quantity: ratio, amount: 500 }]
    const unit = 200 / shares
    const e = new TaxEngine(tx, new Map([[acc.key, acc]]), fx, new Map([['ABC', { price: unit, currency: 'PLN', asOf: '2026-03-13' }]]) as any, [])
    const h = e.holdings('2026-03-13')
    expect([h[0].quantity, h[0].cost, h[0].value]).toEqual([shares, 200, 200])
    const p = performance(e, tx, h, fx, () => true, day('2026-03-13'))
    expect([p.endValue, p.result, p.cashValue]).toEqual([200, 0, 0])
    const end = valueSeries(tx, () => true, () => ({ value: unit, currency: 'PLN' }), fx, ['2026-03-11', '2026-03-13'], true).points.at(-1)!
    expect([end.value, end.flow]).toEqual([200, 0])
    expect(ledgerAt(tx, 'T|1', day('2026-03-13')).cash).toBe(0)
    expect(e.cash.some(c => (c.type as string) === 'SPLIT')).toBe(false)
    expect(e.warnings.join()).toMatch(/podział z 2026-03-12 ma wpisaną kwotę.*500 PLN.*pominięto/)
  })
})
