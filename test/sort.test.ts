import { describe, expect, it } from 'vitest'
import { compareValues, nextSort, sortRows } from '../src/core/sort'

describe('sortowanie tabel', () => {
  const rows = [{ n: 'Żabka', v: 10 }, { n: 'abc', v: null }, { n: 'Ćma', v: -5 }, { n: 'seria 10', v: 3 }, { n: 'seria 2', v: 3 }]
  it('liczby liczbowo w obu kierunkach; brak wartości zawsze na końcu', () => {
    expect(sortRows(rows, r => r.v, 'desc').map(r => r.v)).toEqual([10, 3, 3, -5, null])
    expect(sortRows(rows, r => r.v, 'asc').map(r => r.v)).toEqual([-5, 3, 3, 10, null])
    expect(compareValues(NaN, 1)).toBe(1); expect(compareValues('', 'a', 'desc')).toBe(1); expect(compareValues(undefined, null)).toBe(0)
  })
  it('teksty po polsku, bez względu na wielkość liter, z liczbami w tekście', () => {
    expect(sortRows(rows, r => r.n, 'asc').map(r => r.n)).toEqual(['abc', 'Ćma', 'seria 2', 'seria 10', 'Żabka'])
  })
  it('stabilnie: równe wartości zachowują kolejność wyjściową; bez sortowania – kolejność wyjściowa, bez zmiany tablicy', () => {
    expect(sortRows(rows, r => r.v, 'desc').filter(r => r.v === 3).map(r => r.n)).toEqual(['seria 10', 'seria 2'])
    const out = sortRows(rows, undefined)
    expect(out).toEqual(rows); expect(out).not.toBe(rows)
  })
  it('kolejne kliknięcia: liczby malejąco → rosnąco → wyjściowa; teksty rosnąco → malejąco → wyjściowa; inna kolumna zaczyna od nowa', () => {
    const a = nextSort(null, 'v', true), b = nextSort(a, 'v', true)
    expect([a, b, nextSort(b, 'v', true)]).toEqual([{ key: 'v', dir: 'desc' }, { key: 'v', dir: 'asc' }, null])
    const c = nextSort(null, 'n', false)
    expect([c, nextSort(c, 'n', false), nextSort(b, 'n', false)]).toEqual([{ key: 'n', dir: 'asc' }, { key: 'n', dir: 'desc' }, { key: 'n', dir: 'asc' }])
  })
})
