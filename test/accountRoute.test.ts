import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildManualReport, snapshotPrices } from '../src/core/manualReport'
import { openingChanges } from '../src/core/opening'
import type { Account } from '../src/core/types'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db, getMeta, setMeta } = await import('../src/db')
const { importFile, ImportNeedsAccount } = await import('../src/importer')
const { buildModel } = await import('../src/model')
const { performance } = await import('../src/core/performance')

// #71 etap C, przykład audytora (T02): ręcznie 9500 zł pozostałych aktywów + 5 szt. ABC po 100 zł = 10 000 zł; CSV innej instytucji z tym samym funduszem.
const A: Account = { key: 'Własny|A', broker: 'Własny', number: 'A', label: 'Mój rachunek', wrapper: 'Zwykły', manual: true, currency: 'PLN' }
const CSV = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n2026-01-01;Fundusz;B;DEPOSIT;;;;PLN;;500\n2026-01-01;Fundusz;B;BUY;ABC;5;100;PLN;0;\n'
const file = (name = 'fundusz.csv') => new File([CSV], name)
const total = async () => { const m = await buildModel(); return Math.round(performance(m.engine, m.tx, m.holdings, m.fx, () => true, '2026-01-02T12:00:00Z', m.reports).endValue) }

let rest = ''
beforeEach(async () => {
  await Promise.all([db.tx.clear(), db.accounts.clear(), db.issues.clear(), db.snapshots.clear(), db.prices.clear(), db.raw.clear(), db.meta.clear()])
  await db.accounts.put(A)
  const rows = [{ kind: 'amount' as const, symbol: '', name: 'Reszta', quantity: 1, price: 9500, currency: 'PLN', cost: null },
    { kind: 'units' as const, symbol: 'ABC', name: 'ABC', quantity: 5, price: 100, currency: 'PLN', cost: null }]
  const snap = buildManualReport(A, '2026-01-01', rows, null, undefined, '2026-01-02')
  rest = snap.positions[0].symbol // #106 B: aktywo kwotowe ma własny identyfikator, nie symbol z nazwy
  await db.snapshots.put(snap)
  await db.prices.bulkPut(snapshotPrices(snap).map(p => ({ ...p, asOf: '2026-01-01', source: 'ręcznie' }))) // tak jak formularz stanu: ABC 100 zł i kwota aktywa pod jego identyfikatorem
})

