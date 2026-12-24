// @ts-nocheck – test uruchamiany ręcznie, korzysta z API Node bez typów w tsconfig
/**
 * Porównywarka na prawdziwych plikach: IMPORT_REAL_DIR=katalog z plikami, IMPORT_OUT=plik na wynik, IMPORT_BASE=wynik wzorcowy.
 * Bez IMPORT_REAL_DIR test się pomija. Plików ani wyników nie dodajemy do repozytorium.
 */
import 'fake-indexeddb/auto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { diffPaths, runImports } from './compare/harness'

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
})
