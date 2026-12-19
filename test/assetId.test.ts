import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildManualReport, snapshotPrices, type ManualRow } from '../src/core/manualReport'
import { canUndoIds, isAssetId, legacyAmountAssets, misplacedOps, newAssetId, renameAssets, restoreOps, setAssetNames, symLabel, type AssetData } from '../src/core/assetId'
import { classify } from '../src/core/classify'
import { checkRows } from '../src/core/backup'
import type { Account, Tx } from '../src/core/types'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db, getMeta, setMeta } = await import('../src/db')
const { buildModel, amountIdPreview, applyAmountIds, undoAmountIds, createOpening, syncOpenings, misplacedAmountOps, restoreMisplaced } = await import('../src/model')
const { exportAll } = await import('../src/db')
const { importFile } = await import('../src/importer')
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
    expect(items[0].moves).toEqual(['koszt zakupu', 'data zakupu', 'klasyfikacja (kopia)', 'wpis bilansu otwarcia'])
    expect(items.map(i => i.kept)).toEqual([[], []])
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
    expect(legacyAmountAssets(d, () => '@ID1')[0]).toMatchObject({ moves: [], kept: [{ id: 7, source: 'opening' }] })
  })

  it('kopia danych: stan z identyfikatorem i stan ze starym symbolem przechodzą kontrolę wierszy', () => {
    const fresh = state(B, [amount('', 'Lokata')])
    for (const s of [legacy, fresh]) expect(checkRows({ app: 'portfel', version: 2, tx: [], accounts: [A, B], snapshots: [s], prices: [], settings: {} })).toEqual([])
  })
})

