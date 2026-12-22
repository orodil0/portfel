import { describe, expect, it } from 'vitest'
import { maxTxId, waitUntil } from '../src/core/waitUntil'

describe('czekanie na świeży model przed kontrolą gotówki', () => {
  it('warunek spełnia się po kilku sprawdzeniach: zwraca true, nie czeka do końca', async () => {
    let n = 0
    const t0 = Date.now()
    expect(await waitUntil(() => ++n >= 4, 2000, 5)).toBe(true)
    expect(n).toBe(4); expect(Date.now() - t0).toBeLessThan(1000)
  })
  it('warunek spełniony od razu: bez czekania; niespełniony: false po limicie', async () => {
    expect(await waitUntil(() => true, 50, 5)).toBe(true)
    expect(await waitUntil(() => false, 30, 5)).toBe(false)
  })
  it('maxTxId: najwyższy id, 0 dla pustej listy, wiersze bez id pomijane', () => {
    expect(maxTxId([{ id: 3 }, { id: 9 }, {}, { id: 4 }])).toBe(9)
    expect(maxTxId([])).toBe(0)
  })
})
