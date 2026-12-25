/** Etap 5 przebudowy importu: spis walorów (ISIN, rynek, waluta notowania). Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Snapshot, Tx } from '../src/core/types'
import { confirm, instrumentFacts, keepImports, observations, validInstruments } from '../src/core/instruments'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
vi.stubGlobal('fetch', async () => { throw new Error('sieć wyłączona') })

const { db, getMeta, exportAll, importAll, dataPrint } = await import('../src/db')
const { importFile, ImportNeedsAccount } = await import('../src/importer')
const { importJournal, previewImportUndo, undoImport } = await import('../src/importJournal')
const { checkBackup, knownMetaKey } = await import('../src/core/backup')
const { readInstruments } = await import('../src/brokers/instruments')
const { commit } = await import('../src/brokers/commit')

const ISIN = 'PLABC0000018', OTHER = 'PLXYZ0000027'
const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin\n'
const buy = (day: number, isin = ISIN, symbol = 'ABC') => `2026-03-${String(day).padStart(2, '0')};X;1;BUY;${symbol};1;10;PLN;;;${isin}\n`
const csv = (text: string, name: string) => new File([H + text], name)
async function load(file: File): Promise<string> {
  try { return await importFile(file) }
  catch (e: any) {
    if (!(e instanceof ImportNeedsAccount)) throw e
    return importFile(file, { accounts: Object.fromEntries(e.unknown.map((u: any) => [u.key, u.key])), seen: e.seen, existed: e.existed })
  }
}
const id = async (file: string) => (await importJournal()).find(e => e.file === file)!.id
const undo = async (file: string) => { const i = await id(file); const p = (await previewImportUndo(i))!; await undoImport(i, p.print); return p }
/** Raport rachunku przez wspólny zapis, jak z modułu domu. */
const apply = (s: Snapshot, name: string) => commit({ broker: s.broker, routing: 'file', idsFrom: 'broker', accounts: [{ broker: s.broker, number: s.number }], rows: [], ids: () => [], snapshot: s, message: () => '' },
  { file: new File([name], name) } as any, name)
const registry = () => getMeta<Record<string, any[]>>('instruments', {})
/** Spis bez losowych identyfikatorów. */
const shape = async () => Object.fromEntries(Object.entries(await registry()).map(([s, l]) => [s, l.map(f => ({ ...f, imports: f.imports.length }))]))

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

const snap = (over: Partial<Snapshot['positions'][number]> = {}, asOf = '2026-01-31T12:00:00.000Z'): Snapshot => ({
  account: 'Dom|1', broker: 'Dom', number: '1', asOf,
  positions: [{ symbol: 'ABC', name: 'ABC', quantity: 1, price: 1, currency: 'PLN', value: 1, valueCurrency: 'PLN', cost: null, ...over }],
})

describe('fakty z pliku', () => {
  it('ISIN tylko o poprawnej budowie; pusty i błędny pomijane', () => {
    const rows = ['', 'ABC', 'PL123', 'PLABC000001X', ` ${ISIN.toLowerCase()} `].map((isin, i) => ({ broker: 'X', tx: { symbol: 'ABC', isin, date: `2026-01-0${i + 1}`, source: 'xtb' as const } }))
    expect(observations(rows)).toEqual([{ symbol: 'ABC', field: 'isin', value: ISIN, broker: 'X', from: 'operacja', day: '2026-01-05' }])
  })
  it('waluta z raportu tylko wtedy, gdy to waluta notowania: raport w walucie rachunku bez ISIN i rynku jej nie podaje', () => {
    expect(observations([], snap({ currency: 'USD', valueCurrency: 'USD' }))).toEqual([])
    expect(observations([], snap({ currency: 'EUR' })).map(o => [o.field, o.value])).toEqual([['currency', 'EUR']])
    expect(observations([], snap({ isin: ISIN, exchange: 'GPW' })).map(o => o.field).sort()).toEqual(['currency', 'exchange', 'isin'])
  })
  it('sprzeczne wartości zostają obok siebie; spis nie zależy od kolejności; fakt bez potwierdzeń znika', () => {
    const a = observations([{ broker: 'X', tx: { symbol: 'ABC', isin: ISIN, date: '2026-01-02', source: 'xtb' } }])
    const b = observations([{ broker: 'X', tx: { symbol: 'ABC', isin: OTHER, date: '2026-01-02', source: 'xtb' } }])
    const ab = confirm(confirm({}, a, 'i1'), b, 'i2'), ba = confirm(confirm({}, b, 'i2'), a, 'i1')
    expect(ab).toEqual(ba)
    expect(ab.ABC!.map(f => f.value)).toEqual([ISIN, OTHER])
    expect(keepImports(ab, x => x !== 'i2').ABC!.map(f => f.value)).toEqual([ISIN])
    expect(keepImports(ab, () => false)).toEqual({})
    expect(validInstruments(ab)).toBe(true)
    expect(validInstruments({ ABC: [{ ...ab.ABC![0], value: 'zły' }] })).toBe(false)
  })
  it('odczyt łączy spis z zapisanymi operacjami i raportami', () => {
    const facts = instrumentFacts({}, [{ account: 'X|1', symbol: 'ABC', isin: ISIN, date: '2026-01-02T10:00:00Z', source: 'csv' } as Tx], [snap({ exchange: 'GPW' })])
    expect(facts.ABC!.map(f => [f.field, f.from, f.imports])).toEqual([['currency', 'raport', []], ['exchange', 'raport', []], ['isin', 'operacja', []]])
  })
})

