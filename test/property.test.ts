/** Majątek netto M3: nieruchomości – wycena z indeksu NBP, wycena ręczna, najem z ryczałtem, wynik i XIRR. Dane zmyślone. */
import { describe, expect, it } from 'vitest'
import { citySeries, indexProblems, propertiesSummary, quarterOf, rentByYear, rentCountedFrom, rentLumpSum, rentMonths, taxFreeSaleFrom, valuation, type PriceIndex, type Property } from '../src/core/property'
import { wealthProblems } from '../src/core/wealth'

const IX: PriceIndex = { source: 'test', updated: '2026-12-20', quarters: ['2023Q1', '2023Q2', '2023Q3', '2023Q4', '2024Q1', '2026Q2', '2026Q3'],
  cities: { Kraków: [10_000, 11_000, null, 12_000, 12_500, 14_300, 14_850], Gdańsk: [9_000, 9_500, 9_800, 10_000, 10_400, 13_000, 13_300], Gdynia: [8_000, 8_400, 8_600, 9_000, 9_100, 11_000, 11_200],
    Łódź: [6_000, 6_200, 6_300, 6_500, 6_600, 8_000, 8_100], Poznań: [8_000, 8_200, 8_400, 8_600, 8_800, 10_800, 10_900], Warszawa: [12_000, 12_500, 13_000, 13_500, 14_000, 16_700, 17_000], Wrocław: [9_500, 10_000, 10_300, 10_600, 11_000, 12_600, 12_900] } }
const p = (over: Partial<Property> = {}): Property => ({ id: 'n', kind: 'property', name: 'Mieszkanie', city: 'Kraków', area: 48, price: 520_000, bought: '2023-05-10', costs: 30_000, share: 100,
  valuations: [], rent: [], rentTax: { mode: 'ryczałt' }, ...over })
const DAY = '2026-12-19'

describe('wycena', () => {
  it('z indeksu: cena zakupu × (średnia w ostatnim kwartale z danymi ÷ średnia w kwartale zakupu)', () => {
    expect(quarterOf('2023-05-10')).toBe('2023Q2')
    expect(valuation(p(), IX, DAY)).toEqual({ value: 702_000, method: 'indeks', quarter: '2026Q3', baseQuarter: '2023Q2', basis: 'miasto' }) // 520 000 × 14 850 ÷ 11 000
  })
  it('na dzień wcześniejszy bierze ostatni kwartał z danymi nie późniejszy niż ten dzień', () => {
    expect(valuation(p(), IX, '2024-02-01')).toMatchObject({ value: Math.round(520_000 * 12_500 / 11_000 * 100) / 100, quarter: '2024Q1' })
    expect(valuation(p(), IX, '2023-09-30')).toMatchObject({ value: 520_000, quarter: '2023Q2' }) // III kw. 2023 bez danych: zostaje kwartał zakupu
  })
  it('miejscowość spoza bazy: średnia z siedmiu największych miast', () => {
    const avg = (i: number) => ['Gdańsk', 'Gdynia', 'Kraków', 'Łódź', 'Poznań', 'Warszawa', 'Wrocław'].reduce((s, c) => s + IX.cities[c][i]!, 0) / 7
    const v = valuation(p({ city: 'inne' }), IX, DAY)
    expect(v).toMatchObject({ method: 'indeks', basis: 'średnia 7 miast' })
    expect(v.value).toBeCloseTo(520_000 * avg(6) / avg(1), 2)
    expect(citySeries(IX, 'inne').series[2]).toBeNull() // kwartał bez kompletu siedmiu miast
  })
  it('wycena ręczna wygrywa z indeksem – ostatnia nie późniejsza niż dzień', () => {
    const m = p({ valuations: [{ date: '2025-06-01', amount: 600_000 }, { date: '2026-12-01', amount: 610_000 }] })
    expect(valuation(m, IX, DAY)).toEqual({ value: 610_000, method: 'ręczna', asOf: '2026-12-01' })
    expect(valuation(m, IX, '2026-01-01').value).toBe(600_000)
    expect(valuation(m, IX, '2025-01-01').method).toBe('indeks')
  })
  it('bez danych wyceną jest cena zakupu, z podaną przyczyną', () => {
    expect(valuation(p(), null, DAY)).toEqual({ value: 520_000, method: 'cena zakupu', note: 'brak danych o cenach' })
    expect(valuation(p({ bought: '2026-11-05' }), IX, DAY).note).toContain('jeszcze się nie ukazały')
    expect(valuation(p({ bought: '2023-08-05' }), IX, DAY).note).toContain('brak danych NBP za kwartał zakupu')
    expect(valuation(p({ bought: '2019-08-05' }), IX, DAY).method).toBe('cena zakupu')
  })
})

