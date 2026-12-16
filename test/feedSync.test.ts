import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'

const idx = { updated: '2026-12-15T20:00:00Z', count: 2, items: [
  { id: 'AAA.WA', label: 'AAA', kind: 'akcja', currency: 'PLN' },
  { id: 'BBB.WA', label: 'BBB', kind: 'akcja', currency: 'PLN' }] }
const series = (id: string, v: number) => ({ id, label: id, kind: 'akcja', currency: 'PLN', updated: '2026-12-15', p: [['2026-12-15', v]] })
let down = false
const fetchMock = vi.fn(async (url: string) => {
  if (down) throw new Error('offline')
  const m = url.match(/q\/(.+)\.json$/)![1]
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
  it('błąd sieci nie jest zapamiętany – po powrocie sieci cena się pobiera', async () => {
    vi.resetModules() // nowa sesja, start bez sieci
    await db.prices.clear(); await db.meta.clear()
    const fresh = await import('../src/feedData')
    down = true
    expect(await fresh.syncPrices(['AAA.PL'])).toBe(0)
    down = false
    expect(await fresh.syncPrices(['AAA.PL'])).toBe(1)
  })
})
