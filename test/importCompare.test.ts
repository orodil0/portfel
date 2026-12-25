import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { diffPaths, runImports, runUndo } from './compare/harness'
import { importSet } from './fixtures/importSet'

// @ts-ignore – zmienna środowiskowa Node
process.env.TZ = 'Europe/Warsaw'
// Odczyt xlsx i pdf.js zastępujemy tekstem z zestawu; prawdziwe biblioteki sprawdza importCompareReal.test.ts.
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: any) => f.sheets }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {}, getDocument: ({ data }: { data: Uint8Array }) => ({ promise: Promise.resolve({ numPages: 1,
  getPage: async () => ({ getTextContent: async () => ({ items: new TextDecoder().decode(data).split('\n').map((str, i) => ({ str, transform: [1, 0, 0, 1, 0, 10_000 - 10 * i] })) }) }) }) }) }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

describe('porównywarka importu (zestaw sztuczny)', () => {
  it('dwa przebiegi są identyczne, a wynik zgodny z zapisanym wzorcem', async () => {
    const a = await runImports(importSet()), b = await runImports(importSet())
    expect(diffPaths(a, b)).toEqual([])
    // świadomą zmianę zachowania importu zatwierdza się nowym wzorcem: npx vitest run test/importCompare -u
    await expect(JSON.stringify(a, null, 1) + '\n').toMatchFileSnapshot('./fixtures/import-wynik.json')
  }, 60_000)

  it('etap 4: import i cofnięcie zostawiają stan sprzed importu – każdy plik osobno i cała paczka w dowolnej kolejności', async () => {
    const r = await runUndo(importSet())
    console.log(r.uwagi.join('\n'))
    expect(r.różnice).toEqual([])
  }, 240_000)
})
