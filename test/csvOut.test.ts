import { describe, expect, it } from 'vitest'
import { csvField, csvFile, csvLine } from '../src/core/csvOut'
import { n2 } from '../src/fmt'

describe('A19: zapis pól w eksportach CSV', () => {
  it('średnik, cudzysłów i nowa linia w treści nie przesuwają kolumn', () => {
    expect(csvLine(['2026-01-02', 'Konto; wspólne', 'ABC'])).toBe('2026-01-02;"Konto; wspólne";ABC')
    expect(csvField('ETF "World"')).toBe('"ETF ""World"""')
    expect(csvField('wiersz 1\nwiersz 2')).toBe('"wiersz 1\nwiersz 2"')
    expect(csvLine(['a', 'Konto; x', 'b']).match(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/g)?.length).toBe(2)
  })
  it('tekst wyglądający na formułę dostaje apostrof', () => {
    for (const bad of ['=HYPERLINK("http://x";"y")', '+SUM(A1:A9)', '-cmd|x', '−2+3', '@SUM(A1)', '\tx', '=1+1'])
      expect(csvField(bad).replace(/^"/, '')[0]).toBe("'")
    expect(csvField('=A1;B1')).toBe('"\'=A1;B1"')
  })
  it('liczby zostają liczbami – także ujemne i w polskim zapisie', () => {
    expect(csvField(-12.5)).toBe('-12.5')
    expect(csvField(n2(-1234.56))).toBe(n2(-1234.56))
    expect(csvField('-1 234,56')).toBe('-1 234,56')
    expect(csvField('+5')).toBe('+5')
    expect(csvField('−7,10')).toBe('−7,10')
    expect(csvField(0)).toBe('0')
  })
  it('puste wartości i cały plik z BOM', () => {
    expect(csvLine([null, undefined, '', NaN])).toBe(';;;')
    expect(csvFile(['a', 'b'], [[1, 'x;y']])).toBe('\ufeffa;b\n1;"x;y"')
  })
})
