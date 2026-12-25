import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sheets } from './fixtures/xtbSample'
import { importSet } from './fixtures/importSet'

// @ts-ignore – zmienna środowiskowa Node
process.env.TZ = 'Europe/Warsaw'
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: any) => f.sheets }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {}, getDocument: ({ data }: { data: Uint8Array }) => ({ promise: Promise.resolve({ numPages: 1,
  getPage: async () => ({ getTextContent: async () => ({ items: new TextDecoder().decode(data).split('\n').map((str, i) => ({ str, transform: [1, 0, 0, 1, 0, 10_000 - 10 * i] })) }) }) }) }) }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db, exportAll, importAll } = await import('../src/db')
const { importFile, ImportBatch } = await import('../src/importer')
const TABLES = ['tx', 'raw', 'accounts', 'snapshots', 'prices', 'issues', 'valuations', 'meta'] as const
beforeEach(async () => { await Promise.all(TABLES.map(t => (db as any)[t].clear())) })

const csv = (name: string, year: string, rows: string[]) => {
  const body = `mBank S.A.\n\neMAKLER - Historia transakcji\n\n#Imię i nazwisko\nJan Testowy\n\n#Nr rachunku mBM\n11112222\n\n#Data od\n01.01.${year}\n#Data do\n31.12.${year}\n\nCzas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta\n${rows.join('\n')}\n`
  return { name, size: body.length, lastModified: 0, arrayBuffer: async () => new TextEncoder().encode(body).buffer } as unknown as File
}
const old = () => csv('h2024.csv', '2024', ['10.01.2024 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN'])
const recent = () => csv('h2025.csv', '2025', ['10.01.2025 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN'])
const report = () => db.snapshots.put({ account: 'mBank|11112222', broker: 'mBank', number: '11112222', asOf: '2025-12-31T12:00:00.000Z',
  positions: [{ symbol: 'ALFA', name: 'ALFA', quantity: 10, price: 60, currency: 'PLN', value: 600, valueCurrency: 'PLN', cost: null }] } as any)
const open = async () => (await db.issues.toArray()).filter(i => i.level === 'mismatch' && i.status === 'open')

describe('etap 1: kontrola mBank po całej paczce', () => {
  for (const [name, order] of [['od najstarszego', [old, recent]], ['od najnowszego', [recent, old]]] as const)
    it(`${name}: brak fałszywych różnic`, async () => {
      await report()
      const batch = new ImportBatch()
      for (const f of order) await importFile(f(), { batch })
      expect(await batch.finish()).toEqual(['mBank …2222: historia zgodna z raportem z 2025-12-31'])
      expect(await open()).toEqual([])
    })
  it('przerwana paczka kontroluje to, co się zapisało; pojedynczy plik – od razu', async () => {
    await report()
    const batch = new ImportBatch()
    await importFile(recent(), { batch })
    expect((await batch.finish())[0]).toContain('1 różnic')
    expect(await importFile(old())).toContain('nie sprawdzono')
  })
  it('sam starszy zakres to brak kontroli, nie zgodność', async () => {
    await report()
    const batch = new ImportBatch()
    await importFile(old(), { batch })
    expect(await batch.finish()).toEqual([])
  })
})

describe('etap 1: raport PDF w paczce', () => {
  const pdf = () => {
    const body = ['eMAKLER - Portfel', 'Nr rachunku BM - 11112222', 'Data - 31.12.2025', 'ALFA WWA-GPW 5 60,00 PLN 300,00 PLN'].join('\n')
    return { name: 'portfel.pdf', size: body.length, lastModified: 0, arrayBuffer: async () => new TextEncoder().encode(body).buffer } as unknown as File
  }
  const later = () => db.tx.add({ account: 'mBank|11112222', date: '2026-01-10T10:00:00.000Z', type: 'BUY', symbol: 'ALFA', quantity: 1, price: 50, currency: 'PLN', fee: 0, amount: -50, source: 'manual' } as any)
  const history = () => csv('h2025.csv', '2025', ['12.05.2025 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN'])

  it('raport i historia w jednej paczce: jeden komunikat o zgodności, żadnej różnicy po drodze', async () => {
    await later()
    const batch = new ImportBatch()
    await importFile(pdf(), { batch })
    expect(await db.issues.count()).toBe(0)
    await importFile(history(), { batch })
    expect(await batch.finish()).toEqual(['mBank …2222: historia zgodna z raportem z 2025-12-31'])
    expect(await db.issues.count()).toBe(0)
  })
  it('sam raport w paczce: kontrola, gdy zapisana historia sięga jego daty; bez niej brak kontroli', async () => {
    const empty = new ImportBatch()
    await importFile(pdf(), { batch: empty })
    expect(await empty.finish()).toEqual([])
    await later()
    const batch = new ImportBatch()
    await importFile(pdf(), { batch })
    expect((await batch.finish())[0]).toContain('1 różnic')
    expect((await open()).length).toBe(1)
  })
})

