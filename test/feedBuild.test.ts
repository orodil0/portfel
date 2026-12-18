// Generator notowań przy awariach źródeł: co trafia do zestawu i czy zestaw wolno zapisać (ready). Dane zmyślone, sieć podstawiona.
import { describe, expect, it } from 'vitest'
// @ts-ignore – moduł JS uruchamiany w GitHub Actions
import { seriesProblem, validPoint } from '../feed/parse.mjs'
// @ts-ignore – moduły Node (repo nie ma @types/node)
import { spawnSync } from 'node:child_process'
// @ts-ignore
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
// @ts-ignore
import { tmpdir } from 'node:os'
// @ts-ignore
import { join, resolve } from 'node:path'

const proc = (globalThis as any).process
const root = resolve('.')
const cfg = { extra: [
  { id: 'SP500', label: 'S&P 500', currency: 'USD', sources: [{ fred: 'SP500' }] },
  { id: 'MSFT', label: 'Microsoft', kind: 'akcja', currency: 'USD', sources: [{ yahoo: 'MSFT' }] }],
  lists: [], gpwTickers: {}, gpwAliases: { '11B': '11BIT' } }
const series = (id: string, label: string, source: string, kind = 'akcja', currency = 'PLN') =>
  ({ id, label, kind, currency, source, updated: '2026-12-16', method: 2, p: [['2019-01-02', 100], ['2026-12-16', 150]] })

function rerun(out: string, mock: object) {
  const dir = resolve(out, '..'), ghOut = join(dir, 'gh.txt'), conf = join(dir, 'symbols.json')
  writeFileSync(ghOut, '')
  const r = spawnSync(proc.execPath, ['--import', join(root, 'test/fixtures/feedMock.mjs'), join(root, 'feed/build.mjs'), '--out', out, '--config', conf],
    { env: { ...proc.env, FEED_FAST: '1', FEED_MOCK: JSON.stringify(mock), GITHUB_OUTPUT: ghOut }, encoding: 'utf8' })
  const read = (f: string) => JSON.parse(readFileSync(join(out, f), 'utf8'))
  return { code: r.status as number, log: r.stdout + r.stderr, gh: readFileSync(ghOut, 'utf8') as string, read, out }
}
function run(mock: object, prepare?: (out: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'feed-')), out = join(dir, 'q'), ghOut = join(dir, 'gh.txt'), conf = join(dir, 'symbols.json')
  mkdirSync(out)
  writeFileSync(conf, JSON.stringify(cfg)); writeFileSync(ghOut, '')
  writeFileSync(join(out, '11BIT.WA.json'), JSON.stringify(series('11BIT.WA', '11BIT', 'GPW')))
  writeFileSync(join(out, 'SP500.json'), JSON.stringify(series('SP500', 'S&P 500', 'FRED', 'inne', 'USD')))
  writeFileSync(join(out, 'MSFT.json'), JSON.stringify(series('MSFT', 'Microsoft', 'Yahoo', 'akcja', 'USD')))
  prepare?.(out)
  return rerun(out, mock)
}

