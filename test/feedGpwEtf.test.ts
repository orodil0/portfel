// @ts-nocheck
// Kursy ETF i ETC z archiwum GPW: pierwszeństwo przed Yahoo, dociąganie wstecz, podziały i awaria archiwum. Dane zmyślone.
import { describe, expect, it } from 'vitest'
import { gpwUsable, dropSpikes } from '../feed/parse.mjs'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve('.')
const cfg = { extra: [{ id: 'ETFAAA.WA', label: 'ETF testowy', currency: 'PLN', sources: [{ yahoo: 'ETFAAA.WA' }] }], lists: [], gpwTickers: {} }
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'feed-etf-')), out = join(dir, 'q'), conf = join(dir, 'symbols.json')
  mkdirSync(out)
  writeFileSync(conf, JSON.stringify(cfg))
  // zapisana seria z Yahoo: dobry stary kurs, potem dni z kursem w obcej walucie
  writeFileSync(join(out, 'ETFAAA.WA.json'), JSON.stringify({ id: 'ETFAAA.WA', label: 'ETF testowy', kind: 'inne', currency: 'PLN', source: 'Yahoo', updated: '2026-12-16', method: 2,
    p: [['2019-01-02', 100], ['2026-12-14', 70], ['2026-12-15', 70], ['2026-12-16', 70]] }))
  const run = mock => {
    const r = spawnSync(process.execPath, ['--import', join(root, 'test/fixtures/feedMock.mjs'), join(root, 'feed/build.mjs'), '--out', out, '--config', conf, '--back-chunk', '30'],
      { env: { ...process.env, FEED_FAST: '1', FEED_MOCK: JSON.stringify(mock) }, encoding: 'utf8' })
    return { log: r.stdout + r.stderr, doc: JSON.parse(readFileSync(join(out, 'ETFAAA.WA.json'), 'utf8')) }
  }
  return { run }
}
const today = new Date().toISOString().slice(0, 10)
const recent = (() => { const d = new Date(); do d.setUTCDate(d.getUTCDate() - 1); while (!(d.getUTCDay() % 6)); return d.toISOString().slice(0, 10) })()
// '*' – wiersze w każdym innym dniu: archiwum zawsze ma jakieś ETF-y
const rows = { 241: { [recent]: [['ETFAAA', 312.5], ['INNY', 5]], '*': [['INNY', 5]] }, 560: {} }
const at = (doc, date) => doc.p.find(([d]) => d === date)?.[1]

describe('kursy ETF i ETC z archiwum GPW', () => {
  it('kurs GPW nadpisuje zapisany i nie jest odrzucany jako wyskok, także przy następnym przebiegu', () => {
    const { run } = setup()
    const a = run({ gpwEtf: rows })
    expect(at(a.doc, recent)).toBe(312.5)
    expect(a.doc.gpw).toEqual([recent])
    expect(a.doc.source).toMatch(/^GPW/)
    expect(a.doc.gpwSince < recent).toBe(true)
    // następny przebieg: archiwum niedostępne – zapisany kurs GPW zostaje, a dzień, od którego sprawdzono historię, się nie przesuwa
    const b = run({})
    expect(at(b.doc, recent)).toBe(312.5)
    expect(b.doc.gpwSince).toBe(a.doc.gpwSince)
  })
  it('kolejny udany przebieg dociąga następną porcję wstecz', () => {
    const { run } = setup()
    const first = run({ gpwEtf: rows }).doc.gpwSince
    const second = run({ gpwEtf: rows })
    expect(second.doc.gpwSince < first).toBe(true)
  })
  it('archiwum niedostępne: seria zostaje przy Yahoo, bez kasowania i bez znacznika', () => {
    const r = setup().run({})
    expect(at(r.doc, '2026-12-16')).toBe(70)
    expect(at(r.doc, '2019-01-02')).toBe(100)
    expect(r.doc.gpwSince).toBeUndefined()
    expect(r.doc.source).toBe('Yahoo')
  })
  it('dni sprzed podziału (zgłoszonego albo widocznego w kursach) nie są brane z GPW', () => {
    const days = Array.from({ length: 10 }, (_, i) => `2026-01-${String(i + 10)}`)
    const raw = days.map((date, i) => ({ date, value: i < 6 ? 1000 + i * 10 : 100 + i }))
    const adjusted = days.map((date, i) => ({ date, value: i < 6 ? 100 + i : 100 + i }))
    expect(gpwUsable(raw, adjusted).map(p => p.date)).toEqual(days.slice(6))
    expect(gpwUsable(raw, [], [{ date: days[6], ratio: 10 }]).map(p => p.date)).toEqual(days.slice(6))
    // kurs w obcej walucie (krotność zmienna) i pojedynczy wyskok nie wycinają historii GPW
    const fx = raw.map((p, i) => ({ date: p.date, value: p.value / (4 + (i % 2 ? 0.03 : -0.03)) }))
    expect(gpwUsable(raw, fx)).toHaveLength(10)
    expect(gpwUsable(raw, raw.map((p, i) => ({ date: p.date, value: i === 3 ? p.value / 2 : p.value })))).toHaveLength(10)
  })
  it('wyskoki nie dotyczą punktów wskazanych jako pewne', () => {
    const pts = [{ date: '2026-01-01', value: 70 }, { date: '2026-01-02', value: 310 }, { date: '2026-01-03', value: 70 }]
    expect(dropSpikes(pts).map(p => p.value)).toEqual([70, 70])
    expect(dropSpikes(pts, [], new Set(['2026-01-02'])).map(p => p.value)).toContain(310)
  })
})

describe('archiwum odpowiada bez wierszy', () => {
  it('pusta odpowiedź nie oznacza okresu jako sprawdzonego, a następny udany przebieg pobiera go jeszcze raz', () => {
    const { run } = setup()
    const empty = run({ gpwEmpty: true })
    expect(empty.doc.gpwSince).toBeUndefined()
    const ok = run({ gpwEtf: rows })
    expect(at(ok.doc, recent)).toBe(312.5)
    expect(ok.doc.gpwSince).toBeDefined()
    // kolejna porcja z pustą odpowiedzią też nie przesuwa znacznika
    expect(run({ gpwEmpty: true }).doc.gpwSince).toBe(ok.doc.gpwSince)
  })
})
