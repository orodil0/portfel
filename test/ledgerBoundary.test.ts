/**
 * #68 B: decyzja o rozdziale walorów jest nakładana w JEDNYM miejscu odczytu (src/core/ledger.ts). Kod, który sam złoży historię
 * (korekty, księgowanie dnia) albo sam policzy bilans otwarcia z raportu, ominąłby decyzję – ten test na to nie pozwala.
 */
import { expect, it } from 'vitest'
// @ts-ignore – test czyta pliki źródłowe
import { readdirSync, readFileSync, statSync } from 'node:fs'
const files = (dir: string): string[] => readdirSync(dir).flatMap((f: string) => { const p = `${dir}/${f}`; return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [] })
/** Wywołania dozwolone tylko w podanych plikach. */
const ONLY: Record<string, string[]> = {
  'bookTx(': ['src/core/ledger.ts', 'src/core/bookDay.ts', 'src/core/instruments.ts'], // spis walorów: dzień pojedynczej operacji, bez partii
  'openingChanges(': ['src/core/ledger.ts', 'src/core/opening.ts'],
  'applyTxEdits(': ['src/core/ledger.ts'],
  'paperTx(': ['src/core/ledger.ts', 'src/core/symbolSplit.ts'],
  'paperSnapshots(': ['src/core/ledger.ts', 'src/core/symbolSplit.ts'],
  'paperPrices(': ['src/model.ts', 'src/core/symbolSplit.ts'],
}
it('historia i bilans otwarcia są składane tylko przez core/ledger.ts', () => {
  const bad: string[] = []
  for (const f of files('src')) {
    const code = readFileSync(f, 'utf8').split('\n').filter((l: string) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    for (const [call, allowed] of Object.entries(ONLY)) if (code.includes(call) && !allowed.includes(f)) bad.push(`${f}: ${call}`)
  }
  expect(bad).toEqual([])
})
