/** Majątek netto M3: odczyt arkusza cen mieszkań NBP (układ jak w pliku ceny_mieszkan.xlsx, liczby zmyślone). */
import { describe, expect, it } from 'vitest'
// @ts-expect-error moduł generatora danych jest zwykłym plikiem .mjs bez typów
import { barnProblems, parseBarn, quarterId } from '../feed/barn.mjs'
import { indexProblems, valuation, type Property } from '../src/core/property'

const CITIES = ['Białystok', 'Bydgoszcz', 'Gdańsk', 'Gdynia**', 'Katowice', 'Kielce', 'Kraków', 'Lublin', 'Łódź', 'Olsztyn', 'Opole', 'Poznań', 'Rzeszów', 'Szczecin', 'Warszawa', 'Wrocław', 'Zielona Góra']
const N = null
/** Arkusz: blok cen ofertowych (ze średnimi dla grup miast), dwie puste kolumny, blok cen transakcyjnych. */
function sheet(quarters: string[], price: (q: number, c: number) => number | null) {
  const pad = (n: number) => Array(n).fill(N)
  const rows: unknown[][] = [
    ['Rynek wtórny', ...pad(22), 'Rynek wtórny'], ['Existing stock market'], ['PLN/1 sq.m.'],
    [N, 'Ceny ofertowe', ...pad(16), 'średnia', ...pad(5), 'Ceny transakcyjne'], [N, 'Offer prices', ...pad(16), 'mean', ...pad(5), 'Transaction prices'],
    [...pad(18), '7 cities', '10 cities', '6 cities (without Warszawa)'],
    ['Kwartał', ...CITIES.map(c => c.replace(/\*+$/, '')), '7 miast', '10 miast', '6 miast bez Warszawy', N, N, 'Kwartał', ...CITIES, '7 miast', '10 miast'],
  ]
  quarters.forEach((q, qi) => rows.push([q, ...CITIES.map(() => 99_999), 1, 2, 3, N, N, q, ...CITIES.map((_, ci) => price(qi, ci)), 4, 5]))
  rows.push([N, N, N, N, '* przypis pod tabelą'])
  return rows
}
const QS = Array.from({ length: 44 }, (_, i) => `${['I', 'II', 'III', 'IV'][i % 4]} ${2016 + Math.floor(i / 4)}`)

describe('arkusz NBP', () => {
  it('kwartał: „III 2006” → 2006Q3', () => {
    expect(quarterId('III 2006')).toBe('2006Q3')
    expect(quarterId(' IV 2025 ')).toBe('2025Q4')
    expect(quarterId('I 2026')).toBe('2026Q1')
    expect(quarterId('Kwartał')).toBeNull()
    expect(quarterId(null)).toBeNull()
  })
  it('bierze blok cen transakcyjnych (nie ofertowych), 17 miast bez średnich grupowych, nazwy bez gwiazdek', () => {
    const d = parseBarn(sheet(QS, (q, c) => (c === 5 && q < 2 ? null : 8000 + 100 * q + c + 0.4)))
    expect(d.quarters[0]).toBe('2016Q1')
    expect(d.quarters).toHaveLength(44)
    expect(Object.keys(d.cities)).toEqual(CITIES.map(c => c.replace(/\*+$/, '')))
    expect(d.cities.Gdynia[0]).toBe(8003)          // zaokrąglone do złotówki, z bloku transakcyjnego
    expect(d.cities.Kielce.slice(0, 3)).toEqual([null, null, 8205])
    expect(d.cities['7 miast']).toBeUndefined()
    expect(barnProblems(d)).toEqual([])
    // wynik jest poprawnym plikiem cen dla aplikacji i daje wycenę
    const file = { source: 'test', updated: '2026-12-20', ...d }
    expect(indexProblems(file)).toEqual([])
    const p: Property = { id: 'n', kind: 'property', name: 'M', city: 'Kraków', price: 500_000, bought: '2020-02-01', costs: 0, share: 100, valuations: [], rent: [], rentTax: { mode: 'ryczałt' } }
    expect(valuation(p, file, '2026-12-19')).toMatchObject({ method: 'indeks', quarter: '2026Q4', baseQuarter: '2020Q1', value: Math.round(500_000 * 12306 / 9606 * 100) / 100 })
  })
  it('zmieniony układ arkusza jest błędem, a nie pustym wynikiem', () => {
    expect(() => parseBarn([['coś innego']])).toThrow(/Kwartał/)
    expect(() => parseBarn(sheet(QS, () => 1).map(r => r.map(c => (c === 'Ceny transakcyjne' ? 'Ceny' : c))))).toThrow(/Ceny transakcyjne/)
  })
  it('kontrola przed zapisem: za krótka seria, cena poza zakresem, brak dużego miasta, cofnięcie względem zapisanego pliku', () => {
    const ok = parseBarn(sheet(QS, (q, c) => 8000 + 100 * q + c))
    expect(barnProblems(parseBarn(sheet(QS.slice(0, 10), () => 9000))).join()).toContain('za mało kwartałów')
    expect(barnProblems(parseBarn(sheet(QS, (q, c) => (c === 0 ? 5 : 9000)))).join()).toContain('Białystok: cena poza zakresem')
    expect(barnProblems(parseBarn(sheet(QS, (q, c) => (c === 14 && q > 30 ? null : 9000)))).join()).toContain('Warszawa: brak danych w ostatnich czterech kwartałach')
    const { Warszawa: _w, ...rest } = ok.cities
    expect(barnProblems({ ...ok, cities: rest }).join()).toContain('brak miasta Warszawa')
    expect(barnProblems(ok, { quarters: [...ok.quarters, '2027Q1'] }).join()).toContain('kończy się wcześniej')
    expect(barnProblems(ok, { quarters: ok.quarters })).toEqual([])
  })
})
