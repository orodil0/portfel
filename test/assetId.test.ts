import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildManualReport, snapshotPrices, type ManualRow } from '../src/core/manualReport'
import { canUndoIds, isAssetId, legacyAmountAssets, newAssetId, renameAssets, setAssetNames, symLabel, type AssetData } from '../src/core/assetId'
import { classify } from '../src/core/classify'
import { checkRows } from '../src/core/backup'
import type { Account, Tx } from '../src/core/types'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db, getMeta, setMeta } = await import('../src/db')
const { buildModel, amountIdPreview, applyAmountIds, undoAmountIds, createOpening } = await import('../src/model')
const { performance } = await import('../src/core/performance')

// Audyt #106 B (dane fikcyjne): aktywo wyceniane kwotą ma własny identyfikator, niezależny od nazwy i od tickerów papierów.
const acc = (key: string): Account => ({ key, broker: key.split('|')[0], number: '1', label: key, wrapper: 'Zwykły', manual: true, currency: 'PLN' })
const A = acc('A|1'), B = acc('B|1')
const row = (p: Partial<ManualRow>): ManualRow => ({ kind: 'units', symbol: 'X', name: 'X', quantity: 1, price: 100, currency: 'PLN', cost: null, ...p })
const amount = (symbol: string, name: string, price: number | null = 5000) => row({ kind: 'amount', symbol, name, price })
const state = (a: Account, rows: ManualRow[], prev?: ReturnType<typeof buildManualReport>, day = '2026-12-10') => buildManualReport(a, day, rows, null, prev, '2026-12-18')

describe('#106 B: identyfikator aktywa', () => {
  it('nowy identyfikator zaczyna się od @, nie powtarza się i nie wygląda jak ticker', () => {
    const taken = new Set<string>(), ids = Array.from({ length: 200 }, () => newAssetId(taken))
    expect(new Set(ids).size).toBe(200)
    expect(ids.every(i => /^@[0-9A-Z]{6}$/.test(i) && isAssetId(i))).toBe(true)
    expect([isAssetId('ABC'), isAssetId(''), isAssetId(undefined)]).toEqual([false, false, false])
  })

  it('nowe aktywo kwotowe: identyfikator zamiast symbolu z nazwy; ponowny zapis i zmiana nazwy zachowują tożsamość', () => {
    const s1 = state(B, [amount('', 'ABC')])
    const id = s1.positions[0].symbol
    expect(isAssetId(id)).toBe(true)
    const s2 = state(B, [amount(id, 'Mieszkanie', 6000)], s1, '2026-12-12')
    expect(s2.positions[0]).toMatchObject({ symbol: id, name: 'Mieszkanie', value: 6000 })
    setAssetNames([s2])
    expect(symLabel(id)).toBe('Mieszkanie'); expect(symLabel('ABC')).toBe('ABC')
    expect(() => state(B, [amount('', '  ')])).toThrow(/Wiersz 1: podaj nazwę aktywa/)
  })

  it('kwota aktywa z identyfikatorem jest jego ceną; ze starym symbolem z nazwy – nadal nie', () => {
    const s = state(B, [amount('', 'Lokata'), amount('abc', 'Stare', 700), amount('', 'Bez kwoty', null)])
    expect(snapshotPrices(s)).toEqual([{ symbol: s.positions[0].symbol, price: 5000, currency: 'PLN' }])
  })

  it('klasyfikacja: aktywo z identyfikatorem nigdy nie jest rozpoznawane po symbolu ani nazwie', () => {
    const c = classify('@PKN123', 'PKN Orlen ETF USA', 'PLN', { PKN: { assetClass: 'Akcje' } } as never)
    expect(c).toMatchObject({ assetClass: 'Inne', market: 'Aktywo wyceniane kwotą' })
  })
})