describe('generator notowań: archiwum GPW niedostępne', () => {
  it('działające źródło daje zestaw częściowy: gotowy do zapisu, kod 0, alias tickera i dane nieodświeżonej serii zachowane', () => {
    const r = run({ yahooDown: ['MSFT'] })
    expect(r.code).toBe(0)
    expect(r.gh).toContain('ready=true'); expect(r.gh).toContain('quality=częściowe')
    expect(r.log).toContain('::warning title=Notowania częściowe')
    const idx = r.read('index.json')
    expect(idx.quality).toMatchObject({ gpw: 'niedostępne', gpwLast: null, extraFresh: 1, extraTotal: 2, extraLast: '2026-12-17', extraFailed: 1 })
    const item = (id: string) => idx.items.find((i: any) => i.id === id)
    // świeże źródło
    expect(item('SP500').last).toEqual({ date: '2026-12-17', value: 6060 })
    expect(r.read('SP500.json')).toMatchObject({ source: 'FRED', method: 2 })
    // GPW z kopii: kurs zachowany, alias brokera odtworzony z konfiguracji
    expect(item('11BIT.WA')).toMatchObject({ ticker: '11B', last: { date: '2026-12-16', value: 150 } })
    // źródło zagraniczne bez odpowiedzi: plik nietknięty – własne źródło i data ostatniej udanej aktualizacji
    expect(item('MSFT').last).toEqual({ date: '2026-12-16', value: 150 })
    expect(r.read('MSFT.json')).toMatchObject({ source: 'Yahoo', updated: '2026-12-16' })
  })
  it('żadne źródło nie odpowiada: zestaw nie jest gotowy, kod 1', () => {
    const r = run({ fredDown: true, yahooDown: true })
    expect(r.code).toBe(1)
    expect(r.gh).toContain('ready=false')
  })
  it('odpowiedź HTTP 200 bez poprawnych punktów to nie świeże dane: zestaw w całości z kopii nie jest gotowy', () => {
    const r = run({ fredEmpty: true, yahooDown: true })
    expect(r.code).toBe(1)
    expect(r.gh).toContain('ready=false')
    const idx = r.read('index.json')
    expect(idx.quality).toMatchObject({ extraFresh: 0, extraLast: null })
    expect(r.read('SP500.json')).toMatchObject({ source: 'FRED', updated: '2026-12-16' }) // plik z kopii nietknięty
  })
  it('archiwum GPW odpowiada pustą stroną (HTTP 200, zero rekordów): status „brak danych”, nie „ok”', () => {
    const r = run({ gpwEmpty: true, yahooDown: true })
    expect(r.code).toBe(0) // FRED dał świeży punkt – powodzenie częściowe
    expect(r.gh).toContain('ready=true'); expect(r.gh).toContain('quality=częściowe')
    expect(r.read('index.json').quality).toMatchObject({ gpw: 'brak danych', gpwErrors: 0, gpwLast: null, extraFresh: 1, extraTotal: 2 })
  })
  it('wartość nieliczbowa: sama błędna odpowiedź nie daje gotowości i nie trafia do zestawu', () => {
    const r = run({ fredBody: 'observation_date,SP500\n2026-12-17,N/A\n', yahooDown: true })
    expect(r.code).toBe(1)
    expect(r.gh).toContain('ready=false')
    expect(r.read('index.json').items.find((i: any) => i.id === 'SP500').last).toEqual({ date: '2026-12-16', value: 150 })
    expect(JSON.stringify(r.read('SP500.json'))).not.toContain('null')
  })
  it('puste pole złożone ze spacji to brak danych, nie zero: dobra cena z kopii zostaje', () => {
    const r = run({ fredBody: 'observation_date,SP500\n2026-12-16,  \n2026-12-17,6060\n', yahooDown: true })
    expect(r.code).toBe(0)
    expect(r.read('SP500.json').p.slice(-2)).toEqual([['2026-12-16', 150], ['2026-12-17', 6060]])
  })
  it('poprawny punkt i błędny wiersz: błędny nie wypiera dobrej ceny tego samego dnia z kopii', () => {
    const r = run({ fredBody: 'observation_date,SP500\n2026-12-16,N/A\n2026-12-17,6060\n', yahooDown: true })
    expect(r.code).toBe(0)
    expect(r.read('SP500.json').p.slice(-2)).toEqual([['2026-12-16', 150], ['2026-12-17', 6060]])
  })
  it('stara seria z null na końcu: punkt odpada, plik jest zapisany oczyszczony, a kontrola nie przepuszcza null', () => {
    const before = { ...series('MSFT', 'Microsoft', 'Yahoo', 'akcja', 'USD'), splits: [['2026-01-03', 2]], p: [['2026-01-02', 200], ['2026-01-03', 100], ['2026-01-04', null]] }
    const r = run({ yahooDown: true }, out => writeFileSync(join(out, 'MSFT.json'), JSON.stringify(before)))
    expect(r.code).toBe(0)
    // po naprawie: te same metadane i podział akcji, tylko bez niepoprawnego punktu
    expect(r.read('MSFT.json')).toEqual({ ...before, p: [['2026-01-02', 200], ['2026-01-03', 100]] })
    expect(r.read('index.json').items.find((i: any) => i.id === 'MSFT').last).toEqual({ date: '2026-01-03', value: 100 })
    // ponowny odczyt przez generator (drugi przebieg na tym samym katalogu) niczego już nie zmienia
    const again = rerun(r.out, { yahooDown: true })
    expect(again.code).toBe(0)
    expect(again.read('MSFT.json')).toEqual({ ...before, p: [['2026-01-02', 200], ['2026-01-03', 100]] })
    // sama kontrola gotowości: null zgodny z null w indeksie to nadal błąd
    expect(seriesProblem({ p: [['2019-01-02', 100], ['2026-12-16', null]] }, { last: { date: '2026-12-16', value: null } })).toBeTruthy()
    expect(seriesProblem({ p: [['2019-01-02', 100], ['2026-13-40', 5]] }, { last: { date: '2026-13-40', value: 5 } })).toBeTruthy()
    expect(seriesProblem({ p: [['2019-01-02', 100]] }, { last: { date: '2019-01-02', value: 100 } })).toBeNull()
    expect([Infinity, NaN, null, '5'].map(value => validPoint({ date: '2026-12-17', value }))).toEqual([false, false, false, false])
  })
  it('zapis przerwany przed indeksem: brak sygnału gotowości, więc mieszany zestaw nie zostanie zapisany', () => {
    // indeks jako katalog – serie zapisują się, zapis index.json kończy się wyjątkiem
    const r = run({}, out => mkdirSync(join(out, 'index.json')))
    expect(r.code).not.toBe(0)
    expect(r.gh).not.toContain('ready=true')
    expect(existsSync(join(r.out, 'SP500.json'))).toBe(true)
  })
})
