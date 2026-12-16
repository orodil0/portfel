import { describe, expect, it } from 'vitest'
// @ts-ignore – moduł JS uruchamiany w GitHub Actions
import { parseGpwArchive, parseFredCsv, parseYahoo, mergeSeries, weekdays, backfillRange } from '../feed/parse.mjs'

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
  it('Yahoo: cena skorygowana', () => {
    const j = { chart: { result: [{ meta: { currency: 'EUR' }, timestamp: [1797062400, 1797148800], indicators: { quote: [{ close: [1, 2] }], adjclose: [{ adjclose: [0.9, null] }] } }] } }
    expect(parseYahoo(j)).toEqual({ currency: 'EUR', points: [{ date: new Date(1797062400e3).toISOString().slice(0, 10), value: 0.9 }] })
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
