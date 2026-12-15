import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db, exportAll, importAll, getMeta, setMeta } from '../src/db'
import { checkBackup, knownMetaKey } from '../src/core/backup'

const tx = (n: number) => ({ account: 'XTB|1', date: `2026-01-0${n}`, type: 'DEPOSIT', amount: 100 * n, currency: 'PLN', source: 'manual', extId: `m:${n}` })

async function reset() { await Promise.all([db.tx.clear(), db.accounts.clear(), db.raw.clear(), db.snapshots.clear(), db.prices.clear(), db.losses.clear(), db.issues.clear(), db.valuations.clear(), db.meta.clear()]) }
async function seed() {
  await db.tx.bulkAdd([tx(1), tx(2)] as any)
  await db.accounts.put({ key: 'XTB|1', label: 'XTB', wrapper: 'Zwykły' } as any)
  await db.valuations.put({ account: 'PKO|1', date: '2026-01-02', value: 1000 } as any)
  await setMeta('pitRate', 0.32); await setMeta('jdg', true); await setMeta('fxFallback', { EUR: 4.3 })
  await setMeta('accepted', true); await setMeta('fx', { x: 1 }); await setMeta('feed:CDR.WA', [1])
}
const roundTrip = async () => JSON.parse(JSON.stringify(await exportAll()))

beforeEach(reset)

describe('kopia v2 (audyt #20 A)', () => {
  it('zawiera ustawienia wpływające na wyniki, bez pamięci podręcznej i zgód', async () => {
    await seed()
    const f = await roundTrip()
    expect(f.version).toBe(2)
    expect(f.settings).toEqual({ pitRate: 0.32, jdg: true, fxFallback: { EUR: 4.3 } })
  })

  it('czysta i używana baza dają te same ustawienia', async () => {
    await seed(); const f = await roundTrip()
    await reset(); await importAll(f)
    const clean = [await getMeta('pitRate', null), await getMeta('jdg', null), await getMeta('fxFallback', null)]
    await reset(); await setMeta('pitRate', 0.12); await setMeta('okiOverrides', { X: 'tak' }); await importAll(f)
    const used = [await getMeta('pitRate', null), await getMeta('jdg', null), await getMeta('fxFallback', null)]
    expect(used).toEqual(clean)
    expect(clean).toEqual([0.32, true, { EUR: 4.3 }])
    expect(await getMeta('okiOverrides', null)).toBeNull() // brak w kopii = domyślne
    expect(await db.tx.count()).toBe(2)
    expect(await getMeta('settingsUnconfirmed', false)).toBe(false)
  })

  it('nie rusza zgód ani pamięci podręcznej urządzenia', async () => {
    await seed(); const f = await roundTrip()
    await importAll(f)
    expect(await getMeta('accepted', false)).toBe(true)
    expect(await getMeta('feed:CDR.WA', null)).toEqual([1])
  })
})

describe('starsza kopia v1', () => {
  const v1 = () => ({ app: 'portfel', version: 1, exportedAt: '2026-01-01T00:00:00Z', tx: [tx(3)], accounts: [], raw: [], snapshots: [], prices: [], losses: [] })

  it('zostawia ustawienia urządzenia i oznacza je do sprawdzenia', async () => {
    await seed(); await importAll(v1(), { v1Settings: 'keep' })
    expect(await getMeta('pitRate', null)).toBe(0.32)
    expect(await getMeta('settingsUnconfirmed', false)).toBe(true)
  })

  it('na życzenie wraca do domyślnych, też z oznaczeniem', async () => {
    await seed(); await importAll(v1(), { v1Settings: 'defaults' })
    expect(await getMeta('pitRate', null)).toBeNull()
    expect(await getMeta('settingsUnconfirmed', false)).toBe(true)
  })

  it('brak sekcji ≠ pusta lista: wycen nie ma w pliku – wybór użytkownika', async () => {
    const c = checkBackup(v1())
    expect(c.missing).toEqual(['issues', 'valuations'])
    await seed(); await importAll(v1(), { missing: 'keep' })
    expect(await db.valuations.count()).toBe(1)
    await reset(); await seed(); await importAll(v1(), { missing: 'clear' })
    expect(await db.valuations.count()).toBe(0)
    await reset(); await seed(); await importAll({ ...v1(), valuations: [] }, { missing: 'keep' })
    expect(await db.valuations.count()).toBe(0) // jawna pusta lista czyści
  })
})

describe('wadliwy plik nie zmienia danych', () => {
  const bad: [string, unknown][] = [
    ['obca aplikacja', { app: 'inna' }],
    ['nieznana wersja', { app: 'portfel', version: 3, tx: [], accounts: [] }],
    ['brak transakcji', { app: 'portfel', version: 1, accounts: [] }],
    ['zła sekcja', { app: 'portfel', version: 1, tx: [], accounts: 'x' }],
    ['transakcja bez daty', { app: 'portfel', version: 1, tx: [{ account: 'A', type: 'BUY' }], accounts: [] }],
    ['v2 bez ustawień', { app: 'portfel', version: 2, tx: [], accounts: [] }],
    ['nieznane ustawienie', { app: 'portfel', version: 2, settings: { hack: 1 }, tx: [], accounts: [] }],
    ['zła stawka', { app: 'portfel', version: 2, settings: { pitRate: 19 }, tx: [], accounts: [] }],
  ]
  for (const [name, f] of bad) it(name, async () => {
    await seed()
    await expect(importAll(f)).rejects.toThrow()
    expect(await db.tx.count()).toBe(2)
    expect(await getMeta('pitRate', null)).toBe(0.32)
  })

  it('błąd w trakcie zapisu (duplikat extId) wycofuje całość', async () => {
    await seed(); const f = await roundTrip()
    f.tx.push({ ...f.tx[0], id: 999 }); f.settings.pitRate = 0.12
    await expect(importAll(f)).rejects.toThrow()
    expect(await db.tx.count()).toBe(2)
    expect(await db.valuations.count()).toBe(1)
    expect(await getMeta('pitRate', null)).toBe(0.32)
  })
})

it('każdy klucz meta używany w kodzie jest sklasyfikowany (ustawienie / pamięć podręczna / lokalny)', () => {
  const src = import.meta.glob('../src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
  const keys = new Set<string>()
  for (const text of Object.values(src)) for (const m of text.matchAll(/(?:getMeta|setMeta)[^(\n]*\('([^']+)'|db\.meta\.(?:get|delete|put)\('([^']+)'/g)) keys.add(m[1] ?? m[2])
  for (const k of ['feed:', 'hicp:PL']) keys.add(k)
  expect(keys.size).toBeGreaterThan(10)
  const unknown = [...keys].filter(k => !knownMetaKey(k) && !['portfel'].includes(k))
  expect(unknown).toEqual([])
})
