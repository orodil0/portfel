import { describe, it, expect } from 'vitest'
import { FX } from '../src/core/fx'
import { heldReturn, positionReturn, periodGain, pointAt, sampleDates, twr, valueSeries } from '../src/core/history'
import type { Tx } from '../src/core/types'

// Dane zmyślone, PLN.
const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const, account: 'A|1' }
const tx: Tx[] = [
  { ...b, date: '2026-01-01', type: 'DEPOSIT', amount: 1000 },
  { ...b, date: '2026-01-01', type: 'BUY', symbol: 'X', quantity: 10, price: 100 },
  { ...b, date: '2026-01-15', type: 'DEPOSIT', amount: 2200 },
  { ...b, date: '2026-01-15', type: 'BUY', symbol: 'X', quantity: 20, price: 110 },
]
const px = [{ date: '2026-01-01', value: 100 }, { date: '2026-01-08', value: 110 }, { date: '2026-01-15', value: 110 }, { date: '2026-01-22', value: 121 }]
const priceAt = (s: string, d: string) => (s === 'X' ? { value: pointAt(px, d)!, currency: 'PLN' } : null)

describe('historia wyceny i TWR', () => {
  it('daty co tydzień i cena z ostatniego dnia', () => {
    expect(sampleDates('2026-01-01', '2026-01-20')).toEqual(['2026-01-01', '2026-01-08', '2026-01-15', '2026-01-20'])
    expect(pointAt(px, '2026-01-10')).toBe(110)
    expect(pointAt(px, '2025-12-31')).toBeNull()
  })
  it('TWR nie zależy od dopłat: +10% i +10% = +21%', () => {
    const { points } = valueSeries(tx, () => true, priceAt, new FX({}, {}), sampleDates('2026-01-01', '2026-01-22'), true)
    expect(points.map(p => Math.round(p.value))).toEqual([1000, 1100, 3300, 3630])
    expect(points[2].flow).toBe(2200)
    const r = twr(points)
    expect(r[r.length - 1].value).toBeCloseTo(21)
    expect(periodGain(points)).toBeCloseTo(3630 - 1000 - 2200)
  })
})

import { inCurrency } from '../src/core/history'
describe('#65: wartość i wpłaty w walucie widoku', () => {
  const eur = (d: string) => (d < '2026-10-01' ? 4 : 5) // zł za 1 EUR: 4 do końca września, potem 5
  const noPrice = () => null
  const fx = new FX({}, {}, null)
  const base: Tx[] = [
    { ...b, date: '2026-01-05', type: 'DEPOSIT', amount: 1000 },
    { ...b, date: '2026-01-06', type: 'BUY', symbol: 'AAA.PL', quantity: 1, price: 10 }]
  const run = (extra: Tx[], dates: string[]) => { const pts = valueSeries([...base, ...extra], () => true, noPrice, fx, dates, true).points; return { pts, eur: inCurrency(pts, eur), pln: inCurrency(pts, () => 1) } }
  it('sam spadek kursu: 0 EUR przepływów i −50 EUR wyniku; w PLN oba składniki zerowe', () => {
    const { eur: e, pln } = run([], ['2026-09-16', '2026-11-01', '2026-12-16'])
    expect([e.value[0].value, e.value.at(-1)!.value]).toEqual([250, 200])
    expect(e.paid.at(-1)!.value - e.paid[0].value).toBe(0) // nie było wypłaty
    expect(e.value.at(-1)!.value - e.paid.at(-1)!.value).toBe(-50)
    expect([pln.paid.at(-1)!.value - pln.paid[0].value, pln.value.at(-1)!.value - pln.paid.at(-1)!.value]).toEqual([0, 0])
  })
  it('wpłata 100 zł po kursie 4 to 25 EUR także po zmianie kursu na 5; wypłata po kursie z dnia wypłaty', () => {
    const { eur: e } = run([{ ...b, date: '2026-09-20', type: 'DEPOSIT', amount: 100 }, { ...b, date: '2026-10-10', type: 'WITHDRAWAL', amount: -50 }], ['2026-09-16', '2026-09-25', '2026-12-16'])
    expect(e.paid.map(p => p.value)).toEqual([250, 275, 265]) // +100/4, −50/5
  })
  it('przeciwne przepływy w jednej próbce z różnymi kursami; suma przepływów i wyniku = zmiana wartości', () => {
    const { eur: e } = run([{ ...b, date: '2026-09-20', type: 'DEPOSIT', amount: 100 }, { ...b, date: '2026-10-10', type: 'WITHDRAWAL', amount: -100 }], ['2026-09-16', '2026-12-16'])
    const flows = e.paid[1].value - e.paid[0].value, result = e.value[1].value - e.paid[1].value
    expect(flows).toBe(5) // +25 EUR i −20 EUR, choć w zł przepływy się znoszą
    expect(flows + result).toBeCloseTo(e.value[1].value - e.value[0].value)
  })
  it('brak kursu w okresie: wyjątek zamiast liczby (prezentacja niepełna)', () => {
    const { pts } = run([], ['2026-09-16', '2026-12-16'])
    expect(() => inCurrency(pts, () => { throw new Error('Brak kursu EUR') })).toThrow(/Brak kursu/)
  })
})