describe('#71 C: import proponuje dopisanie do rachunku dodanego ręcznie', () => {
  it('nowy rachunek w pliku + rachunek ręczny w aplikacji: import wstrzymany, nic nie zapisano', async () => {
    expect(await total()).toBe(10000)
    const e = await importFile(file()).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsAccount)
    expect(e.unknown).toMatchObject([{ key: 'Fundusz|B', rows: 2, symbols: ['ABC'] }])
    expect(e.manual).toMatchObject([{ key: A.key, stateAsOf: '2026-01-01', positions: 2, hasHistory: false }])
    expect(await db.tx.count()).toBe(0); expect(await db.accounts.count()).toBe(1)
  })

  it('„osobny rachunek”: 10 500 zł, ponowny import nie pyta i nic nie dubluje', async () => {
    expect(await importFile(file(), { accounts: { 'Fundusz|B': 'Fundusz|B' } })).toMatch(/2 nowych/)
    expect(await total()).toBe(10500)
    expect(await importFile(file())).toMatch(/0 nowych.*2 już było/)
    expect(await total()).toBe(10500); expect(await getMeta('accountAliases', {})).toEqual({})
  })

  it('„dopisz do ręcznego”: operacje na rachunku ręcznym, po bilansie otwarcia 5 sztuk i 10 000 zł; ponowny import bez pytania i bez zmian', async () => {
    expect(await importFile(file(), { accounts: { 'Fundusz|B': A.key } })).toMatch(/2 nowych.*dopisano do: Mój rachunek/)
    expect(await db.accounts.count()).toBe(1)
    expect((await db.tx.toArray()).every(t => t.account === A.key)).toBe(true)
    expect(await getMeta('accountAliases', {})).toEqual({ 'Fundusz|B': A.key })
    // do czasu bilansu otwarcia pozycje spoza pliku nie wchodzą do wartości (opisane na karcie wyboru)
    expect(await total()).toBe(500)
    // bilans otwarcia z banera uzgodnienia: dopisuje tylko to, czego nie ma w pliku (9500 zł), funduszu nie podwaja
    const ch = openingChanges((await db.snapshots.get(A.key))!, await db.tx.toArray(), true)
    expect(ch.add.map(t => [t.symbol, t.quantity])).toEqual([[rest, 1]])
    expect(rest).toMatch(/^@/)
    await db.tx.bulkAdd(ch.add)
    const m = await buildModel()
    expect(m.holdings.find(h => h.symbol === 'ABC')!.quantity).toBe(5)
    expect(await total()).toBe(10000)
    expect(await importFile(file('fundusz-ponownie.csv'))).toMatch(/0 nowych/)
    expect(await total()).toBe(10000)
  })

  it('bez rachunków ręcznych nic się nie zmienia: nowy rachunek powstaje bez pytania', async () => {
    await db.accounts.clear(); await db.snapshots.clear()
    expect(await importFile(file())).toMatch(/2 nowych/)
    expect((await db.accounts.toArray()).map(a => a.key)).toEqual(['Fundusz|B'])
  })

  it('zapamiętany cel w archiwum albo usunięty: wraca pytanie zamiast zapisu w ciemno', async () => {
    await setMeta('accountAliases', { 'Fundusz|B': 'Nie|ma' })
    expect(await importFile(file()).catch(x => x)).toBeInstanceOf(ImportNeedsAccount)
    await db.accounts.update(A.key, { archived: '2026-01-01' })
    await setMeta('accountAliases', { 'Fundusz|B': A.key })
    // #71 (weryfikacja 18.12): jedyny rachunek ręczny jest w archiwum – to utrata celu, nie pierwszy import; pytanie zamiast nowego rachunku
    const held = await importFile(file()).catch(x => x)
    expect(held).toBeInstanceOf(ImportNeedsAccount)
    expect(held.unknown[0].lost).toMatchObject({ key: A.key, archived: '2026-01-01' })
    expect(await db.tx.count()).toBe(0)
  })

  it('#71: ponowny import po archiwizacji celu nie liczy pliku drugi raz; przywrócenie celu i jawny osobny rachunek działają', async () => {
    expect(await importFile(file(), { accounts: { 'Fundusz|B': A.key } })).toMatch(/2 nowych/)
    await db.accounts.update(A.key, { archived: '2026-06-01' })
    const held = await importFile(file()).catch(x => x)
    expect(held).toBeInstanceOf(ImportNeedsAccount)
    expect(held.unknown[0].lost.ops).toBe(2)
    expect(await db.tx.count()).toBe(2)
    expect((await db.accounts.toArray()).map(a => a.key)).toEqual([A.key])
    // przywrócenie celu: plik znów trafia w to samo miejsce, bez pytania i bez nowych wpisów
    await db.accounts.update(A.key, { archived: undefined })
    expect(await importFile(file())).toMatch(/0 nowych/)
    // jawna decyzja „osobny rachunek” po utracie celu: zapis i zapamiętanie nowego wyboru
    await db.accounts.update(A.key, { archived: '2026-06-01' })
    expect(await importFile(file(), { accounts: { 'Fundusz|B': 'Fundusz|B' } })).toMatch(/2 nowych/)
    expect((await getMeta('accountAliases', {}) as any)['Fundusz|B']).toBe('Fundusz|B')
    expect(await importFile(file())).toMatch(/0 nowych/)
  })
})
