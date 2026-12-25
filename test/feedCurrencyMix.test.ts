/** Seria w euro z pojedynczym dniem podanym w dolarach: rozpoznawana po zgodności nadwyżki z kursem EUR/USD (liczby zmyślone). */
// @ts-ignore – moduł .mjs generatora, bez typów
import { dropCurrencyMix, nbpTableName, nbpEurUsd } from '../feed/parse.mjs'
import { describe, expect, it, vi } from 'vitest'

const pts = (...v: number[]) => v.map((value, i) => ({ date: `2026-03-0${i + 2}`, value }))
const values = async (p: { date: string; value: number }[], rate: number | null, splits: unknown[] = [], safe?: Set<string>) =>
  (await dropCurrencyMix(p, async () => rate, splits, safe)).map((x: { value: number }) => x.value)

describe('kurs w dolarach w serii w euro', () => {
  it('pojedynczy dzień wyższy o EUR/USD odpada, także jako ostatni', async () => {
    expect(await values(pts(100, 116, 101), 1.16)).toEqual([100, 101])
    expect(await values(pts(100, 107, 99), 1.07)).toEqual([100, 99])
    expect(await values(pts(100, 101, 117), 1.16)).toEqual([100, 101])
  })
  it('prawdziwy ruch zostaje: nadwyżka inna niż kurs, nowy poziom, spadek, podział, punkt chroniony, brak kursu', async () => {
    expect(await values(pts(100, 107, 100), 1.16)).toEqual([100, 107, 100])
    expect(await values(pts(100, 116, 115), 1.16)).toEqual([100, 116, 115])
    expect(await values(pts(100, 86, 95), 1.16)).toEqual([100, 86, 95])
    expect(await values(pts(100, 116, 101), 1.16, [{ date: '2026-03-03', ratio: 2 }])).toEqual([100, 116, 101])
    expect(await values(pts(100, 116, 101), 1.16, [], new Set(['2026-03-03']))).toEqual([100, 116, 101])
    expect(await values(pts(100, 116, 101), null)).toEqual([100, 116, 101])
  })
  it('przy luce w historii punkt zostaje – po obu stronach i na końcu; przez weekend i święta nadal odpada', async () => {
    const at = (...d: [string, number][]) => d.map(([date, value]) => ({ date, value }))
    const kept = async (p: { date: string; value: number }[]) => (await values(p, 1.16)).length === p.length
    expect(await kept(at(['2026-01-05', 100], ['2026-03-05', 116]))).toBe(true)
    expect(await kept(at(['2026-01-05', 100], ['2026-03-05', 116], ['2026-05-05', 101], ['2026-05-06', 102]))).toBe(true)
    expect(await kept(at(['2026-03-04', 100], ['2026-03-05', 116], ['2026-05-05', 101]))).toBe(true)
    expect(await kept(at(['2026-01-05', 100], ['2026-03-05', 116], ['2026-03-06', 101]))).toBe(true)
    expect(await values(at(['2026-03-06', 100], ['2026-03-09', 116], ['2026-03-10', 101]), 1.16)).toEqual([100, 101])
    expect(await values(at(['2026-04-02', 100], ['2026-04-07', 116], ['2026-04-08', 101]), 1.16)).toEqual([100, 101])
  })
  it('o kurs pytamy tylko dla podejrzanych dni', async () => {
    const rate = vi.fn(async () => 1.16)
    await dropCurrencyMix(pts(100, 101, 99, 116, 100), rate)
    expect(rate.mock.calls).toEqual([['2026-03-05']])
  })
  it('tabela NBP: ostatnia nie późniejsza niż dzień i EUR/USD z kursów średnich', () => {
    const dir = '\ufeffa044z260305\r\nc045z260306\r\na045z260306\r\na046z260309\r\n'
    expect(nbpTableName(dir, '2026-03-08')).toBe('a045z260306')
    expect(nbpTableName(dir, '2026-03-04')).toBeNull()
    const xml = '<pozycja><kod_waluty>USD</kod_waluty>\r\n <kurs_sredni>4,0000</kurs_sredni></pozycja><pozycja><kod_waluty>EUR</kod_waluty><kurs_sredni>4,4000</kurs_sredni></pozycja>'
    expect(nbpEurUsd(xml)).toBeCloseTo(1.1)
    expect(nbpEurUsd('<x/>')).toBeNull()
  })
})