import { addSeries, reportedSeries, valueLines, inCurrency as inCcy } from '../src/core/history'
describe('wartość w czasie obejmuje rachunki znane tylko z raportów (#93)', () => {
  const dates = ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01']
  it('wartość = ostatnia wycena z raportu, bez wygładzania; każda zmiana wyceny jest neutralna dla wyniku', () => {
    const s = reportedSeries([{ points: [{ date: '2025-12-20', value: 1000 }, { date: '2026-02-15', value: 1100 }, { date: '2026-04-01', value: 1200 }] }], dates)
    expect(s.map(p => p.value)).toEqual([1000, 1000, 1100, 1200])
    expect(s.map(p => p.flow)).toEqual([0, 0, 100, 100])
    expect(periodGain(s)).toBe(0)
  })
  it('rachunek pojawia się w trakcie okresu, potem dopłata: nic z tego nie jest zyskiem', () => {
    const s = reportedSeries([{ points: [{ date: '2026-02-10', value: 500 }, { date: '2026-03-20', value: 1525 }] }], dates)
    expect(s.map(p => p.value)).toEqual([0, 0, 500, 1525])
    expect(periodGain(s)).toBe(0)
    expect(twr(s).at(-1)!.value).toBeCloseTo(0, 9)
  })
  it('suma z szeregiem z operacji: końcowa wartość = operacje + raporty', () => {
    const tx = [{ date: '2026-01-01', value: 100, flow: 0 }, { date: '2026-02-01', value: 110, flow: 0 }, { date: '2026-03-01', value: 120, flow: 5 }, { date: '2026-04-01', value: 130, flow: 0 }]
    const all = addSeries(tx, reportedSeries([{ points: [{ date: '2025-12-20', value: 1000 }] }, { points: [{ date: '2026-02-10', value: 500 }] }], dates))
    expect(all.map(p => p.value)).toEqual([1100, 1110, 1620, 1630])
    expect(all.map(p => p.flow)).toEqual([0, 0, 505, 0])
  })
})

describe('#93: przykład audytora – A z historią, B tylko z wycen', () => {
  const d = ['2025-01-01', '2025-01-02', '2025-01-03']
  // pierwszy punkt niesie wpłatę 1000 zł sprzed okresu (tak jak valueSeries)
  const A = [1000, 1000, 1100].map((value, i) => ({ date: d[i], value, flow: i ? 0 : 1000, flows: i ? [] : [{ date: d[0], amount: 1000 }] }))
  const B = reportedSeries([{ points: [0, 500, 525].map((value, i) => ({ date: d[i], value })) }], d)
  it('A+B: wykres kończy się na 1 625, ale wynik to tylko 100 zł z A; 525 zł to zmiana wyceny B bez rozbicia', () => {
    const l = valueLines(A, B, () => 1)
    expect(l.value.map(p => p.value)).toEqual([1000, 1500, 1625])
    expect(l.paid.map(p => p.value)).toEqual([1000, 1500, 1525])
    expect(l.result).toBe(100); expect(l.loose).toBe(525); expect(l.flows).toBe(0)
    expect(l.result).toBe(periodGain(A)) // karta wartości = kafel „Wynik w okresie”
    expect(periodGain(addSeries(A, B))).toBe(100)
    expect(twr(A).at(-1)!.value).toBeCloseTo(10, 9)
  })
  it('A osobno: bez zmian; B osobno: wartość jest, wyniku nie ma', () => {
    const a = valueLines(A, null, () => 1); expect([a.result, a.loose]).toEqual([100, 0]); expect(a.paid).toEqual(inCcy(A, () => 1).paid)
    const zero = d.map(date => ({ date, value: 0, flow: 0, flows: [] }))
    const b = valueLines(zero, B, () => 1); expect(b.value.map(p => p.value)).toEqual([0, 500, 525]); expect([b.result, b.loose]).toEqual([0, 525])
  })
  it('„Wpłacone netto” liczone od początku historii: koniec linii taki sam dla każdego okresu (zgłoszenie właściciela 18.12)', () => {
    // historia: wpłata 800 zł przed okresem, wartość urosła do 1000 zł; w okresie wpłata 200 zł i wzrost do 1300 zł
    const pt = (date: string, value: number, fl: [string, number][]) => ({ date, value, flow: fl.reduce((s, f) => s + f[1], 0), flows: fl.map(([date, amount]) => ({ date, amount })) })
    const long = valueLines([pt('2024-01-01', 800, [['2024-01-01', 800]]), pt('2025-01-01', 1000, []), pt('2025-01-03', 1300, [['2025-01-02', 200]])], null, () => 1)
    const short = valueLines([pt('2025-01-01', 1000, [['2024-01-01', 800]]), pt('2025-01-03', 1300, [['2025-01-02', 200]])], null, () => 1)
    expect(long.paid.map(p => p.value)).toEqual([800, 800, 1000]); expect(short.paid.map(p => p.value)).toEqual([800, 1000])
    expect(long.paid.at(-1)!.value).toBe(short.paid.at(-1)!.value) // ta sama kwota wpłat na końcu
    expect([long.result, long.flows]).toEqual([300, 200]); expect([short.result, short.flows]).toEqual([100, 200]) // wynik i wpłaty okresu jak dotąd
    // w walucie obcej: wcześniejsza wpłata po kursie z dnia wpłaty, nie z początku okresu
    const usd = valueLines([pt('2025-01-01', 1000, [['2024-01-01', 800]]), pt('2025-01-03', 1300, [])], null, dd => (dd < '2025' ? 4 : 5))
    expect(usd.paid.map(p => p.value)).toEqual([200, 200]); expect(usd.value.map(p => p.value)).toEqual([200, 260])
  })
  it('okres D1–D2: początek zawiera już 500 zł B; wynik 100 zł z A, zmiana wyceny B 25 zł', () => {
    const l = valueLines(A.slice(1), reportedSeries([{ points: [0, 500, 525].map((value, i) => ({ date: d[i], value })) }], d.slice(1)), () => 1)
    expect(l.value[0].value).toBe(1500); expect([l.result, l.loose]).toEqual([100, 25])
  })
  it('inna waluta: zmiana kursu na rachunku z raportu nie trafia do wyniku', () => {
    const rate = (x: string) => (x === d[0] ? 4 : 5)
    const flat = reportedSeries([{ points: [{ date: d[0], value: 2000 }] }], d)
    const l = valueLines(A, flat, rate)
    expect(l.loose).toBeCloseTo(2000 / 5 - 2000 / 4, 9)
    expect(l.result).toBeCloseTo(1100 / 5 - 1000 / 4, 9)
  })
})

