import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'

let idx = { updated: '2026-12-15T20:00:00Z', count: 2, items: [
  { id: 'AAA.WA', label: 'AAA', kind: 'akcja', currency: 'PLN' },
  { id: 'BBB.WA', label: 'BBB', kind: 'akcja', currency: 'PLN' }] }
const series = (id: string, v: number) => ({ id, label: id, kind: 'akcja', currency: 'PLN', updated: '2026-12-15', p: [['2026-12-15', v]] })
let down = false
const fetchMock = vi.fn(async (url: string) => {
  if (down) throw new Error('offline')
  const m = url.match(/q\/(.+)\.json(?:\?.*)?$/)![1]
  const body = m === 'index' ? idx : series(decodeURIComponent(m), m.startsWith('AAA') ? 10 : 20)
  return new Response(JSON.stringify(body), { status: 200 })
})
vi.stubGlobal('fetch', fetchMock)
const { db } = await import('../src/db')
const { syncPrices } = await import('../src/feedData')
afterEach(() => { down = false })

describe('#32 A: ceny z pliku notowań per symbol', () => {
  it('nowy symbol po pierwszym imporcie dostaje cenę w tej samej sesji', async () => {
    expect(await syncPrices(['AAA.PL'])).toBe(1)
    expect(await syncPrices(['AAA.PL', 'BBB.PL'])).toBe(1)
    expect((await db.prices.get('BBB.PL'))?.price).toBe(20)
  })
  it('po błędzie sieci automatyczna próba czeka 5 minut; ręczne odświeżenie działa od razu', async () => {
    vi.resetModules() // nowa sesja, start bez sieci
    await db.prices.clear(); await db.meta.clear()
    const fresh = await import('../src/feedData')
    const t0 = Date.now(), clock = vi.spyOn(Date, 'now')
    down = true
    expect(await fresh.syncPrices(['AAA.PL'])).toBe(0)
    down = false
    const calls = fetchMock.mock.calls.length
    clock.mockReturnValue(t0 + 60_000)
    expect(await fresh.syncPrices(['AAA.PL'])).toBe(0) // minuta po błędzie: bez kolejnego żądania
    expect(fetchMock.mock.calls.length).toBe(calls)
    clock.mockReturnValue(t0 + fresh.RETRY_MS + 1000)
    expect(await fresh.syncPrices(['AAA.PL'])).toBe(1)
    // ręcznie: od razu po błędzie
    vi.resetModules(); await db.prices.clear(); await db.meta.clear()
    const again = await import('../src/feedData')
    clock.mockReturnValue(t0)
    down = true
    expect((await again.refreshQuotes(['AAA.PL'])).ok).toBe(false)
    down = false
    expect(await again.refreshQuotes(['AAA.PL'], true)).toMatchObject({ ok: true, updated: 1 })
    clock.mockRestore()
  })
  it('#66: odbudowa serii (nowa wersja pliku) odświeża tylko pamięć notowań – cena ręczna i operacje zostają', async () => {
    vi.resetModules(); await db.meta.clear(); await db.prices.clear(); await db.tx.clear()
    await db.prices.put({ symbol: 'AAA.PL', price: 77, currency: 'PLN', asOf: '2026-12-16T09:00:00Z', source: 'ręcznie' })
    await db.tx.add({ account: 'A|1', date: '2026-12-01', type: 'BUY', symbol: 'AAA.PL', quantity: 1, price: 5, currency: 'PLN', fee: 0, amount: 0, source: 'manual' })
    let mod = await import('../src/feedData')
    await mod.loadSeries('AAA.WA'); await mod.syncPrices(['AAA.PL'])
    idx = { ...idx, updated: '2026-12-16T10:00:00Z' }
    vi.resetModules(); mod = await import('../src/feedData')
    await mod.loadSeries('AAA.WA'); await mod.syncPrices(['AAA.PL'])
    expect(await db.prices.get('AAA.PL')).toMatchObject({ price: 77, source: 'ręcznie' })
    expect(await db.tx.count()).toBe(1)
  })
  it('nowa wersja pliku notowań tego samego dnia (dociągnięta historia) = nowe pobranie', async () => {
    vi.resetModules(); await db.meta.clear()
    let mod = await import('../src/feedData')
    expect((await mod.loadSeries('AAA.WA'))?.points.length).toBe(1)
    idx = { ...idx, updated: '2026-12-15T21:30:00Z' }
    vi.resetModules(); mod = await import('../src/feedData')
    const n = fetchMock.mock.calls.length
    await mod.loadSeries('AAA.WA')
    expect(fetchMock.mock.calls.slice(n).some(c => String(c[0]).includes('AAA.WA.json?v=2026-12-15T21%3A30'))).toBe(true)
  })
})

