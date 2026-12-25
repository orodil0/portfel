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
  const v1 = () => ({ app: 'portfel', version: 1, exportedAt: '2026-01-01T00:00:00Z', tx: [tx(3)], accounts: [{ key: 'XTB|1', label: 'XTB', wrapper: 'Zwykły' }], raw: [], snapshots: [], prices: [], losses: [] })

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

  it('powrót do domyślnych nie kasuje zapamiętanych schematów mapowania', async () => {
    await seed()
    const schema = { a: { at: '2026-12-01T00:00:00.000Z', mapping: { sheet: '', header: 0, fields: {}, types: {} } } }
    await setMeta('manualMappings', schema)
    await importAll(v1(), { v1Settings: 'defaults' })
    expect(await getMeta('manualMappings', null)).toEqual(schema)
    expect(await getMeta('pitRate', null)).toBeNull()
  })

  it('brak sekcji ≠ pusta lista: wycen nie ma w pliku – wybór użytkownika', async () => {
    const c = checkBackup(v1())
    expect(c.missing).toEqual(['issues', 'valuations', 'wealth'])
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
    ['stawka innego typu', { app: 'portfel', version: 2, settings: { pitRate: '19' }, tx: [], accounts: [] }],
  ]
  for (const [name, f] of bad) it(name, async () => {
    await seed()
    await expect(importAll(f)).rejects.toThrow()
    expect(await db.tx.count()).toBe(2)
    expect(await getMeta('pitRate', null)).toBe(0.32)
  })

  const v2 = (txs: unknown[]) => ({ app: 'portfel', version: 2, settings: {}, tx: txs, accounts: [{ key: 'XTB|1', label: 'XTB', wrapper: 'Zwykły' }] })
  const extra: [string, unknown, RegExp][] = [
    ['powtórzone id (weryfikacja audytora)', v2([{ ...tx(1), id: 1, extId: undefined }, { ...tx(2), id: 1, extId: undefined }]), /nr 1 i 2: ten sam klucz 1/],
    ['zakup bez ilości i ceny', v2([{ ...tx(1), type: 'BUY', symbol: 'X', quantity: 0, price: undefined }]), /bez ilości.*bez ceny/],
    ['błędna data', v2([{ ...tx(1), date: '2026-13-45x' }]), /błędna data/],
    ['operacja bez rachunku', v2([{ ...tx(1), account: 'NIE|MA' }]), /nie istnieje w kopii/],
    ['raport bez daty i pozycji', { ...v2([]), snapshots: [{ account: 'XTB|1' }] }, /raport nr 1: błędna data; raport nr 1: brak listy pozycji/],
  ]
  for (const [name, f, msg] of extra) it(name, async () => {
    await seed()
    await expect(importAll(f)).rejects.toThrow(msg)
    expect(await db.tx.count()).toBe(2)
    expect(await getMeta('pitRate', null)).toBe(0.32)
  })

  it('dwie identyczne operacje z różnymi id są dopuszczalne', async () => {
    await importAll(v2([{ ...tx(1), id: 1, extId: undefined }, { ...tx(1), id: 2, extId: undefined }]))
    expect(await db.tx.count()).toBe(2)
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

describe('#20 weryfikacja: wadliwy raport stanu w kopii nie zastępuje bazy', () => {
  const base = (snap: unknown) => ({ app: 'portfel', version: 2, settings: {}, tx: [], accounts: [{ key: 'D|a', label: 'A', wrapper: 'Zwykły' }], snapshots: [snap] })
  const pos = { symbol: 'ABC', name: 'ABC', quantity: 1, price: 10, currency: 'PLN', value: 10, valueCurrency: 'PLN', cost: null }
  const snap = (over: object = {}) => ({ account: 'D|a', broker: 'D', number: 'a', asOf: '2026-02-02T12:00:00Z', positions: [pos], ...over })
  const bad: [string, unknown, RegExp][] = [
    ['pusty element listy pozycji', snap({ positions: [null] }), /raport nr 1, pozycja 1: pusty albo błędny wiersz/],
    ['pozycja bez waluty wartości', snap({ positions: [{ ...pos, valueCurrency: undefined }] }), /pozycja 1: brak pola valueCurrency/],
    ['ilość nie jest liczbą', snap({ positions: [{ ...pos, quantity: '5' }] }), /pole quantity/],
    ['złe wolne środki', snap({ cash: 'dużo' }), /wolne środki/],
    ['wadliwy poprzedni stan', snap({ previous: snap({ positions: [null] }) }), /poprzedni stan, pozycja 1/],
  ]
  for (const [name, s, re] of bad) it(name, async () => {
    await seed()
    const before = { ...(await exportAll()), exportedAt: '' }
    await expect(importAll(base(s))).rejects.toThrow(re)
    expect({ ...(await exportAll()), exportedAt: '' }).toEqual(before)
  })
  it('poprawny raport z poprzednim stanem przechodzi i wraca bez zmian', async () => {
    const f = base(snap({ cash: 5, previous: snap({ asOf: '2026-01-01T12:00:00Z' }) }))
    await importAll(f)
    expect((await roundTrip()).snapshots).toEqual(f.snapshots)
  })
  it('poprzednik z innego rachunku (#49) nie blokuje kopii – oba wpisy zostają', async () => {
    const f = base(snap({ previous: snap({ account: 'D|b' }) }))
    await importAll(f)
    expect((await db.snapshots.get('D|a'))!.previous!.account).toBe('D|b')
  })
  it('każde ustawienie z kopii ma opis w podglądzie', async () => {
    const { SETTINGS_KEYS, SETTING_LABEL } = await import('../src/core/backup')
    expect(SETTINGS_KEYS.filter(k => !SETTING_LABEL[k])).toEqual([])
  })
})

describe('odbiór 24.12: kopia z ustawieniem spoza zakresu daje się wczytać', () => {
  it('kurs zapasowy 0 i stawka podatku ponad 100% w starej kopii: wartości pominięte z opisem, reszta kopii przywrócona', async () => {
    await db.tx.add(tx(1) as any); await db.accounts.put({ key: 'XTB|1', label: 'XTB', wrapper: 'Zwykły' } as any)
    await setMeta('fxFallback', { EUR: 0, USD: 4.1, GBP: -2 }); await setMeta('pitRate', 1.5); await setMeta('jdg', true)
    const file = await roundTrip()
    expect(file.settings).toMatchObject({ fxFallback: { EUR: 0, USD: 4.1, GBP: -2 }, pitRate: 1.5 })
    const c = checkBackup(file)
    expect(c.settings).toEqual({ fxFallback: { USD: 4.1 }, jdg: true })
    expect(c.repaired).toHaveLength(2)
    expect(c.repaired.join(' ')).toMatch(/kursy zapasowe/); expect(c.repaired.join(' ')).toMatch(/stawka podatku.*wartość domyślna/)
    await reset()
    await importAll(file)
    expect(await db.tx.count()).toBe(1)
    expect(await getMeta('fxFallback', null)).toEqual({ USD: 4.1 })
    expect(await getMeta('pitRate', 0.19)).toBe(0.19)
    expect(await getMeta('jdg', false)).toBe(true)
  })
  it('poprawna kopia nie ma napraw; wartość innego typu (tekst zamiast liczby) nadal odrzuca plik', async () => {
    await setMeta('fxFallback', { EUR: 4.3 }); await setMeta('pitRate', 0.32)
    const file = await roundTrip()
    expect(checkBackup(file).repaired).toEqual([])
    expect(() => checkBackup({ ...file, settings: { ...file.settings, fxFallback: { EUR: 'cztery' } } })).toThrow(/kursy zapasowe/)
    expect(() => checkBackup({ ...file, settings: { ...file.settings, pitRate: '19' } })).toThrow(/stawka podatku/)
  })
})