describe('#106 B: nadanie identyfikatorów starym danym (czysta logika)', () => {
  const legacy = state(B, [amount('ABC', 'ABC'), row({ symbol: 'XYZ', quantity: 2, price: 10 })], state(B, [amount('ABC', 'ABC', 4000), amount('OLD', 'Dawna lokata', 100)], undefined, '2026-11-01'))
  const tx: Tx[] = [{ id: 7, account: 'B|1', date: '2026-12-10', type: 'BUY', symbol: 'ABC', quantity: 1, price: 5000, currency: 'PLN', fee: 0, amount: 0, source: 'opening', extId: 'opening:B|1:ABC' },
    { id: 8, account: 'A|1', date: '2026-12-02', type: 'BUY', symbol: 'ABC', quantity: 2, price: 100, currency: 'PLN', fee: 0, amount: 0, source: 'manual' }]
  const data: AssetData = { snapshots: [legacy], tx, meta: { reportCosts: { 'B|1§ABC': 4500, 'A|1§ABC': 180 }, reportDates: { 'B|1§ABC': '2025-01-01' }, classOverrides: { ABC: { assetClass: 'Nieruchomości' } } } }

  it('podgląd: jedno aktywo na rachunek i symbol (także tylko z poprzedniego stanu), z listą tego, co za nim idzie', () => {
    let n = 0
    const items = legacyAmountAssets(data, () => `@ID${++n}`)
    expect(items.map(i => [i.account, i.old, i.id, i.name, i.value])).toEqual([['B|1', 'ABC', '@ID1', 'ABC', 5000], ['B|1', 'OLD', '@ID2', 'Dawna lokata', 100]])
    expect(items[0].moves).toEqual(['koszt zakupu', 'data zakupu', 'klasyfikacja (kopia)', '1 operacja w historii rachunku'])
    expect(items[1].moves).toEqual([])
  })

  it('zmiana: stan bieżący i poprzedni, ustawienia rachunku i operacje idą za aktywem; papier ABC na innym rachunku nietknięty', () => {
    const ch = renameAssets(data, [{ account: 'B|1', from: 'ABC', to: '@ID1' }, { account: 'B|1', from: 'OLD', to: '@ID2' }])
    const s = ch.snapshots[0]
    expect(s.positions.map(p => p.symbol)).toEqual(['@ID1', 'XYZ'])
    expect(s.previous!.positions.map(p => p.symbol)).toEqual(['@ID1', '@ID2'])
    expect(ch.meta.reportCosts).toEqual({ 'B|1§@ID1': 4500, 'A|1§ABC': 180 })
    expect(ch.meta.reportDates).toEqual({ 'B|1§@ID1': '2025-01-01' })
    expect(ch.meta.classOverrides).toEqual({ ABC: { assetClass: 'Nieruchomości' }, '@ID1': { assetClass: 'Nieruchomości' } })
    expect(ch.tx).toEqual([{ id: 7, changes: { symbol: '@ID1', extId: 'opening:B|1:@ID1' } }])
    expect(legacyAmountAssets({ ...data, snapshots: ch.snapshots })).toEqual([])
  })

  it('cofnięcie odtwarza dane sprzed zmiany co do wiersza', () => {
    const renames = [{ account: 'B|1', from: 'ABC', to: '@ID1' }, { account: 'B|1', from: 'OLD', to: '@ID2' }]
    const ch = renameAssets(data, renames)
    const after: AssetData = { snapshots: ch.snapshots, tx: tx.map(t => ({ ...t, ...ch.tx.find(c => c.id === t.id)?.changes })), meta: { ...data.meta, ...ch.meta } }
    expect(canUndoIds(after.snapshots, renames)).toBe(true)
    const back = renameAssets(after, renames.map(r => ({ account: r.account, from: r.to, to: r.from })))
    expect(back.snapshots).toEqual([legacy])
    expect({ ...after.meta, ...back.meta }).toEqual(data.meta)
    expect(back.tx).toEqual([{ id: 7, changes: { symbol: 'ABC', extId: 'opening:B|1:ABC' } }])
    expect(canUndoIds([legacy], renames)).toBe(false)
  })

  it('rachunek, który pod tym samym symbolem ma też papier w sztukach: ustawienia i operacje zostają przy papierze', () => {
    const both = state(B, [amount('ABC', 'ABC lokata')], state(B, [row({ symbol: 'ABC', quantity: 3, price: 100 })], undefined, '2026-11-01'))
    const d: AssetData = { snapshots: [both], tx: [tx[0]], meta: { reportCosts: { 'B|1§ABC': 250 } } }
    const ch = renameAssets(d, [{ account: 'B|1', from: 'ABC', to: '@ID1' }])
    expect(ch.snapshots[0].positions.map(p => p.symbol)).toEqual(['@ID1'])
    expect(ch.snapshots[0].previous!.positions.map(p => p.symbol)).toEqual(['ABC'])
    expect(ch.meta).toEqual({}); expect(ch.tx).toEqual([])
  })

  it('kopia danych: stan z identyfikatorem i stan ze starym symbolem przechodzą kontrolę wierszy', () => {
    const fresh = state(B, [amount('', 'Lokata')])
    for (const s of [legacy, fresh]) expect(checkRows({ app: 'portfel', version: 2, tx: [], accounts: [A, B], snapshots: [s], prices: [], settings: {} })).toEqual([])
  })
})

