import { describe, expect, it } from 'vitest'
// @ts-ignore – moduł JS uruchamiany w GitHub Actions
import { parseGpwArchive, parseFredCsv, parseYahoo, mergeSeries, mergeSplits, sameMethod, PRICE_METHOD, weekdays, backfillRange } from '../feed/parse.mjs'
import { FX } from '../src/core/fx'
import { splitBreak, twr, valueSeries } from '../src/core/history'
import { PRICE_METHOD as APP_METHOD } from '../src/core/sources/feed'
import type { Tx } from '../src/core/types'

// Fragment prawdziwej strony archiwum GPW z 11.12.2026.
const gpwHtml = `<table><thead><tr><th>Nazwa</th><th>Waluta</th><th>Kurs otwarcia</th><th>Kurs maksymalny</th><th>Kurs minimalny</th><th>Kurs zamknięcia</th><th>Zmiana kursu %</th><th>Wartość obrotu (w tys.)</th></tr></thead><tbody>
<tr> <td class="left"><span class="footable-toggle"></span>WIG20</td> <td class="text-right"></td> <td class="text-right">4&nbsp;040,65</td> <td class="text-right">4&nbsp;040,65</td> <td class="text-right">3&nbsp;959,36</td> <td class="text-right">4&nbsp;007,53</td> <td class="text-right">-1,53</td> <td class="text-right">2&nbsp;125&nbsp;048,46</td> </tr>
<tr> <td class="left">CDPROJEKT</td> <td class="text-right">PLN</td> <td class="text-right">292,0000</td> <td class="text-right">296,4000</td> <td class="text-right">281,9000</td> <td class="text-right">295,3000</td> <td class="text-right">1,27</td> <td class="text-right">151&nbsp;922,85</td> </tr>
<tr><td>BRAKKURSU</td><td>PLN</td><td>-</td><td>-</td><td>-</td><td>-</td><td>-</td><td>0</td></tr>
</tbody></table>`

describe('dzienny plik notowań', () => {
  it('archiwum GPW: indeksy i akcje, polskie liczby, pomija brak kursu', () => {
    expect(parseGpwArchive(gpwHtml)).toEqual([{ name: 'WIG20', currency: null, close: 4007.53 }, { name: 'CDPROJEKT', currency: 'PLN', close: 295.3 }])
  })
  it('FRED CSV: pomija dni bez notowań', () => {
    expect(parseFredCsv('observation_date,SP500\n2026-12-10,6990.1\n2026-12-11,\n2026-12-12,.\n2026-12-14,6984.58\n')).toEqual([{ date: '2026-12-10', value: 6990.1 }, { date: '2026-12-14', value: 6984.58 }])
  })
  it('Yahoo: kurs zamknięcia bez korekty dywidendowej (#66), brak kursu pominięty', () => {
    const j = { chart: { result: [{ meta: { currency: 'EUR' }, timestamp: [1797062400, 1797148800], indicators: { quote: [{ close: [1, null] }], adjclose: [{ adjclose: [0.9, 0.95] }] } }] } }
    expect(parseYahoo(j)).toEqual({ currency: 'EUR', splits: [], points: [{ date: new Date(1797062400e3).toISOString().slice(0, 10), value: 1 }] })
  })
  it('scalanie źródeł: pierwsze ma pierwszeństwo, drugie uzupełnia luki', () => {
    const fred = [{ date: '2026-12-10', value: 10 }], yahoo = [{ date: '2026-12-10', value: 99 }, { date: '2026-12-11', value: 11 }]
    expect(mergeSeries(fred, yahoo)).toEqual([{ date: '2026-12-10', value: 10 }, { date: '2026-12-11', value: 11 }])
  })
  it('dni robocze', () => { expect(weekdays('2026-12-11', '2026-12-15')).toEqual(['2026-12-11', '2026-12-14', '2026-12-15']) })
})

describe('Yahoo: sesja w toku', () => {
  it('pomija niezamknięty kurs z bieżącej sesji', () => {
    const j = { chart: { result: [{ meta: { currency: 'USD', currentTradingPeriod: { regular: { start: 1797345000, end: 1797368400 } } },
      timestamp: [1797258600, 1797345000], indicators: { quote: [{ close: [10, 11] }] } }] } }
    expect(parseYahoo(j, 1797354000 * 1000).points).toEqual([{ date: '2026-12-14', value: 10 }])
    expect(parseYahoo(j, 1797372000 * 1000).points.length).toBe(2)
  })
})

describe('dociąganie historii notowań wstecz', () => {
  it('porcja przed najstarszym dniem, nie dalej niż cel', () => {
    expect(backfillRange('2025-11-10', '2019-01-01', 365)).toEqual({ from: '2024-11-10', to: '2025-11-09' })
    expect(backfillRange('2019-06-01', '2019-01-01', 365)).toEqual({ from: '2019-01-01', to: '2019-05-31' })
    expect(backfillRange('2019-01-01', '2019-01-01', 365)).toBeNull()
    expect(backfillRange(undefined, '2019-01-01', 365)).toBeNull()
  })
})