describe('plik z cenami', () => {
  it('poprawny plik przechodzi; odpowiedź, która nie jest plikiem cen, jest odrzucana', () => {
    expect(indexProblems(IX)).toEqual([])
    expect(indexProblems('<!doctype html>')).toEqual(['zły format'])
    expect(indexProblems({ quarters: [], cities: {} })).toEqual(['brak listy kwartałów'])
    expect(indexProblems({ ...IX, quarters: [...IX.quarters].reverse() }).join()).toContain('kwartały nie są rosnące')
    expect(indexProblems({ ...IX, cities: { Kraków: [1, 2] } }).join()).toContain('miasto Kraków')
    expect(indexProblems({ ...IX, cities: { Kraków: IX.cities.Kraków.map(() => -1) } }).join()).toContain('miasto Kraków')
  })
})

describe('najem i podatki', () => {
  it('ryczałt: 8,5% do 100 000 zł, 12,5% od nadwyżki', () => {
    expect(rentLumpSum(38_400)).toBe(3264)
    expect(rentLumpSum(100_000)).toBe(8500)
    expect(rentLumpSum(120_000)).toBe(11_000)
  })
  it('miesiąc liczy się po 15. dniu; zmiana kwot i pustostan z historii', () => {
    const r = p({ rent: [{ from: '2026-01-01', income: 3_000, costs: 600 }, { from: '2026-07-20', income: 0, costs: 600 }, { from: '2026-09-10', income: 3_200, costs: 650 }] })
    const ms = rentMonths(r, DAY)
    expect(ms).toHaveLength(12) // grudzień już po 15.
    expect(ms.map(x => x.income)).toEqual([3000, 3000, 3000, 3000, 3000, 3000, 3000, 0, 3200, 3200, 3200, 3200]) // wpis z 20.07 działa od sierpnia
    expect(rentMonths(r, '2026-12-14')).toHaveLength(11)
    const y = rentByYear([r], 2026, DAY).get('n')!
    expect(y).toEqual({ income: 33_800, costs: 7_400, tax: 2873, net: 23_527 })
  })
  it('udział 50%: przychód, koszty i podatek od połowy', () => {
    const r = p({ share: 50, rent: [{ from: '2026-01-01', income: 3_000, costs: 600 }] })
    expect(rentByYear([r], 2026, DAY).get('n')).toEqual({ income: 18_000, costs: 3_600, tax: 1530, net: 12_870 })
  })
  it('jeden limit 100 000 zł na wszystkie najmy prywatne; podatek dzielony proporcjonalnie do przychodu', () => {
    const a = p({ id: 'a', rent: [{ from: '2026-01-01', income: 6_000, costs: 0 }] }), b = p({ id: 'b', rent: [{ from: '2026-01-01', income: 4_000, costs: 0 }] })
    const m = rentByYear([a, b], 2026, DAY) // razem 120 000 zł → 11 000 zł ryczałtu
    expect(m.get('a')!.tax).toBe(6600)
    expect(m.get('b')!.tax).toBe(4400)
  })
  it('najem w działalności: stawka użytkownika od dochodu, poza limitem ryczałtu', () => {
    const a = p({ id: 'a', rent: [{ from: '2026-01-01', income: 10_000, costs: 2_000 }], rentTax: { mode: 'stawka', rate: 19 } }), b = p({ id: 'b', rent: [{ from: '2026-01-01', income: 4_000, costs: 0 }] })
    const m = rentByYear([a, b], 2026, DAY)
    expect(m.get('a')!.tax).toBe(18_240) // (120 000 − 24 000) × 19%
    expect(m.get('b')!.tax).toBe(4080)   // 48 000 × 8,5%
  })
  it('sprzedaż wolna od podatku po 5 latach od końca roku zakupu', () => {
    expect(taxFreeSaleFrom(p())).toBe('2029-01-01')
    expect(taxFreeSaleFrom(p({ bought: '2023-12-31' }))).toBe('2029-01-01')
    expect(taxFreeSaleFrom(p({ bought: '2024-01-01' }))).toBe('2030-01-01')
  })
})