// Weryfikacja audytora w #106 (18.12): papier o tym samym symbolu istnieje tylko w historii operacji rachunku, nie w stanie ręcznym.
describe('#106 B: operacje papieru pod symbolem aktywa kwotowego zostają przy papierze', () => {
  const snap = state(B, [amount('ABC', 'ABC')], undefined, '2026-01-01')
  const opening: Tx = { id: 1, account: 'B|1', date: '2026-01-01', type: 'BUY', symbol: 'ABC', quantity: 1, price: 5000, currency: 'PLN', fee: 0, amount: 0, source: 'opening', extId: 'opening:B|1:ABC' }
  const buy: Tx = { id: 17, account: 'B|1', date: '2026-01-02', type: 'BUY', symbol: 'ABC', isin: 'PLABC0000017', quantity: 2, price: 100, currency: 'PLN', fee: 0, amount: 0, source: 'csv', extId: 'csv:1' }
  const sell: Tx = { ...buy, id: 18, date: '2026-01-05', type: 'SELL', extId: 'csv:2' }
  const meta = { reportCosts: { 'B|1§ABC': 180 }, accountPrices: { 'B|1§ABC': { price: 100 } } }
  const R = [{ account: 'B|1', from: 'ABC', to: '@ABC123' }]
  const d = (tx: Tx[], snapshots = [snap]): AssetData => ({ snapshots, tx, meta })
  const after = (data: AssetData, ch: ReturnType<typeof renameAssets>): AssetData => ({ snapshots: ch.snapshots, tx: data.tx.map(t => ({ ...t, ...ch.tx.find(c => c.id === t.id)?.changes })), meta: { ...data.meta, ...ch.meta } })

  it('1. tylko zakup z CSV z ISIN: zakup zachowuje symbol, ustawienia rachunku zostają, podgląd wymienia operację', () => {
    const ch = renameAssets(d([buy]), R)
    expect(ch.tx).toEqual([]); expect(ch.meta).toEqual({})
    expect(ch.snapshots[0].positions[0].symbol).toBe('@ABC123')
    expect(ch.done).toEqual([{ ...R[0], tx: [] }])
    const item = legacyAmountAssets(d([buy]), () => '@ABC123')[0]
    expect(item.moves).toEqual([])
    expect(item.kept).toEqual([{ id: 17, date: '2026-01-02', type: 'BUY', isin: 'PLABC0000017', source: 'csv', quantity: 2 }])
  })

  it('2. tylko bilans otwarcia aktywa: bilans i ustawienia idą za aktywem', () => {
    const ch = renameAssets(d([opening]), R)
    expect(ch.tx).toEqual([{ id: 1, changes: { symbol: '@ABC123', extId: 'opening:B|1:@ABC123' } }])
    expect(ch.meta).toEqual({ reportCosts: { 'B|1§@ABC123': 180 }, accountPrices: { 'B|1§@ABC123': { price: 100 } } })
    expect(ch.done).toEqual([{ ...R[0], tx: [1] }])
    expect(legacyAmountAssets(d([opening]), () => '@ABC123')[0]).toMatchObject({ moves: ['koszt zakupu', 'cena przypisana do rachunku', 'wpis bilansu otwarcia'], kept: [] })
  })

  it('3. bilans, zakup i sprzedaż z ISIN: przechodzi tylko bilans; zakup, sprzedaż i ustawienia zostają', () => {
    const data = d([opening, buy, sell]), ch = renameAssets(data, R)
    expect(ch.tx).toEqual([{ id: 1, changes: { symbol: '@ABC123', extId: 'opening:B|1:@ABC123' } }])
    expect(ch.meta).toEqual({})
    expect(legacyAmountAssets(data, () => '@ABC123')[0]).toMatchObject({ moves: ['wpis bilansu otwarcia'], kept: [{ id: 17 }, { id: 18 }] })
    // cofnięcie: wraca tylko to, co przeszło; operacja dopisana pod identyfikator po nadaniu nie jest ruszana
    const later: Tx = { ...buy, id: 30, symbol: '@ABC123', isin: undefined, source: 'manual', extId: undefined }
    const mid = after(data, ch); mid.tx.push(later)
    const back = renameAssets(mid, ch.done.map(r => ({ ...r, from: r.to, to: r.from })))
    expect(back.tx).toEqual([{ id: 1, changes: { symbol: 'ABC', extId: 'opening:B|1:ABC' } }])
    expect(back.snapshots).toEqual([snap]); expect({ ...mid.meta, ...back.meta }).toEqual(meta)
  })

  it('4. kontrola: papier ABC także w stanie ręcznym – nic poza wpisem aktywa w stanie się nie zmienia', () => {
    const both = state(B, [amount('ABC', 'ABC'), row({ symbol: 'ABC2', quantity: 1 })], state(B, [row({ symbol: 'ABC', quantity: 2, price: 100 })], undefined, '2025-12-01'), '2026-01-01')
    const ch = renameAssets(d([opening, buy], [both]), R)
    expect(ch.tx).toEqual([]); expect(ch.meta).toEqual({})
  })

  it('operacja ręczna bez ISIN (np. dywidenda) też zostaje pod starym symbolem', () => {
    const div: Tx = { id: 40, account: 'B|1', date: '2026-02-01', type: 'DIVIDEND', symbol: 'ABC', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 12, source: 'manual' }
    const ch = renameAssets(d([opening, div]), R)
    expect(ch.tx.map(t => t.id)).toEqual([1]); expect(ch.meta).toEqual({})
  })

  it('historia papieru zaczyna się od sprzedaży bez zakupu: wspólny wpis bilansu zostaje przy papierze', () => {
    const data = d([{ ...opening, quantity: 3 }, { ...sell, date: '2026-01-01T08:00:00Z' }])
    const ch = renameAssets(data, R)
    expect(ch.tx).toEqual([]); expect(ch.meta).toEqual({})
    expect(legacyAmountAssets(data, () => '@ABC123')[0].kept.map(o => o.id)).toEqual([1, 18])
  })

  it('nadanie sprzed poprawki (bez listy operacji): cofnięcie zabiera spod identyfikatora wszystko, także przepisany papier', () => {
    const wrong = d([{ ...opening, symbol: '@ABC123', extId: 'opening:B|1:@ABC123' }, { ...buy, symbol: '@ABC123' }], [{ ...snap, positions: snap.positions.map(p => ({ ...p, symbol: '@ABC123' })) }])
    const back = renameAssets(wrong, [{ account: 'B|1', from: '@ABC123', to: 'ABC' }])
    expect(back.tx).toEqual([{ id: 1, changes: { symbol: 'ABC', extId: 'opening:B|1:ABC' } }, { id: 17, changes: { symbol: 'ABC' } }])
  })

  it('kontrola wykonanych nadań: operacje z ISIN albo z importu pod identyfikatorem; przywrócenie zmienia tylko je', () => {
    const tx: Tx[] = [{ ...opening, symbol: '@ABC123', extId: 'opening:B|1:@ABC123' }, { ...buy, symbol: '@ABC123' }, { ...sell, symbol: '@ABC123', isin: undefined },
      { ...buy, id: 50, symbol: '@ABC123', isin: undefined, source: 'manual' }, { ...buy, id: 51, account: 'A|1', symbol: 'ABC' }]
    expect(misplacedOps(tx, [{ account: 'B|1', from: 'ABC', to: '@ABC123' }])).toEqual([{ account: 'B|1', id: '@ABC123', symbol: 'ABC', ops: [expect.objectContaining({ id: 17, isin: 'PLABC0000017' }), expect.objectContaining({ id: 18, source: 'csv' })] }])
    expect(misplacedOps(tx, [])[0].symbol).toBeUndefined()
    expect(restoreOps(tx, { account: 'B|1', id: '@ABC123' }, ' abc ')).toEqual([{ id: 17, changes: { symbol: 'ABC' } }, { id: 18, changes: { symbol: 'ABC' } }])
    expect(restoreOps(tx, { account: 'B|1', id: '@ABC123' }, '@X')).toEqual([]); expect(restoreOps(tx, { account: 'B|1', id: '@ABC123' }, ' ')).toEqual([])
    expect(misplacedOps([opening, buy], [])).toEqual([])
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

  // Weryfikacja audytora w #106: rachunek B ma aktywo kwotowe ABC z bilansem otwarcia oraz zakup i sprzedaż papieru ABC z pliku CSV (z ISIN).
  it('nadanie → ponowny import tego samego CSV → cofnięcie: papier zachowuje symbol, ISIN, wycenę i partie; eksport bez różnic', async () => {
    const file = () => new File(['data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin;nazwa;notatka\n' +
      '2026-12-11;B;1;WPLATA;;;;PLN;;300;;;\n2026-12-12;B;1;KUPNO;ABC;3;100;PLN;0;;PLABC0000017;ABC SA;\n2026-12-14;B;1;SPRZEDAZ;ABC;1;110;PLN;0;;PLABC0000017;ABC SA;\n'], 'b.csv')
    await db.snapshots.put(state(B, [amount('ABC', 'ABC')]))
    await createOpening(['B|1'])
    expect(await importFile(file())).toMatch(/3 nowych/)
    await syncOpenings()
    const paper = async () => { const m = await buildModel(); const h = m.holdings.filter(x => x.account === 'B|1').map(x => [x.symbol, x.quantity, Math.round(x.value ?? 0)]); return { h, tx: (await db.tx.toArray()).filter(t => t.isin).map(t => [t.symbol, t.isin, t.type, t.quantity]) } }
    const dump = async () => { const e = await exportAll() as any; delete e.exported; delete e.exportedAt; return JSON.parse(JSON.stringify(e)) }
    const before = await dump(), paperBefore = await paper()
    expect(paperBefore.tx).toEqual([['ABC', 'PLABC0000017', 'BUY', 3], ['ABC', 'PLABC0000017', 'SELL', 1]])

    const items = await amountIdPreview()
    expect(items[0].kept.map(o => [o.type, o.isin, o.source])).toEqual([['BUY', 'PLABC0000017', 'csv'], ['SELL', 'PLABC0000017', 'csv']])
    expect(await applyAmountIds(items)).toBe(1)
    const id = items[0].id
    await syncOpenings()
    expect((await paper()).tx).toEqual(paperBefore.tx)
    expect(await getMeta('reportCosts', {})).toEqual({ 'B|1§ABC': 4500 }) // ustawienie zostaje przy papierze
    expect((await db.tx.toArray()).filter(t => t.symbol === id).map(t => [t.source, t.extId])).toEqual([['opening', `opening:B|1:${id}`]])
    expect(await getMeta<any[]>('amountIdUndo', [])).toMatchObject([{ account: 'B|1', from: 'ABC', to: id, tx: [expect.any(Number)] }])
    expect(await misplacedAmountOps()).toEqual([])

    expect(await importFile(file())).toMatch(/0 nowych.*3 już było/)
    await syncOpenings()
    expect((await paper()).tx).toEqual(paperBefore.tx)

    expect(await undoAmountIds()).toBe(1)
    await syncOpenings()
    expect(await paper()).toEqual(paperBefore)
    expect(await dump()).toEqual(before)
  })

  it('dane po nadaniu starszą wersją: kontrola wskazuje przepisany zakup, przywrócenie symbolu naprawia tylko jego', async () => {
    const id = '@ABC123'
    await db.snapshots.put({ ...state(B, [amount('ABC', 'ABC')]), positions: state(B, [amount('ABC', 'ABC')]).positions.map(p => ({ ...p, symbol: id })) })
    await db.tx.bulkAdd([{ account: 'B|1', date: '2026-12-10', type: 'BUY', symbol: id, quantity: 1, price: 5000, currency: 'PLN', fee: 0, amount: 0, source: 'opening', extId: `opening:B|1:${id}` },
      { account: 'B|1', date: '2026-12-12', type: 'BUY', symbol: id, isin: 'PLABC0000017', quantity: 2, price: 100, currency: 'PLN', fee: 0, amount: 0, source: 'csv', extId: 'csv:x' }])
    await setMeta('amountIdUndo', [{ account: 'B|1', from: 'ABC', to: id }])
    const found = await misplacedAmountOps()
    expect(found).toMatchObject([{ account: 'B|1', id, symbol: 'ABC', ops: [{ isin: 'PLABC0000017', source: 'csv' }] }])
    expect(await restoreMisplaced(found[0], 'ABC')).toBe(1)
    expect((await db.tx.toArray()).filter(t => t.account === 'B|1').map(t => t.symbol)).toEqual([id, 'ABC'])
    expect(await misplacedAmountOps()).toEqual([])
  })
})
