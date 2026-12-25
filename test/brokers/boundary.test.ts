/** Granica modułów domów maklerskich: folder src/brokers/<dom>/ importuje tylko siebie, wspólne pliki src/brokers/ i rdzeń. */
// @ts-ignore – moduły Node (repo nie ma @types/node w kontroli typów)
import { readFileSync, readdirSync, statSync } from 'node:fs'
// @ts-ignore – moduły Node (repo nie ma @types/node w kontroli typów)
import { join, relative, resolve, dirname } from 'node:path'
// @ts-ignore – moduły Node (repo nie ma @types/node w kontroli typów)
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT: string = fileURLToPath(new URL('../..', import.meta.url))
const BROKERS = join(ROOT, 'src/brokers')
/** Lista i opisy zbierają wszystkie domy, więc moduł nie może z nich korzystać. */
const AGGREGATES = ['index', 'info']
const walk = (dir: string): string[] => (readdirSync(dir) as string[]).flatMap(n => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : [] })
const imports = (file: string) => [...readFileSync(file, 'utf8').matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)].map(m => m[1])
const houses = (readdirSync(BROKERS) as string[]).filter(n => statSync(join(BROKERS, n)).isDirectory())

describe('granica modułów domów maklerskich', () => {
  it('są foldery domów', () => expect(houses.length).toBeGreaterThan(0))
  it('moduł nie importuje innego domu ani listy domów', () => {
    const bad: string[] = []
    for (const house of houses) for (const file of walk(join(BROKERS, house))) for (const spec of imports(file)) {
      if (!spec.startsWith('.')) continue
      const to: string = relative(BROKERS, resolve(dirname(file), spec))
      if (to === '' || (houses.some(h => h !== house && (to === h || to.startsWith(h + '/'))) || AGGREGATES.includes(to))) bad.push(`${relative(ROOT, file)} → ${spec}`)
    }
    expect(bad).toEqual([])
  })
  it('moduł tylko czyta plik: nie importuje bazy, zapisu ani wspólnej drogi zapisu', () => {
    // pliki wspólne, które sięgają do bazy – dostępne tylko dla wspólnego zapisu
    const STORAGE = ['store', 'commit', 'route']
    const bad: string[] = []
    for (const house of houses) for (const file of walk(join(BROKERS, house))) for (const spec of imports(file)) {
      if (!spec.startsWith('.')) { if (spec === 'dexie') bad.push(`${relative(ROOT, file)} → ${spec}`); continue }
      const abs: string = resolve(dirname(file), spec)
      if (relative(join(ROOT, 'src'), abs) === 'db' || STORAGE.includes(relative(BROKERS, abs))) bad.push(`${relative(ROOT, file)} → ${spec}`)
    }
    expect(bad).toEqual([])
  })
  it('wspólny zapis nie zna domów po nazwie: nie importuje żadnego modułu domu', () => {
    const bad: string[] = []
    for (const name of ['commit', 'route', 'store', 'match', 'account']) for (const spec of imports(join(BROKERS, `${name}.ts`))) {
      const to: string = relative(BROKERS, resolve(BROKERS, spec))
      if (spec.startsWith('.') && houses.some(h => to === h || to.startsWith(h + '/'))) bad.push(`${name}.ts → ${spec}`)
    }
    expect(bad).toEqual([])
    const code: string = ['commit', 'route'].map(n => readFileSync(join(BROKERS, `${n}.ts`), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')).join('\n')
    expect(code.match(/['"`](XTB|mBank|PKO|CSV)\b/g) ?? []).toEqual([])
  })
})
