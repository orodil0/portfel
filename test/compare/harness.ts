/**
 * Porównywarka importu: importuje zestaw plików i zwraca ujednolicony wynik (baza i liczby z niej wyliczone).
 * Przebudowa importu ma dawać ten sam wynik – różnica oznacza zmianę zachowania.
 */
import { vi } from 'vitest'

export const NOW = '2027-01-15T12:00:00.000Z'
const TABLES = ['tx', 'accounts', 'raw', 'snapshots', 'prices', 'issues', 'valuations', 'meta'] as const
/** Pamięć odtwarzalna – nie jest wynikiem importu. */
const CACHE = ['fx', 'feedIndex', 'hicp:', 'feed:']
/** Dziennik importów i pochodzenie operacji opisują przebieg importu (kolejność, chwile), nie jego wynik – sprawdza je test cofania. */
const JOURNAL = 'importJournal'

/** Stałe kursy NBP: wynik nie zależy od sieci ani od dnia uruchomienia. */
const RATES: Record<string, number> = { EUR: 4.3, USD: 4, GBP: 5, CHF: 4.6 }
function stubNbp() {
  vi.stubGlobal('fetch', async (url: string) => {
    const m = /rates\/a\/(\w+)\/([\d-]+)\/([\d-]+)/.exec(url)
    if (!m) throw new Error('sieć wyłączona: ' + url)
    const rates: { effectiveDate: string; mid: number }[] = []
    for (let t = Date.parse(m[2]!); t <= Date.parse(m[3]!); t += 864e5) rates.push({ effectiveDate: new Date(t).toISOString().slice(0, 10), mid: RATES[m[1]!.toUpperCase()] ?? 1 })
    return { ok: true, status: 200, json: async () => ({ rates }) }
  })
}

/** Liczby bez szumu sumowania, klucze w stałej kolejności. */
const norm = (v: unknown): unknown => typeof v === 'number' ? (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : String(v))
  : Array.isArray(v) ? v.map(norm)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, norm(x)]))
  : v
const sorted = (rows: unknown[]) => rows.map(r => JSON.stringify(norm(r))).sort().map(s => JSON.parse(s))

/** Kolejność jak na ekranie: najpierw raporty PDF, potem historie. */
export const screenOrder = <T extends { name: string }>(files: T[]) => [...files.filter(f => /\.pdf$/i.test(f.name)), ...files.filter(f => !/\.pdf$/i.test(f.name))]

async function importOne(file: File, log: string[], batch: any) {
  const imp = await import('../../src/importer')
  const { db } = await import('../../src/db')
  let opt: Parameters<typeof imp.importFile>[1] = { batch }
  for (let attempt = 0; attempt < 4; attempt++) {
    try { log.push(`${file.name}: ${await imp.importFile(file, opt)}`); return }
    catch (e: any) {
      if (e instanceof imp.ImportNeedsAccount) {
        // stała odpowiedź: plik z numerem – własny rachunek; bez numeru – pierwszy rachunek PKO, a gdy żadnego nie ma, nowy rachunek
        const pko = (await db.accounts.toArray()).map(a => a.key).filter(k => k.startsWith('PKO|')).sort()[0]
        log.push(`${file.name}: pytanie o rachunek (${e.unknown.length})`)
        opt = { ...opt, accounts: Object.fromEntries(e.unknown.map(u => [u.key, u.noNumber ? pko ?? u.key : u.key])), seen: e.seen, existed: e.existed }
      } else if (e instanceof imp.ImportNeedsOverlap) {
        // stała odpowiedź: zbieżne z operacjami z pliku CSV pomijamy (wybór domyślny na karcie)
        log.push(`${file.name}: pytanie o zbieżne operacje (${e.rows.length})`)
        opt = { ...opt, overlap: { print: e.print, distinct: [] } }
      } else if (e instanceof imp.ImportNeedsDecision) { log.push(`${file.name}: pytanie o zastąpienie`); opt = { ...opt, force: e.consent, layout: e.layout, remember: e.remember } }
      else {
        log.push(`${file.name}: błąd: ${String(e?.message ?? e)}`)
        if (!(e instanceof imp.ImportNeedsMapping)) await imp.recordFileFailure(file, String(e?.message ?? e))
        return
      }
    }
  }
  log.push(`${file.name}: nie udało się po czterech próbach`)
}

async function result(log: string[]) {
  const { db } = await import('../../src/db')
  const { buildModel } = await import('../../src/model')
  const { accountState } = await import('../../src/core/accountState')
  const dump: Record<string, unknown> = {}
  for (const t of TABLES) {
    let rows = (await (db as any)[t].toArray()) as any[]
    if (t === 'meta') rows = rows.filter(r => r.key !== JOURNAL && !CACHE.some(c => (c.endsWith(':') ? r.key.startsWith(c) : r.key === c)))
    dump[t] = sorted(rows.map(({ id, imports: _imports, ...r }) => (t === 'tx' || t === 'issues' ? r : { ...r, ...(id !== undefined ? { id } : {}) })))
  }
  const m = await buildModel(db)
  const accounts = [...m.accounts.keys()].sort()
  return {
    log, ...dump,
    konta: Object.fromEntries(accounts.map(a => { const s = accountState(m, a); return [a, norm({ positions: sorted(s.positions), cash: sorted(s.cash), cashUnknown: s.cashUnknown })] })),
    wartość: sorted(m.holdings.map(h => ({ account: h.account, symbol: h.symbol, quantity: h.quantity, cost: h.cost, value: h.value }))),
    podatek: sorted(m.engine.taxYears(+NOW.slice(0, 4)).map(y => { const p = m.engine.pit38(y); return { year: y, revenue: p.revenue, cost: p.cost, income: p.income, base: p.base, taxSales: p.taxSales, taxDividends: p.taxDividends } })),
  }
}

async function clear() {
  const { db } = await import('../../src/db')
  await Promise.all(TABLES.map(t => (db as any)[t].clear()))
}

/** Trzy warianty: kolejność z ekranu, odwrotna i ten sam zestaw wczytany drugi raz. */
export async function runImports(files: File[]) {
  stubNbp()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  try {
    const run = async (order: File[], times = 1) => {
      await clear()
      const log: string[] = []
      const { ImportBatch, importOrder } = await import('../../src/importer')
      for (let i = 0; i < times; i++) {
        const batch = new ImportBatch() // jak na ekranie przy kilku plikach
        for (const f of await importOrder(order)) await importOne(f, log, batch) // plik bez numeru rachunku po pozostałych, jak na ekranie
        log.push(...(await batch.finish()))
      }
      return result(log)
    }
    const screen = screenOrder(files)
    return { ekran: await run(screen), odwrotnie: await run([...screen].reverse()), powtórnie: await run(screen, 2) }
  } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
}

/** Jeden import zestawu w podanej kolejności wyboru plików (paczka jak na ekranie). */
export async function runOrder(files: File[]) {
  stubNbp()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  try {
    await clear()
    const log: string[] = []
    const { ImportBatch, importOrder } = await import('../../src/importer')
    const batch = new ImportBatch()
    for (const f of await importOrder(screenOrder(files))) await importOne(f, log, batch)
    log.push(...(await batch.finish()))
    return result(log)
  } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
}

/** Ścieżki miejsc, w których dwa wyniki się różnią. */
export function diffPaths(a: unknown, b: unknown, at = ''): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return []
  if (a && b && typeof a === 'object' && typeof b === 'object') return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => diffPaths((a as any)[k], (b as any)[k], `${at}.${k}`))
  return [at || '.']
}