describe('#32 B: jawne odświeżanie notowań', () => {
  const start = async () => { vi.resetModules(); await db.prices.clear(); await db.meta.clear(); return import('../src/feedData') }
  const stamp = async () => (await db.meta.get('quotesRefreshed'))?.value as string | undefined
  it('udane odświeżenie zapisuje datę; kolejne pobiera nowszą serię także dla znanego symbolu', async () => {
    const mod = await start()
    expect(await mod.refreshQuotes(['AAA.PL'])).toMatchObject({ ok: true, updated: 1 })
    const first = await stamp()
    expect(first).toBeTruthy()
    expect(await mod.syncPrices(['AAA.PL'])).toBe(0) // w ramach jednego odświeżenia bez powtórzeń
    const before = idx
    idx = { ...idx, updated: '2026-12-16T20:00:00Z' }
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify(idx), { status: 200 }))
      .mockImplementationOnce(async () => new Response(JSON.stringify({ id: 'AAA.WA', label: 'AAA', kind: 'akcja', currency: 'PLN', updated: '2026-12-16', p: [['2026-12-15', 10], ['2026-12-16', 11]] }), { status: 200 }))
    expect(await mod.refreshQuotes(['AAA.PL'], true)).toMatchObject({ ok: true, updated: 1 })
    expect((await db.prices.get('AAA.PL'))).toMatchObject({ price: 11, asOf: '2026-12-16' })
    idx = before
  })
  it('awaria: stara kopia nie liczy się jako udane odświeżenie, data się nie przesuwa, ceny zostają', async () => {
    const mod = await start()
    await mod.refreshQuotes(['AAA.PL'])
    const first = await stamp()
    down = true
    const r = await mod.refreshQuotes(['AAA.PL'], true)
    expect(r.ok).toBe(false)
    expect(await stamp()).toBe(first)
    expect((await db.prices.get('AAA.PL'))?.price).toBe(10)
  })
  it('równoległe odświeżenia łączą się w jedno; nowsza i ręczna cena z tej samej daty zostają', async () => {
    const mod = await start()
    await db.prices.bulkPut([{ symbol: 'AAA.PL', price: 99, currency: 'PLN', asOf: '2026-12-15', source: 'ręcznie' }, { symbol: 'BBB.PL', price: 77, currency: 'PLN', asOf: '2026-12-20', source: 'XTB' }])
    const n = fetchMock.mock.calls.length
    const [a, b] = await Promise.all([mod.refreshQuotes(['AAA.PL', 'BBB.PL']), mod.refreshQuotes(['AAA.PL', 'BBB.PL'], true)])
    expect(a).toBe(b)
    expect(fetchMock.mock.calls.length - n).toBe(3) // indeks + 2 serie, raz
    expect((await db.prices.get('AAA.PL'))?.price).toBe(99)
    expect((await db.prices.get('BBB.PL'))?.price).toBe(77)
  })
  it('ponowienie raz dziennie: dziś już odświeżone → bez ponowienia; wczoraj → ponowić', async () => {
    const mod = await start()
    const now = new Date(2026, 11, 16, 9, 0)
    expect(mod.refreshedToday(new Date(2026, 11, 16, 0, 5).toISOString(), now)).toBe(true)
    expect(mod.refreshedToday(new Date(2026, 11, 15, 23, 55).toISOString(), now)).toBe(false)
    expect(mod.refreshedToday(null, now)).toBe(false)
    // otwarta aplikacja sprawdza plik notowań ponownie po 30 minutach, nie raz na dobę
    expect(mod.quotesDue(new Date(now.getTime() - 29 * 60_000).toISOString(), now)).toBe(false)
    expect(mod.quotesDue(new Date(now.getTime() - 31 * 60_000).toISOString(), now)).toBe(true)
    expect(mod.quotesDue(null, now)).toBe(true)
  })
  it('ostrzeżenie o niepełnej wycenie znika po pobraniu brakujących cen', async () => {
    const mod = await start()
    await Promise.all([db.tx.clear(), db.accounts.clear(), db.snapshots.clear()])
    await db.accounts.put({ key: 'D|a', broker: 'D', number: 'a', label: 'Alfa', wrapper: 'Zwykły' })
    await db.tx.add({ account: 'D|a', date: '2026-12-01T10:00:00.000Z', type: 'BUY', symbol: 'AAA.PL', quantity: 2, price: 9, currency: 'PLN', fee: 0, amount: 0, source: 'manual' } as any)
    const { buildModel } = await import('../src/model')
    const { performance } = await import('../src/core/performance')
    const missing = async () => { const m = await buildModel(); return performance(m.engine, m.tx, m.holdings, m.fx, () => true, '2026-12-16', m.reports).missingPrices }
    expect(await missing()).toBe(1)
    await mod.syncPrices(['AAA.PL'])
    expect(await missing()).toBe(0)
  })
})