describe('spis przy imporcie i cofnięciu', () => {
  it('import zapisuje fakt z importem z dziennika; ponowny import niczego nie zmienia; nazwa pliku nie trafia do spisu', async () => {
    await load(csv(buy(2), 'a-123456.csv'))
    expect(await registry()).toEqual({ ABC: [{ field: 'isin', value: ISIN, broker: 'X', from: 'operacja', day: '2026-03-02', imports: [await id('a-123456.csv')] }] })
    expect(JSON.stringify(await registry())).not.toContain('123456.csv')
    const before = (await dataPrint()).digest
    await load(csv(buy(2), 'a-123456.csv'))
    expect((await dataPrint()).digest).toBe(before)
    expect((await importJournal()).length).toBe(1)
  })

  it('cofnięcie przywraca spis sprzed importu, także gdy fakt potwierdzały dwa pliki', async () => {
    await load(csv(buy(2), 'a.csv'))
    const one = await registry()
    await load(csv(buy(2) + buy(1, OTHER, 'XYZ'), 'b.csv'))
    expect((await registry()).ABC![0].imports.length).toBe(2)
    const p = await undo('b.csv')
    expect(p.restore.join()).toContain('zapamiętane z tego pliku: 1')
    expect(await registry()).toEqual(one)
    await undo('a.csv')
    expect(await db.meta.get('instruments')).toBeUndefined()
  })

  it('cofnięcie importu, który wniósł potwierdzenie jako pierwszy, zostawia fakt potwierdzony przez drugi', async () => {
    await load(csv(buy(2), 'a.csv'))
    await load(csv(buy(2) + buy(3, '', 'XYZ'), 'b.csv'))
    await undo('a.csv')
    expect((await registry()).ABC![0].imports).toEqual([await id('b.csv')])
  })

  it('błędny ISIN z pliku znika po cofnięciu importu', async () => {
    await load(csv(buy(2), 'a.csv'))
    await load(csv(buy(3, OTHER), 'zle.csv'))
    expect((await registry()).ABC!.map(f => f.value)).toEqual([ISIN, OTHER])
    await undo('zle.csv')
    expect((await registry()).ABC!.map(f => f.value)).toEqual([ISIN])
  })

  it('spis jest taki sam niezależnie od kolejności plików', async () => {
    const files = () => [csv(buy(2) + buy(5), 'a.csv'), csv(buy(3, OTHER), 'b.csv')]
    for (const f of files()) await load(f)
    const forward = await shape()
    await Promise.all(db.tables.map(t => t.clear()))
    for (const f of files().reverse()) await load(f)
    expect(await shape()).toEqual(forward)
  })

  it('ponowny import pliku sprzed spisu wnosi fakt, powstaje pozycja dziennika i da się ją cofnąć', async () => {
    await load(csv(buy(2), 'a.csv'))
    await db.meta.delete('instruments')
    await load(csv(buy(2), 'a.csv'))
    expect((await importJournal()).length).toBe(2)
    expect((await registry()).ABC![0].imports.length).toBe(1)
    const latest = (await importJournal())[0]!
    await undoImport(latest.id, (await previewImportUndo(latest.id))!.print)
    expect(await db.meta.get('instruments')).toBeUndefined()
    expect(await db.tx.count()).toBe(1)
  })
})