describe('etap 1: ISIN, komunikat XTB, schematy mapowania', () => {
  it('„wycena na dzień” nie gubi ISIN z raportu instrumentów – w obu kolejnościach', async () => {
    const [instr, wycena] = ['pko_instrumenty.pdf', 'pko_wycena.pdf'].map(n => importSet().find(f => f.name === n)!)
    for (const order of [[instr!, wycena!], [wycena!, instr!]]) {
      await db.snapshots.clear()
      for (const f of order) await importFile(f)
      expect((await db.snapshots.get('PKO|11223344'))!.positions[0]!.isin).toBe('IE0000000001')
    }
  })
  it('starszy plik XTB: „nie porównano”, bez słowa o niezgodności', async () => {
    const xtb = (s: any) => ({ name: 'PLN_11111111.xlsx', size: 1, lastModified: 0, sheets: s }) as unknown as File
    await importFile(xtb(sheets))
    const older = sheets.map(s => s.sheet !== 'Open Positions' ? s : { sheet: s.sheet, data: s.data.map(r => r[0] === 'Data as of report generated' ? [r[0], new Date('2026-12-01T16:00:00Z')] : r[1] === 'Firma A' ? [...r.slice(0, 5), 99, r[6]] : r) })
    const msg = await importFile(xtb(older))
    expect(msg).toContain('z obecnym stanem nie porównano')
    expect(msg).not.toContain('niezgodność')
  })
  const schema = { at: '2026-01-01T00:00:00.000Z', mapping: { sheet: '', header: 0, fields: {}, types: {}, dateOrder: 'ymd', decimal: ',', unsigned: false } }
  it('schematy wracają z kopii; uszkodzony odpada bez blokowania reszty', async () => {
    await db.meta.put({ key: 'manualMappings', value: { a: schema } })
    const copy: any = JSON.parse(JSON.stringify(await exportAll()))
    await db.meta.clear()
    copy.settings.manualMappings.zly = { at: 5 }
    await importAll(copy)
    expect((await db.meta.get('manualMappings'))!.value).toEqual({ a: schema })
  })
  it('schemat z wadliwym polem odpada przy przywracaniu, dobry zostaje', async () => {
    const good = { ...schema, mapping: { ...schema.mapping, fields: { data: { col: 0 }, typ: { value: 'BUY' } } } }
    await db.meta.put({ key: 'manualMappings', value: { dobry: good } })
    const copy: any = JSON.parse(JSON.stringify(await exportAll()))
    await db.meta.clear()
    for (const [name, typ] of [['napis', 'BUY'], ['pusty', null], ['ujemny', { col: -1 }], ['inny', {}], ['oba', { col: 2, value: 'PLN' }], ['obaLiczba', { col: 2, value: 123 }]] as const)
      copy.settings.manualMappings[name] = { ...good, mapping: { ...good.mapping, fields: { typ } } }
    await importAll(copy)
    expect((await db.meta.get('manualMappings'))!.value).toEqual({ dobry: good })
  })
  it('kopia bez schematów nie kasuje tych z urządzenia', async () => {
    const copy = JSON.parse(JSON.stringify(await exportAll()))
    await db.meta.put({ key: 'manualMappings', value: { a: schema } })
    await importAll(copy)
    expect((await db.meta.get('manualMappings'))!.value).toEqual({ a: schema })
  })
})