describe('walor bez notowań historycznych: bez skoku w ostatnim dniu', () => {
  it('wartość rośnie liniowo od kosztu zakupu do ostatniej znanej ceny; koniec = bieżąca wycena', () => {
    const t: Tx[] = [{ ...b, date: '2026-01-01', type: 'DEPOSIT', amount: 1000 }, { ...b, date: '2026-01-01', type: 'BUY', symbol: 'NOFEED', quantity: 10, price: 100 }]
    const dates = ['2026-01-01', '2026-01-11', '2026-01-21', '2026-01-31']
    const plain = valueSeries(t, () => true, () => null, new FX({}, {}, null), dates, true)
    expect(plain.points.map(p => p.value)).toEqual([1000, 1000, 1000, 1000]) // dotychczas: po koszcie do końca
    const est = valueSeries(t, () => true, () => null, new FX({}, {}, null), dates, true, () => ({ value: 130, currency: 'PLN', date: '2026-01-31' }))
    expect(est.points.map(p => Math.round(p.value))).toEqual([1000, 1100, 1200, 1300])
    expect(est.atCost).toEqual(['NOFEED'])
  })
})

describe('wynik pozycji w okresie liczony najwcześniej od zakupu', () => {
  const pts = [{ date: '2024-01-02', value: 50 }, { date: '2026-06-01', value: 200 }, { date: '2026-12-15', value: 220 }]
  it('walor kupiony w trakcie okresu: od dnia zakupu, nie od początku okresu', () => {
    const r = heldReturn(pts, '2024-01-02', '2026-06-01T10:00:00')!
    expect(r.ret).toBeCloseTo(10); expect(r.since).toBe('2026-06-01'); expect(r.line.length).toBe(2)
  })
  it('walor trzymany dłużej niż okres: od początku okresu', () => {
    const r = heldReturn(pts, '2026-06-01', '2024-01-02T10:00:00')!
    expect(r.ret).toBeCloseTo(10); expect(r.since).toBe('2026-06-01')
    expect(heldReturn(pts, '2024-01-02', '2023-01-01')!.ret).toBeCloseTo(340)
  })
  it('kurs waluty z dnia początku pomiaru i z ostatniego notowania; brak notowania przy zakupie = brak wyniku', () => {
    expect(heldReturn(pts, '2024-01-02', '2026-06-01', d => (d === '2026-06-01' ? 4 : 4.4))!.ret).toBeCloseTo(21)
    expect(heldReturn(pts, '2024-01-02', '2025-03-01')).toBeNull()
  })
})

