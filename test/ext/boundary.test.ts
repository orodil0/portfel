/**
 * Granica między aplikacją a modułem dodatkowym (zamiast reguły lintera – repozytorium nie ma lintera):
 * aplikacja nie importuje kodu modułu, a z warstwy src/ext korzysta tylko przez jej wejście.
 */
// @ts-ignore – moduły Node (repo nie ma @types/node w kontroli typów)
import { readFileSync, readdirSync, statSync } from 'node:fs'
// @ts-ignore – moduły Node (repo nie ma @types/node w kontroli typów)
import { join, relative, resolve, dirname } from 'node:path'
// @ts-ignore – moduły Node (repo nie ma @types/node w kontroli typów)
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT: string = fileURLToPath(new URL('../..', import.meta.url))
const SRC = join(ROOT, 'src'), EXT = join(SRC, 'ext')
const walk = (dir: string): string[] => (readdirSync(dir) as string[]).flatMap(n => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [] })
const rel = (p: string) => relative(ROOT, p).replace(/\\/g, '/')
/** Ścieżki importów statycznych i dynamicznych ze stałym adresem. */
const imports = (file: string) => [...readFileSync(file, 'utf8').matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)].map(m => m[1])
const files = walk(SRC)
const target = (file: string, spec: string) => (spec.startsWith('.') ? resolve(dirname(file), spec) : null)
const inExt = (p: string) => p === EXT || p.startsWith(EXT + '/')

describe('granica aplikacja–moduł', () => {
  it('żaden plik aplikacji nie importuje kodu modułu ani atrapy z testów', () => {
    const bad: string[] = []
    for (const f of files) for (const spec of imports(f)) {
      const t = target(f, spec)
      if (/premium|stub-module/i.test(spec) || (t && !t.startsWith(SRC + '/') && t !== SRC)) bad.push(`${rel(f)} → ${spec}`)
    }
    expect(bad).toEqual([])
  })
  it('aplikacja korzysta z src/ext tylko przez wejście src/ext/index.ts', () => {
    const bad: string[] = []
    for (const f of files.filter(f => !inExt(f))) for (const spec of imports(f)) {
      const t = target(f, spec)
      // wyjątek: baza aplikacji sięga po sam magazyn danych modułu (kopia zapasowa, usuwanie danych) – plik bez zależności od aplikacji
      const backup = rel(f) === 'src/db.ts' && t === join(EXT, 'storage')
      if (t && inExt(t) && t !== EXT && t !== join(EXT, 'index') && !backup) bad.push(`${rel(f)} → ${spec}`)
    }
    expect(bad).toEqual([])
    // miejsca styku: App (przeliczenia), pulpit (kafelek), „Więcej” (widok) i baza (dane modułu w kopii zapasowej)
    const users = files.filter(f => !inExt(f) && imports(f).some(s => { const t = target(f, s); return !!t && inExt(t) })).map(rel).sort()
    expect(users).toEqual(['src/App.tsx', 'src/db.ts', 'src/views/More.tsx', 'src/views/Portfolio.tsx'])
    expect(imports(join(EXT, 'storage.ts')).filter(s => s.startsWith('.'))).toEqual(['./api-v1'])
  })
  it('do obliczeń aplikacji sięga tylko cienka warstwa host.ts; ładowanie modułu jest w jednym miejscu', () => {
    const core = files.filter(inExt).filter(f => imports(f).some(s => { const t = target(f, s); return !!t && t.startsWith(join(SRC, 'core') + '/') })).map(rel)
    expect(core).toEqual(['src/ext/host.ts'])
    const dynamic = files.filter(f => /\bimport\(\s*(?:\/\*[^*]*\*\/\s*)?[A-Za-z_$]/.test(readFileSync(f, 'utf8'))).map(rel)
    expect(dynamic).toEqual(['src/ext/react.tsx'])
  })
})
