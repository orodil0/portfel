/** Słownik miar: nazwy bez powtórzeń, formaty liczb według docs/slownik-miar.md. */
import { describe, it, expect } from 'vitest'
// @ts-ignore – surowy tekst pliku (Vite ?raw)
import doc from '../docs/slownik-miar.md?raw'
import { MEASURES, accountsCount, dateRange, periodLabel, trackedLabel, valueLabel, versus } from '../src/ui/labels'
import { inCcy, n2, n2csv, pct, pp, sign, zero, zl, zl0, zlSigned } from '../src/fmt'

const nb = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ')

describe('słownik miar: nazwy', () => {
  it('żadne dwie miary nie mają tej samej nazwy', () => {
    const names = Object.values(MEASURES)
    expect(new Set(names).size).toBe(names.length)
  })
  it('każda nazwa z modułu jest opisana w docs/slownik-miar.md', () => {
    for (const name of Object.values(MEASURES)) expect(doc, name).toContain(`| ${name}`)
    expect(doc).toContain('Porównanie z [indeks]')
  })
  it('nagłówek wartości: liczba rachunków, nazwa jednego rachunku, znana wartość przy braku cen', () => {
    expect(valueLabel(3)).toBe('Wartość · 3 rachunki')
    expect(valueLabel(1, 'Moje IKE')).toBe('Wartość · Moje IKE')
    expect(valueLabel(1)).toBe('Wartość · 1 rachunek')
    expect(valueLabel(5, undefined, 2)).toBe('Znana wartość · brak ceny 2 poz.')
    expect([1, 2, 5, 12, 22, 25].map(accountsCount)).toEqual(['1 rachunek', '2 rachunki', '5 rachunków', '12 rachunków', '22 rachunki', '25 rachunków'])
    expect(trackedLabel(2, 3)).toBe('Wartość objęta wynikiem · 2 z 3')
    expect(versus('WIG')).toBe('Porównanie z WIG')
  })
  it('okres z rzeczywistymi datami', () => {
    expect(periodLabel('3M', '2026-09-18', '2026-12-18')).toBe('3M · 18.09–18.12.2026')
    expect(dateRange('2025-12-18', '2026-03-18')).toBe('18.12.2025–18.03.2026')
  })
})

describe('słownik miar: formaty liczb', () => {
  it('zero ma zawsze postać „0,00 zł” i „0,00%” – bez znaku i bez koloru', () => {
    for (const v of [0, -0, 0.004, -0.004, -0.0049999]) {
      expect(nb(zl(v))).toBe('0,00 zł'); expect(nb(zlSigned(v))).toBe('0,00 zł'); expect(n2(v)).toBe('0,00'); expect(nb(inCcy(v, 'USD'))).toBe('0,00 USD')
      expect(pct(v)).toBe('0,00%'); expect(pp(v)).toBe('0,00 p.p.'); expect(sign(v)).toBe('')
    }
    expect(nb(zl0(-0.4))).toBe('0 zł')
    expect(zero(0.005)).toBe(0.005)
  })
  it('minus to „−” (U+2212); plus tylko przy wyniku i zmianie', () => {
    expect(pct(-0.37)).toBe('−0,37%'); expect(pct(1.25)).toBe('+1,25%')
    expect(pp(-1.5)).toBe('−1,50 p.p.'); expect(pp(1.5)).toBe('+1,50 p.p.'); expect(pp(-1.5, true)).toBe('1,50 p.p.')
    expect(nb(zl(-41.64))).toBe('−41,64 zł'); expect(nb(zl(1402.59))).toBe('1402,59 zł')
    expect(nb(zlSigned(1402.59))).toBe('+1402,59 zł'); expect(nb(zlSigned(-41.64))).toBe('−41,64 zł')
    expect([sign(-0.01), sign(0.01)]).toEqual(['neg', 'pos'])
    // plik CSV: zwykły minus, żeby arkusz czytał liczbę
    expect([n2(-50), n2csv(-50), n2csv(-0.001)]).toEqual(['−50,00', '-50,00', '0,00'])
  })
  it('brak wartości i wartość nieskończona to „—”', () => {
    for (const f of [zl, zl0, zlSigned, n2, pct, pp]) expect([f(null), f(undefined), f(NaN), f(Infinity)]).toEqual(['—', '—', '—', '—'])
  })
})