describe('spis w kopii zapasowej', () => {
  const clear = () => Promise.all(db.tables.map(t => t.clear()))

  it('jest osobną, sprawdzaną sekcją i wraca po przywróceniu', async () => {
    await load(csv(buy(2), 'a.csv'))
    const reg = await registry(), copy = JSON.parse(JSON.stringify(await exportAll()))
    expect(knownMetaKey('instruments')).toBe(true)
    expect(copy.instruments).toEqual(reg)
    expect(copy.settings.instruments).toBeUndefined()
    await clear()
    await importAll(copy)
    expect(await registry()).toEqual(reg)
    expect(() => checkBackup({ ...copy, instruments: { ABC: 'zły' } })).toThrow(/spis walorów/)
  })

  it('kopia bez spisu się wczytuje; potwierdzenia nieistniejących danych nie zostają', async () => {
    await load(csv(buy(2), 'a.csv'))
    const { instruments: _i, ...old } = JSON.parse(JSON.stringify(await exportAll()))
    await load(csv(buy(3, OTHER, 'XYZ'), 'b.csv'))
    await importAll(old)
    expect(Object.keys(await registry())).toEqual(['ABC'])
    await clear()
    await importAll(old)
    expect(await db.meta.get('instruments')).toBeUndefined()
  })

  it('kopia bez dziennika nie zostawia potwierdzeń importów, na które nie wskazują jej operacje', async () => {
    await load(csv(buy(2), 'a.csv'))
    const copy = JSON.parse(JSON.stringify(await exportAll()))
    delete copy.importJournal
    copy.instruments.ABC[0].imports.push('i9-obcy')
    await clear()
    await importAll(copy)
    expect((await registry()).ABC![0].imports.length).toBe(1)
  })
})

describe('uwagi z recenzji', () => {
  it('dzień faktu z operacji liczony w czasie polskim: mBank i CSV po północy to już nowy rok, XTB bez przesunięcia', () => {
    const tx = (source: Tx['source']) => ({ account: 'X|1', symbol: 'ABC', isin: ISIN, date: '2025-12-31T23:30:00.000Z', source }) as Tx
    for (const [source, day] of [['csv', '2026-01-01'], ['mbank', '2026-01-01'], ['xtb', '2025-12-31']] as const) {
      expect(observations([{ broker: 'X', tx: tx(source) }])[0]!.day).toBe(day)
      expect(instrumentFacts({}, [tx(source)], []).ABC![0]!.day).toBe(day)
    }
  })

  it('zapis importu CSV tuż po północy daje ten sam dzień', async () => {
    await load(csv(`2026-01-01 00:30;X;1;BUY;ABC;1;10;PLN;;;${ISIN}\n`, 'a.csv'))
    expect((await registry()).ABC![0].day).toBe('2026-01-01')
    expect((await readInstruments()).ABC!.map(f => f.day)).toEqual(['2026-01-01'])
  })

  it.each([[false, undefined], [true, ISIN]])('ISIN przeniesiony z raportu A do B znika po cofnięciu A (B podaje sam: %s)', async (own, left) => {
    const a = snap({ isin: ISIN }, '2026-03-01T12:00:00.000Z'), b = snap(own ? { isin: ISIN } : {}, '2026-03-02T12:00:00.000Z')
    await apply(a, 'a.txt'); await apply(b, 'b.txt')
    expect((await db.snapshots.get('Dom|1'))!.positions[0]!.isin).toBe(ISIN)
    await undo('a.txt')
    expect(Object.values(await registry()).flat().find(f => f.field === 'isin')?.value).toBe(left)
    expect((await readInstruments()).ABC?.find(f => f.field === 'isin')?.value).toBe(left)
  })
})