describe('#106 B: nadanie i cofnięcie w bazie', () => {
  const total = async () => { const m = await buildModel(); return Math.round(performance(m.engine, m.tx, m.holdings, m.fx, () => true, '2026-12-18T12:00:00Z', m.reports).endValue) }
  beforeEach(async () => {
    await Promise.all([db.tx.clear(), db.accounts.clear(), db.issues.clear(), db.snapshots.clear(), db.prices.clear(), db.raw.clear(), db.meta.clear()])
    await db.accounts.bulkPut([A, B])
    // A: 2 × ABC po 100 zł z operacji; B: stare aktywo kwotowe „ABC” 5 000 zł
    await db.tx.bulkAdd([{ account: 'A|1', date: '2026-12-01', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 200, source: 'manual' },
      { account: 'A|1', date: '2026-12-02', type: 'BUY', symbol: 'ABC', quantity: 2, price: 100, currency: 'PLN', fee: 0, amount: 0, source: 'manual' }])
    await db.prices.put({ symbol: 'ABC', price: 100, currency: 'PLN', asOf: '2026-12-17', source: 'ręcznie' })
    await db.snapshots.put(state(B, [amount('ABC', 'ABC')]))
    await setMeta('reportCosts', { 'B|1§ABC': 4500 })
  })

  it('przykład audytora: 5 200 zł przed zmianą, po zmianie i po cofnięciu; papier ABC na A cały czas po 100 zł', async () => {
    expect(await total()).toBe(5200)
    const items = await amountIdPreview()
    expect(items).toMatchObject([{ account: 'B|1', old: 'ABC', value: 5000 }])
    expect(await db.snapshots.get('B|1')).toMatchObject({ positions: [{ symbol: 'ABC' }] }) // podgląd niczego nie zapisuje
    expect(await applyAmountIds(items)).toBe(1)
    const id = items[0].id
    expect((await db.snapshots.get('B|1'))!.positions[0].symbol).toBe(id)
    expect(await getMeta('reportCosts', {})).toEqual({ [`B|1§${id}`]: 4500 })
    expect(await db.prices.get('ABC')).toMatchObject({ price: 100 })
    expect(await db.prices.get(id)).toMatchObject({ price: 5000, currency: 'PLN' })
    expect(await total()).toBe(5200)
    const m = await buildModel()
    expect(m.holdings.find(h => h.account === 'A|1' && h.symbol === 'ABC')!.value).toBe(200)
    expect(m.holdings.find(h => h.symbol === id)).toMatchObject({ account: 'B|1', value: 5000, cost: 4500 })
    expect(m.suspectPrices).toEqual([]); expect(await amountIdPreview()).toEqual([])
    expect(await applyAmountIds(items)).toBe(0) // drugi zapis tej samej listy nic nie zmienia

    expect(await undoAmountIds()).toBe(1)
    expect((await db.snapshots.get('B|1'))!.positions[0].symbol).toBe('ABC')
    expect(await getMeta('reportCosts', {})).toEqual({ 'B|1§ABC': 4500 })
    expect(await db.prices.get(id)).toBeUndefined(); expect(await getMeta('amountIdUndo', null)).toBeNull()
    expect(await total()).toBe(5200)
  })

  it('rachunek liczony z operacji (po bilansie otwarcia): nowe aktywo z identyfikatorem jest wyceniane swoją kwotą', async () => {
    const s = state(B, [amount('', 'Lokata', 3000)])
    await db.snapshots.put(s)
    for (const p of snapshotPrices(s)) await db.prices.put({ ...p, asOf: s.asOf, source: 'ręcznie' })
    await createOpening(['B|1'])
    expect((await db.tx.toArray()).filter(t => t.account === 'B|1').map(t => [t.symbol, t.quantity])).toEqual([[s.positions[0].symbol, 1]])
    expect(await total()).toBe(3200)
  })
})