describe('nowszy zestaw danych rynkowych czeka na przycisk', () => {
  const start = async () => { vi.resetModules(); await db.prices.clear(); await db.meta.clear(); return import('../src/feedData') }
  const pending = async () => (await db.meta.get('quotesPending'))?.value ?? null
  it('sprawdzenie nie zmienia cen, tylko zapisuje znacznik; odświeżenie go zdejmuje', async () => {
    const mod = await start()
    await mod.refreshQuotes(['AAA.PL'])
    expect(await mod.checkNewQuotes()).toBeNull() // ten sam plik
    const before = idx
    idx = { ...idx, updated: '2026-12-17T21:40:00Z' }
    expect(await mod.checkNewQuotes()).toBe('2026-12-17T21:40:00Z')
    expect(await pending()).toBe('2026-12-17T21:40:00Z')
    expect((await db.prices.get('AAA.PL'))).toMatchObject({ price: 10, asOf: '2026-12-15' })
    down = true
    expect(await mod.checkNewQuotes()).toBeNull() // błąd sieci nie kasuje znacznika
    expect(await pending()).toBe('2026-12-17T21:40:00Z')
    down = false
    expect((await mod.refreshQuotes(['AAA.PL'], true)).ok).toBe(true)
    expect(await pending()).toBeNull()
    idx = before
  })
})

describe('A03: odświeżenie notowań zapisuje ceny jednym zapisem', () => {
  it('trzy nowe ceny budzą obserwatora danych raz, nie trzy razy', async () => {
    vi.resetModules(); await db.meta.clear(); await db.prices.clear()
    idx = { ...idx, count: 3, items: [...idx.items.filter(i => i.id !== 'CCC.WA'), { id: 'CCC.WA', label: 'CCC', kind: 'akcja', currency: 'PLN' }] }
    const { liveQuery } = await import('dexie')
    const mod = await import('../src/feedData')
    let seen = 0
    const sub = liveQuery(() => db.prices.toArray()).subscribe(() => { seen++ })
    await new Promise(r => setTimeout(r, 30))
    const before = seen
    const put = vi.spyOn(db.prices, 'put')
    expect(await mod.syncPrices(['AAA.PL', 'BBB.PL', 'CCC.PL'])).toBe(3)
    await new Promise(r => setTimeout(r, 30))
    sub.unsubscribe()
    expect(put).not.toHaveBeenCalled()
    expect(seen - before).toBe(1)
    expect(await db.prices.count()).toBe(3)
    // drugi przebieg bez nowych danych nie zapisuje niczego
    const bulk = vi.spyOn(db.prices, 'bulkPut')
    expect((await mod.refreshQuotes(['AAA.PL', 'BBB.PL', 'CCC.PL'])).updated).toBe(0)
    expect(bulk).not.toHaveBeenCalled()
  })
  it('#32: wyszukiwanie identyfikatora po wymianie listy i bez sieci', async () => {
    vi.resetModules(); await db.meta.clear(); await db.prices.clear()
    const keep = idx
    idx = { updated: '2026-12-17T06:00:00Z', count: 2, items: [
      { id: 'AAA.WA', label: 'AAA', kind: 'akcja', currency: 'PLN' },
      { id: 'BBB.WA', label: 'BETA', kind: 'akcja', currency: 'PLN' }] }
    let mod = await import('../src/feedData')
    expect(await mod.feedIdOf('BBB.PL')).toBe('BBB.WA')
    expect(await mod.feedIdOf('BETA')).toBe('BBB.WA')
    expect(await mod.feedIdOf('CCC.PL')).toBeNull()
    // nowa wersja listy w tej samej sesji: BBB znika, dochodzi CCC, etykieta BETA przechodzi na inny instrument
    idx = { updated: '2026-12-18T06:00:00Z', count: 2, items: [
      { id: 'AAA.WA', label: 'AAA', kind: 'akcja', currency: 'PLN' },
      { id: 'CCC.WA', label: 'BETA', kind: 'akcja', currency: 'PLN' }] }
    expect(await mod.feedIdOf('BBB.PL')).toBe('BBB.WA') // do odświeżenia obowiązuje lista wczytana w sesji
    await mod.refreshQuotes([], true)
    expect(await mod.feedIdOf('BBB.PL')).toBeNull()
    expect(await mod.feedIdOf('CCC.PL')).toBe('CCC.WA')
    expect(await mod.feedIdOf('BETA')).toBe('CCC.WA')
    // nowa sesja bez sieci: zapisana kopia ostatniej listy daje te same dopasowania
    vi.resetModules(); mod = await import('../src/feedData')
    down = true
    expect(await mod.feedIdOf('CCC.PL')).toBe('CCC.WA')
    expect(await mod.feedIdOf('BETA')).toBe('CCC.WA')
    expect(await mod.feedIdOf('BBB.PL')).toBeNull()
    // bez sieci i bez zapisanej listy: brak dopasowania zamiast błędu
    vi.resetModules(); await db.meta.clear(); mod = await import('../src/feedData')
    expect(await mod.feedIdOf('AAA.PL')).toBeNull()
    idx = keep
  })
})