// #66 wariant A: od parsera do valueSeries i TWR, dane syntetyczne (2 i 3 lutego 2026).
describe('#66: dywidenda liczona raz – kurs bez korekty + faktyczna wypłata', () => {
  const t = (d: string) => Date.parse(d + 'T15:00:00Z') / 1000
  const yahoo = (close: number[], adj: number[], events?: unknown) => ({ chart: { result: [{ meta: { currency: 'PLN' }, timestamp: [t('2026-02-02'), t('2026-02-03')],
    indicators: { quote: [{ close }], adjclose: [{ adjclose: adj }] }, ...(events ? { events } : {}) }] } })
  const b = { account: 'A|1', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
  const fx = new FX({}, {})
  const run = (tx: Tx[], pts: { date: string; value: number }[], from?: string) => {
    const priceAt = (_s: string, d: string) => { if (from && d < from) return null; const p = [...pts].reverse().find(x => x.date <= d); return p ? { value: p.value, currency: 'PLN' } : null }
    return valueSeries(tx, () => true, priceAt, fx, ['2026-02-02', '2026-02-03'], true).points
  }
  const base: Tx[] = [{ ...b, date: '2026-02-01', type: 'DEPOSIT', amount: 100 }, { ...b, date: '2026-02-01', type: 'BUY', symbol: 'ABC', quantity: 1, price: 100 }]

  it('cena 100 → 90 i dywidenda 10: wartość 100 → 100, TWR 0% (nie +11,11%)', () => {
    const { points } = parseYahoo(yahoo([100, 90], [90, 90]), Date.parse('2026-03-01'))
    expect(points.map((p: { value: number }) => p.value)).toEqual([100, 90])
    const vs = run([...base, { ...b, date: '2026-02-03', type: 'DIVIDEND', symbol: 'ABC', amount: 10 }], points)
    expect(vs.map(p => p.value)).toEqual([100, 100]); expect(twr(vs).at(-1)!.value).toBeCloseTo(0)
  })
  it('z podatkiem u źródła 2 od dywidendy 10: wartość 98', () => {
    const { points } = parseYahoo(yahoo([100, 90], [90, 90]), Date.parse('2026-03-01'))
    const vs = run([...base, { ...b, date: '2026-02-03', type: 'DIVIDEND', symbol: 'ABC', amount: 10 }, { ...b, date: '2026-02-03', type: 'WHT', symbol: 'ABC', amount: -2 }], points)
    expect(vs.at(-1)!.value).toBe(98)
  })
  it('podział 2:1: lista podziałów z Yahoo, przerwa w porównaniu, a po uzgodnieniu sztuk wartość zachowana', () => {
    const y = parseYahoo(yahoo([50, 50], [50, 50], { splits: { x: { date: t('2026-02-03'), numerator: 2, denominator: 1 } } }), Date.parse('2026-03-01'))
    expect(y.splits).toEqual([{ date: '2026-02-03', ratio: 2 }])
    expect(splitBreak(y.splits, '2026-02-01T10:00:00Z')).toBe('2026-02-03') // kupione przed podziałem: notowania sprzed 3.02 nie pasują do starych sztuk
    expect(splitBreak(y.splits, '2026-02-04')).toBeNull(); expect(splitBreak(undefined, '2026-02-01')).toBeNull()
    // historia z dopisaną drugą sztuką w dniu podziału (bez kosztu): przed przerwą po koszcie 100, po niej 2 × 50 = 100
    const tx: Tx[] = [...base, { ...b, date: '2026-02-03', type: 'BUY', symbol: 'ABC', quantity: 1, price: 0, source: 'opening' }]
    const vs = run(tx, y.points, splitBreak(y.splits, '2026-02-01')!)
    expect(vs.map(p => p.value)).toEqual([100, 100])
  })
  it('wersja metody: starej serii nie łączymy z nową; podziały scalane po dacie; aplikacja i generator mają tę samą wersję', () => {
    expect(sameMethod({ points: [] })).toBe(false); expect(sameMethod({ method: PRICE_METHOD })).toBe(true); expect(sameMethod(undefined)).toBe(false)
    expect(mergeSplits([{ date: '2026-02-03', ratio: 2 }], [{ date: '2026-02-03', ratio: 2 }, { date: '2020-01-01', ratio: 4 }])).toEqual([{ date: '2020-01-01', ratio: 4 }, { date: '2026-02-03', ratio: 2 }])
    expect(APP_METHOD).toBe(PRICE_METHOD)
  })
})
