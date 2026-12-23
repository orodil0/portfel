import { describe, expect, it } from 'vitest'
import { valueLines, type ValuePoint } from '../src/core/history'

/** Generator deterministyczny (LCG) – zbiory testowe bez losowości między przebiegami. */
function series(n: number, seed: number): { tracked: ValuePoint[]; reported: ValuePoint[] } {
  let x = seed
  const rnd = () => (x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296
  const tracked: ValuePoint[] = [], reported: ValuePoint[] = []
  let v = 10_000.37, r = 5_000.11
  for (let i = 0; i < n; i++) {
    const date = new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10)
    const flow = i > 0 && rnd() < 0.2 ? Math.round((rnd() - 0.3) * 400_000) / 100 : 0
    v = i === 0 ? v : v * (1 + (rnd() - 0.5) * 0.04) + flow
    r = i === 0 ? r : r + (rnd() < 0.05 ? Math.round((rnd() - 0.4) * 300_000) / 100 : 0)
    tracked.push({ date, value: v, flow: i === 0 ? v : flow })
    reported.push({ date, value: r, flow: 0 })
  }
  return { tracked, reported }
}

describe('09: zmiana wartości = wpłaty netto + wynik + zmiana stanu bez historii wpłat', () => {
  const sets = { small: series(4, 7), big: series(1500, 42) }
  for (const [name, { tracked, reported }] of Object.entries(sets)) {
    for (const [ccy, rate] of [['PLN', () => 1], ['USD', (d: string) => 3.6 + (Number(d.slice(8, 10)) % 7) * 0.05]] as [string, (d: string) => number][]) {
      it(`${name}, ${ccy}: z rachunkami z raportów`, () => {
        const c = valueLines(tracked, reported, rate)
        const change = c.value.at(-1)!.value - c.value[0].value
        expect(Math.abs(change - (c.flows + c.result + c.loose))).toBeLessThan(0.005)
      })
      it(`${name}, ${ccy}: bez rachunków z raportów`, () => {
        const c = valueLines(tracked, null, rate)
        expect(c.loose).toBe(0)
        expect(Math.abs(c.value.at(-1)!.value - c.value[0].value - (c.flows + c.result))).toBeLessThan(0.005)
      })
    }
  }
  it('saldo rośnie przy stracie: wynik ujemny, wzrost tłumaczą wpłaty', () => {
    const tracked: ValuePoint[] = [{ date: '2026-11-18', value: 10_000, flow: 10_000 }, { date: '2026-12-18', value: 10_958.36, flow: 1_000 }]
    const c = valueLines(tracked, null, () => 1)
    expect(c.flows).toBeCloseTo(1_000, 2)
    expect(c.result).toBeCloseTo(-41.64, 2)
    expect(c.value[1].value - c.value[0].value).toBeGreaterThan(0)
  })
})
