/** #202: „dzisiaj” to dzień zegara urządzenia, nie dzień UTC. Strefa testu: Europe/Warsaw; oczekiwane daty wpisane na stałe. */
;(globalThis as any).process.env.TZ = 'Europe/Warsaw'
import { describe, expect, it } from 'vitest'
import { localDay } from '../src/core/day'
import { buildManualReport } from '../src/core/manualReport'

describe('#202: dzień lokalny', () => {
  it('zimą pół godziny po północy czasu polskiego jest już nowy dzień (w UTC jeszcze poprzedni)', () => {
    const d = new Date('2026-12-23T23:30:00Z') // 24.12.2026, 00:30 w Polsce
    expect(d.toISOString().slice(0, 10)).toBe('2026-12-23')
    expect(localDay(d)).toBe('2026-12-24')
  })
  it('latem półtorej godziny po północy czasu polskiego jest już nowy dzień', () => {
    expect(localDay(new Date('2026-07-13T23:30:00Z'))).toBe('2026-07-14') // 14.07.2026, 01:30 w Polsce
  })
  it('w południe i tuż przed północą dzień się zgadza; miesiąc i dzień z zerem na początku', () => {
    expect(localDay(new Date('2026-12-24T11:00:00Z'))).toBe('2026-12-24')
    expect(localDay(new Date('2026-12-24T22:59:00Z'))).toBe('2026-12-24')
    expect(localDay(new Date('2026-03-04T23:00:00Z'))).toBe('2026-03-05')
  })
  it('ręczny stan rachunku: dzisiejszy dzień lokalny jest dozwolony, jutrzejszy nie', () => {
    const a = { key: 'T|1', broker: 'T', number: '1', label: 'Testowy', wrapper: 'Zwykły' } as any
    const today = localDay(new Date('2026-12-23T23:30:00Z'))
    expect(buildManualReport(a, '2026-12-24', [], 100, undefined, today).asOf.slice(0, 10)).toBe('2026-12-24')
    expect(() => buildManualReport(a, '2026-12-25', [], 100, undefined, today)).toThrow(/z przyszłości/)
  })
})
