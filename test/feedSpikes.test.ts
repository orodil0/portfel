import { describe, expect, it } from 'vitest'
// @ts-ignore – moduł JS uruchamiany w GitHub Actions
import { dropSpikes, flatRun, keepStored } from '../feed/parse.mjs'

const pts = (...v: number[]) => v.map((value, i) => ({ date: `2026-03-${String(i + 1).padStart(2, '0')}`, value }))
const vals = (x: any[]) => x.map(p => p.value)

describe('wyskoki w serii notowań', () => {
  it('kurs kilkukrotnie niższy od obu sąsiadów odpada', () => {
    expect(vals(dropSpikes(pts(309.9, 70.4, 311)))).toEqual([309.9, 311])
    expect(vals(dropSpikes(pts(148.9, 35.6, 159.18)))).toEqual([148.9, 159.18])
  })
  it('gwałtowny, ale możliwy ruch zostaje', () => expect(vals(dropSpikes(pts(46.8, 70.39, 50.97)))).toEqual([46.8, 70.39, 50.97]))
  it('trwała zmiana poziomu (np. podział) zostaje, gdy potwierdzi ją następny kurs', () => {
    expect(vals(dropSpikes(pts(400, 101)))).toEqual([400])
    expect(vals(dropSpikes(pts(400, 101, 102)))).toEqual([400, 101, 102])
  })
  it('zgłoszony podział: ostatni punkt nie czeka', () => expect(vals(dropSpikes(pts(400, 101), [{ date: '2026-03-02', ratio: 4 }]))).toEqual([400, 101]))
})

describe('kurs stojący w miejscu', () => {
  const stored = pts(311, 311, 311, 311, 311, 309.9, 312.5)
  it('powtarzana stała nie nadpisuje zapisanego kursu', () => expect(vals(keepStored(pts(311, 311, 311, 311, 311, 311, 311), stored))).toEqual(vals(stored)))
  it('zwykła korekta źródła przechodzi', () => expect(keepStored([{ date: '2026-03-07', value: 312.6 }], stored)[0]!.value).toBe(312.6))
  it('nowy dzień przyjmuje to, co podało źródło', () => expect(keepStored([{ date: '2026-03-09', value: 311 }], stored)[0].value).toBe(311))
  it('licznik sesji bez zmian', () => expect(flatRun(pts(1, 2, 2, 2))).toBe(3))
})