import { flowDays, withFlowDays } from '../src/core/history'
describe('#93: TWR nie zależy od gęstości próbek wykresu', () => {
  // dane fikcyjne: 100 zł w papierze, 02.01 wzrost do 110, 03.01 wpłata 100 zł, potem bez zmian
  const t: Tx[] = [{ ...b, date: '2026-01-01', type: 'DEPOSIT', amount: 100 }, { ...b, date: '2026-01-01', type: 'BUY', symbol: 'X', quantity: 1, price: 100 },
    { ...b, date: '2026-01-03', type: 'DEPOSIT', amount: 100 }]
  const price = (_s: string, d: string) => ({ value: d >= '2026-01-02' ? 110 : 100, currency: 'PLN' })
  const fx0 = new FX({}, {}, null)
  const end = (days: number, step: number, fix: boolean) => {
    const to = new Date(Date.parse('2026-01-01') + days * 864e5).toISOString().slice(0, 10)
    const sample = sampleDates('2026-01-01', to, step)
    const vs = valueSeries(t, () => true, price, fx0, fix ? withFlowDays(sample, flowDays(t, () => true)) : sample, true)
    return { twr: twr(vs.points).at(-1)!.value, gain: periodGain(vs.points) }
  }
  it('błąd sprzed poprawki: przy kroku 3 dni wzrost sprzed wpłaty dzielił się przez kapitał z wpłatą (5% zamiast 10%)', () => {
    expect(end(200, 1, false).twr).toBeCloseTo(10, 9)
    expect(end(201, 3, false).twr).toBeCloseTo(5, 9)
  })
  it('po poprawce: 10% i 10 zł dla każdego kroku – granice 200/201 i 800/801 dni', () => {
    for (const [days, step] of [[200, 1], [201, 3], [800, 3], [801, 7], [3000, 7]]) {
      const r = end(days, step, true)
      expect(r.twr).toBeCloseTo(10, 9); expect(r.gain).toBeCloseTo(10, 9)
    }
  })
  it('daty: dzień przepływu i dzień przed nim, tylko wewnątrz okresu, bez powtórzeń', () => {
    expect(flowDays(t, () => true)).toEqual(['2026-01-01', '2026-01-03'])
    expect(withFlowDays(['2026-01-01', '2026-01-08', '2026-01-15'], ['2026-01-01', '2026-01-03', '2026-01-09', '2026-02-01'])).toEqual(['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-08', '2026-01-09', '2026-01-15'])
    expect(flowDays(t, a => a === 'inny')).toEqual([])
  })
})

describe('wynik pozycji dokupowanej w kilku terminach – jedna liczba ważona kapitałem', () => {
  const pts = [{ date: '2020-01-02', value: 100 }, { date: '2024-01-02', value: 300 }, { date: '2026-12-15', value: 330 }]
  const lots = [{ date: '2020-01-02T10:00:00', qty: 1, unitPln: 100 }, { date: '2024-01-02T10:00:00', qty: 1, unitPln: 300 }]
  it('zakupy po 100 i 300, kurs 330: +65%, a nie +230% od pierwszego zakupu', () => {
    const r = positionReturn(lots, pts, '2020-01-02')!
    expect(r.ret).toBeCloseTo(65); expect(r.added).toBe(true)
    expect(heldReturn(pts, '2020-01-02', lots[0].date)!.ret).toBeCloseTo(230)
  })
  it('okres zaczyna się po obu zakupach: sama zmiana kursu', () => {
    const r = positionReturn(lots, pts, '2024-01-05')!
    expect(r.ret).toBeCloseTo(10); expect(r.added).toBe(false); expect(r.since).toBe('2024-01-05')
  })
  it('okres między zakupami: stara partia od kursu z początku okresu, nowa od kosztu', () => {
    const r = positionReturn(lots, [...pts.slice(0, 1), { date: '2022-01-03', value: 200 }, ...pts.slice(1)], '2022-01-03')!
    expect(r.ret).toBeCloseTo((660 / 500 - 1) * 100); expect(r.added).toBe(true)
  })
  it('pozycja powstała w okresie: od pierwszego zakupu; wartość dziś z tabeli cen i kurs waluty', () => {
    const r = positionReturn(lots.slice(1), pts, '2020-01-02', () => 1, 360)!
    expect(r.ret).toBeCloseTo(20); expect(r.since).toBe('2024-01-02'); expect(r.added).toBe(false)
    expect(positionReturn(lots, pts, '2024-01-05', d => (d === '2024-01-05' ? 4 : 4.4))!.ret).toBeCloseTo(21)
  })
  it('brak notowania na początku okresu dla starej partii albo brak partii = brak wyniku', () => {
    expect(positionReturn(lots, pts.slice(1), '2021-01-01')).toBeNull()
    expect(positionReturn([], pts, '2020-01-02')).toBeNull()
  })
})
