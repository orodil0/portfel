// @ts-nocheck – test uruchamiany ręcznie, korzysta z API Node bez typów w tsconfig
/**
 * Porównywarka na prawdziwych plikach: IMPORT_REAL_DIR=katalog z plikami, IMPORT_OUT=plik na wynik, IMPORT_BASE=wynik wzorcowy.
 * Bez IMPORT_REAL_DIR test się pomija. Plików ani wyników nie dodajemy do repozytorium.
 */
import 'fake-indexeddb/auto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { diffPaths, runImports, runOrder, runUndo } from './compare/harness'

process.env.TZ = 'Europe/Warsaw'
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', async () => ({ default: new URL('../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).href }))

const dir = process.env.IMPORT_REAL_DIR
describe.skipIf(!dir)('porównywarka importu (prawdziwe pliki)', () => {
  it('dwa przebiegi są identyczne i zgodne z wzorcem', async () => {
    const files = () => readdirSync(dir!).sort().map(n => new File([readFileSync(join(dir!, n))], n, { lastModified: 0 }))
    const a = await runImports(files()), b = await runImports(files())
    expect(diffPaths(a, b)).toEqual([])
    if (process.env.IMPORT_OUT) writeFileSync(process.env.IMPORT_OUT, JSON.stringify(a))
    if (process.env.IMPORT_BASE) expect(diffPaths(JSON.parse(readFileSync(process.env.IMPORT_BASE, 'utf8')), JSON.parse(JSON.stringify(a)))).toEqual([])
    const e = a.ekran as any
    console.log(`operacje ${e.tx.length}, rachunki ${e.accounts.length}, ceny ${e.prices.length}, wyceny dzienne ${e.valuations.length}, raporty ${e.snapshots.length}, rejestr ${e.issues.length}`)
  }, 600_000)

  it('losowa kolejność wyboru plików daje te same dane', async () => {
    const names = readdirSync(dir!).sort()
    const load = (order: string[]) => order.map(n => new File([readFileSync(join(dir!, n))], n, { lastModified: 0 }))
    const data = ({ log: _log, ...r }: any) => r
    const base = await runOrder(load(names))
    let seed = 20261225
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const lines: string[] = [], sums: string[] = []
    for (let i = 0; i < 5; i++) {
      const order = [...names]
      for (let j = order.length - 1; j > 0; j--) { const k = Math.floor(rnd() * (j + 1)); [order[j], order[k]] = [order[k], order[j]] }
      const r: any = await runOrder(load(order))
      const withIsin = (acc: string) => r.snapshots.filter((s: any) => s.broker === acc).flatMap((s: any) => s.positions)
      const d = diffPaths(data(base), data(r))
      lines.push(`kolejność ${i + 1}: operacje ${r.tx.length}, rachunki ${r.accounts.length}, otwarte różnice ${r.issues.filter((x: any) => x.level === 'mismatch' && x.status === 'open').map((x: any) => x.broker).join(',') || 'brak'}, ISIN PKO ${withIsin('PKO').filter((p: any) => p.isin).length}/${withIsin('PKO').length}; inne miejsca niż w kolejności z ekranu: ${[...new Set(d.map(x => x.split('.').filter(k => !/^\d+$/.test(k) && !/\|/.test(k)).join('.')))].join(' ') || 'brak'}`)
      sums.push(`${r.tx.length}/${r.accounts.length}/${r.issues.filter((x: any) => x.level === 'mismatch' && x.status === 'open').length}/${withIsin('PKO').filter((p: any) => p.isin).length}`)
    }
    console.log(lines.join('\n'))
    if (process.env.IMPORT_OUT) writeFileSync(process.env.IMPORT_OUT + '.kolejnosc.txt', lines.join('\n') + '\n')
    const b0: any = base
    expect(new Set(sums)).toEqual(new Set([`${b0.tx.length}/${b0.accounts.length}/${b0.issues.filter((x: any) => x.level === 'mismatch' && x.status === 'open').length}/${b0.snapshots.filter((s: any) => s.broker === 'PKO').flatMap((s: any) => s.positions).filter((p: any) => p.isin).length}`]))
  }, 600_000)

  it('etap 4: import i cofnięcie zostawiają stan sprzed importu (każdy plik po pozostałych i cała paczka w trzech kolejnościach)', async () => {
    const files = readdirSync(dir!).sort().map(n => new File([readFileSync(join(dir!, n))], n, { lastModified: 0 }))
    const r = await runUndo(files, { each: process.env.IMPORT_UNDO_EACH !== '0' })
    // nazwy plików mogą zawierać numery rachunków – szczegóły tylko do pliku lokalnego
    if (process.env.IMPORT_OUT) writeFileSync(process.env.IMPORT_OUT + '.cofanie.txt', [...r.różnice, '--', ...r.uwagi].join('\n') + '\n')
    expect(r.różnice.length).toBe(0)
  }, 1_800_000)
})
