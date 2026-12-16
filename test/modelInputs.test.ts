import 'fake-indexeddb/auto'
import { liveQuery } from 'dexie'
import { beforeEach, describe, expect, it } from 'vitest'
import { db, setMeta } from '../src/db'
import { buildModel, modelInputs, MODEL_SETTINGS } from '../src/model'

const tick = () => new Promise(r => setTimeout(r, 30))
beforeEach(async () => { await Promise.all([db.tx.clear(), db.accounts.clear(), db.snapshots.clear(), db.prices.clear(), db.meta.clear()]) })

describe('#70: zmiana ustawień modelu odświeża widok bez przeładowania', () => {
  it('zmiana i przywrócenie klasy waloru: obserwator reaguje, model pokazuje nową klasę od razu', async () => {
    await db.accounts.put({ key: 'D|a', broker: 'D', number: 'a', label: 'Alfa', wrapper: 'Zwykły' })
    await db.tx.add({ account: 'D|a', date: '2026-12-01T10:00:00.000Z', type: 'BUY', symbol: 'AAA.PL', quantity: 1, price: 10, currency: 'PLN', fee: 0, amount: 0, source: 'manual' } as any)
    let runs = 0
    const sub = liveQuery(modelInputs).subscribe({ next: () => { runs++ } })
    await tick()
    const cls = async () => (await buildModel()).holdings[0].assetClass
    const before = await cls(), n0 = runs
    await setMeta('classOverrides', { 'AAA.PL': { assetClass: 'KlasaTest' } })
    await tick()
    expect(runs).toBeGreaterThan(n0)
    expect(await cls()).toBe('KlasaTest')
    const n1 = runs
    await setMeta('classOverrides', {})
    await tick()
    expect(runs).toBeGreaterThan(n1)
    expect(await cls()).toBe(before)
    sub.unsubscribe()
  })
  it('każde ustawienie z listy budzi obserwatora; zapis pamięci kursów przez model nie tworzy pętli', async () => {
    let runs = 0
    const sub = liveQuery(modelInputs).subscribe({ next: () => { runs++ } })
    await tick()
    for (const k of MODEL_SETTINGS) { const n = runs; await setMeta(k, {}); await tick(); expect(runs, k).toBeGreaterThan(n) }
    const n = runs
    await buildModel(); await setMeta('fx', { EUR: {} }); await setMeta('quotesRefreshed', 'x'); await tick()
    expect(runs).toBe(n)
    sub.unsubscribe()
  })
})