describe('zestawienie nieruchomości', () => {
  it('wynik = zmiana wyceny ponad koszt + najem netto; udział przelicza wszystko; LTV z kredytu', () => {
    const r = p({ share: 50, rent: [{ from: '2026-01-01', income: 3_000, costs: 600 }] })
    const s = propertiesSummary([r, { kind: 'saving' }], IX, DAY, id => id === 'n' ? 140_400 : 0)
    const row = s.rows[0]
    expect(row).toMatchObject({ value: 351_000, cost: 275_000, gain: 76_000, rentNet: 12_870, result: 88_870, taxFreeFrom: '2029-01-01', debt: 140_400 })
    expect(row.ltv).toBeCloseTo(0.4, 6)
    expect(row.xirr).toBeGreaterThan(0)
    expect(s).toMatchObject({ value: 351_000, cost: 275_000, result: 88_870 })
    expect(s.rentYear.net).toBe(12_870)
  })
  it('XIRR: zakup jako wpłata, wycena jako wartość końcowa – wzrost o 21% w dwa lata to ok. 10% rocznie', () => {
    const r = p({ price: 100_000, costs: 0, bought: '2024-12-19', valuations: [{ date: DAY, amount: 121_000 }] })
    expect(propertiesSummary([r], null, DAY).rows[0].xirr).toBeCloseTo(0.1, 2)
  })
  it('bez nieruchomości: puste zestawienie', () => {
    expect(propertiesSummary([{ kind: 'loan' }], IX, DAY)).toMatchObject({ rows: [], value: 0, result: 0 })
  })
})

describe('kontrola wpisu', () => {
  it('poprawna nieruchomość przechodzi kontrolę wspólną dla tabeli wealth', () => {
    expect(wealthProblems(p({ valuations: [{ date: '2026-12-01', amount: 610_000 }], rent: [{ from: '2026-01-01', income: 3_200, costs: 700 }], rentTax: { mode: 'stawka', rate: 12 } }))).toEqual([])
  })
  it.each([
    ['brak miasta', { city: '' }],
    ['błędna powierzchnia', { area: 0 }],
    ['cena zakupu musi być większa od zera', { price: 0 }],
    ['błędna data zakupu', { bought: '05.2023' }],
    ['błędne koszty zakupu', { costs: -1 }],
    ['udział poza zakresem', { share: 0 }],
    ['udział poza zakresem', { share: 101 }],
    ['wycena nr 1', { valuations: [{ date: '2026-12-01', amount: -5 }] }],
    ['brak listy wycen', { valuations: undefined }],
    ['najem nr 1', { rent: [{ from: '2026-01-01', income: -1, costs: 0 }] }],
    ['drugi wpis od dnia', { rent: [{ from: '2026-01-01', income: 1, costs: 0 }, { from: '2026-01-01', income: 2, costs: 0 }] }],
    ['błędna forma opodatkowania najmu', { rentTax: { mode: 'stawka' } }],
    ['błędna forma opodatkowania najmu', { rentTax: { mode: 'skala' } }],
  ] as [string, object][])('%s', (msg, over) => { expect(wealthProblems({ ...p(), ...over }).join('; ')).toContain(msg) })
})

