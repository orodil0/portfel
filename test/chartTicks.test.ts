import { describe, expect, it } from 'vitest'
import { tickPct, timeTicks } from '../src/ui/LineChart'
import { sampleDates } from '../src/core/history'

describe('podpisy osi czasu', () => {
  it('krótki okres: dni', () => {
    expect(timeTicks(sampleDates('2026-11-16', '2026-12-16', 1)).map(t => t.label).slice(0, 2)).toEqual(['16 lis', '22 lis'])
  })
  it('do ~2 lat: miesiące, rok przy pierwszym podpisie i styczniu', () => {
    const l = timeTicks(sampleDates('2025-11-10', '2026-12-16', 3)).map(t => t.label)
    expect(l[0]).toBe('gru 2025'); expect(l[1]).toBe('mar 2026'); expect(l.length).toBeLessThanOrEqual(7)
  })
  it('długi okres: lata', () => {
    expect(timeTicks(sampleDates('2019-01-01', '2026-12-16', 7)).map(t => t.label)).toEqual(['2020', '2021', '2022', '2023', '2024', '2025', '2026'].filter((_, i) => i % 2 === 0))
  })
})

it('podpisy osi Y', () => {
  expect([tickPct(0), tickPct(10), tickPct(200), tickPct(-5), tickPct(2.5)]).toEqual(['0%', '+10%', '+200%', '−5%', '+2,5%'])
})