describe('#216: najem i wycena sprzed dnia zakupu nie wchodzą do wyniku', () => {
  const D = '2026-12-23'
  const a = (from: string, bought = '2026-07-01', over: Partial<Property> = {}) => p({ id: 'a', name: 'A', price: 200_000, costs: 0, bought, rentTax: { mode: 'stawka', rate: 0 }, rent: [{ from, income: 1_000, costs: 0 }], ...over })
  const b = p({ id: 'b', name: 'B', bought: '2025-01-01' })
  const rowA = (items: Property[]) => propertiesSummary(items, null, D).rows.find(r => r.item.id === 'a')!

  it('tabela audytora: 6000 zł i ta sama stopa dla każdej daty najmu, z lokalem B i bez niego', () => {
    const ref = rowA([a('2026-07-01')])
    expect(ref.result).toBe(6_000)
    expect(ref.xirr! * 100).toBeCloseTo(6.44, 1)
    for (const from of ['2026-07-01', '2026-01-01', '2025-01-01', '2019-03-10']) for (const items of [[a(from)], [a(from), b], [b, a(from)]]) {
      const r = rowA(items)
      expect([from, items.length, r.result, r.rentNet]).toEqual([from, items.length, 6_000, 6_000])
      expect(r.xirr).toBeCloseTo(ref.xirr!, 10)
    }
  })
  it('dodanie i usunięcie starszego lokalu bez najmu nie zmienia wiersza A', () => {
    const before = rowA([a('2025-01-01')]), withB = rowA([a('2025-01-01'), b]), after = rowA([a('2025-01-01')])
    expect(withB).toEqual(before)
    expect(after).toEqual(before)
  })
  it('najem od dnia zakupu: miesiąc zakupu liczy się, gdy zakup jest najpóźniej 15. dnia', () => {
    expect(rentMonths(a('2026-07-01'), D).map(x => x.ym)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'])
    expect(rentMonths(a('2026-07-15', '2026-07-15'), D)).toHaveLength(6)
    expect(rentCountedFrom(a('2026-07-01'))).toBeNull()
  })
  it('zakup po 15. dniu miesiąca: ten miesiąc nie jest liczony', () => {
    expect(rentMonths(a('2026-07-01', '2026-07-20'), D).map(x => x.ym)).toEqual(['2026-08', '2026-09', '2026-10', '2026-11', '2026-12'])
    expect(rowA([a('2026-07-01', '2026-07-20')]).result).toBe(5_000)
    expect(rentCountedFrom(a('2026-07-01', '2026-07-20'))).toBe('2026-08')
    expect(rentCountedFrom(a('2026-01-01', '2026-12-20'))).toBe('2027-01')
    expect(rentCountedFrom(a('2025-01-01'))).toBe('2026-07')
  })
  it('ryczałt: miesiące sprzed zakupu nie podnoszą przychodu ponad limit ani podatku innych lokali', () => {
    const big = (from: string) => a(from, '2026-07-01', { rentTax: { mode: 'ryczałt' }, rent: [{ from, income: 10_000, costs: 0 }] })
    const other = p({ id: 'c', name: 'C', bought: '2020-01-01', rent: [{ from: '2020-01-01', income: 2_000, costs: 0 }] })
    for (const from of ['2026-07-01', '2026-01-01']) {
      const y = rentByYear([big(from), other], 2026, D)
      expect(y.get('a')).toEqual({ income: 60_000, costs: 0, tax: 5_100, net: 54_900 })
      expect(y.get('c')).toEqual({ income: 24_000, costs: 0, tax: 2_040, net: 21_960 })
    }
  })
  it('późniejszy wpis najmu zastępuje wcześniejszą umowę dopiero od swojego dnia', () => {
    const r = a('2025-01-01', '2026-07-01', { rent: [{ from: '2025-01-01', income: 1_000, costs: 0 }, { from: '2026-10-01', income: 1_500, costs: 100 }] })
    expect(rentMonths(r, D).map(x => x.income)).toEqual([1000, 1000, 1000, 1500, 1500, 1500])
  })
  it('wycena ręczna sprzed zakupu nie zastępuje szacunku; z dnia zakupu działa', () => {
    expect(valuation(p({ valuations: [{ date: '2023-05-09', amount: 1 }] }), IX, DAY).method).toBe('indeks')
    expect(valuation(p({ valuations: [{ date: '2023-05-10', amount: 530_000 }] }), IX, DAY)).toEqual({ value: 530_000, method: 'ręczna', asOf: '2023-05-10' })
  })
  it('dane ze sprzecznymi datami przechodzą walidację (kopia się odtwarza, historia zostaje)', () => {
    expect(wealthProblems(a('2025-01-01'))).toEqual([])
  })
})
