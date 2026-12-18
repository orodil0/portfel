import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Sheet } from '../src/core/parsers/xtb'
import { open, sheets } from './fixtures/xtbSample'

// Odczyt xlsx i pdf.js zastępujemy – testujemy zapis importu na prawdziwym Dexie (fake-indexeddb). Dane fikcyjne.
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: { sheets: Sheet[] }) => f.sheets }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db, importAll, exportAll } = await import('../src/db')
const { importFile, ImportNeedsDecision, ImportNeedsAccount } = await import('../src/importer')
const { applyTxEdits } = await import('../src/model')
const { checkBackup } = await import('../src/core/backup')

const file = (s: Sheet[], name = 'PLN_11111111.xlsx') => ({ name, size: 1, lastModified: 0, sheets: s }) as unknown as File
const csv = (text: string, name = 'a.csv') => ({ name, size: text.length, lastModified: 0, arrayBuffer: async () => new TextEncoder().encode(text).buffer }) as unknown as File
const ACC = 'XTB|11111111'
const legacy = (date: string, type: string, quantity: number, amount = 0) => ({ account: ACC, date, type, symbol: type === 'BUY' || type === 'SELL' ? 'AAA.PL' : undefined, quantity, price: quantity ? 251 : 0, currency: 'PLN', fee: 0, amount, source: 'xtb' as const, extId: `xtb:XTB|11111111:${date}:${type}:${quantity}` })
const TABLES = ['tx', 'raw', 'accounts', 'snapshots', 'prices', 'issues', 'valuations', 'meta'] as const
/** Pełny stan bazy – do porównania „przed” i „po” nieudanej próbie. */
const dump = async () => JSON.stringify(Object.fromEntries(await Promise.all(TABLES.map(async t => [t, await (db as any)[t].toArray()]))))

async function seedLegacy() {
  await db.accounts.put({ key: ACC, broker: 'XTB', number: '11111111', label: 'XTB PLN', wrapper: 'Zwykły' } as any)
  await db.tx.bulkAdd([legacy('2026-01-05T10:00:00', 'BUY', 20), legacy('2026-02-01T10:00:00', 'SELL', 7), legacy('2026-02-10T10:00:00', 'DEPOSIT', 0, 100), legacy('2026-02-11T10:00:00', 'WITHDRAWAL', 0, -100)] as any)
  await db.raw.put({ key: 'r1', account: ACC, kind: 'closed', asOf: '2026-12-01', data: {} as any })
}

beforeEach(async () => { await Promise.all(TABLES.map(t => (db as any)[t].clear())) })
afterEach(() => vi.restoreAllMocks())

describe('audyt #8: wymiana historii XTB jest jednym zatwierdzeniem', () => {
  const phases: [string, () => any][] = [
    ['zapis raportu', () => vi.spyOn(db.snapshots, 'put').mockRejectedValueOnce(new Error('awaria zapisu'))],
    ['zapis ceny', () => vi.spyOn(db.prices, 'put').mockRejectedValueOnce(new Error('awaria zapisu'))],
    ['rejestr różnic', () => vi.spyOn(db.issues, 'where').mockImplementationOnce(() => { throw new Error('awaria zapisu') })],
  ]
  for (const [name, spy] of phases) it(`wyjątek w fazie „${name}” po zgodzie niczego nie zmienia`, async () => {
    await seedLegacy()
    const held = await importFile(file(sheets)).catch(x => x)
    expect(held).toBeInstanceOf(ImportNeedsDecision)
    const before = await dump()
    const s = spy()
    const e = await importFile(file(sheets), { force: held.consent }).catch(x => x)
    expect(s).toHaveBeenCalled()
    expect(String(e.message)).toMatch(/awaria zapisu/)
    expect(await dump()).toBe(before)
    // ta sama zgoda działa po ustaniu awarii – dane się nie zmieniły
    await importFile(file(sheets), { force: held.consent })
    expect((await db.tx.toArray()).every(t => t.extId!.startsWith('xtb:11111111:'))).toBe(true)
  })

  it('zwykły import bez wymuszania: wyjątek przy zapisie raportu nie zostawia operacji ani rachunku', async () => {
    const before = await dump()
    vi.spyOn(db.snapshots, 'put').mockRejectedValueOnce(new Error('awaria zapisu'))
    await expect(importFile(file(sheets))).rejects.toThrow(/awaria zapisu/)
    expect(await dump()).toBe(before)
  })
})

describe('audyt #50: zgoda obejmuje treść usuwanych wpisów', () => {
  it('zmiana kwoty pod tym samym identyfikatorem odnawia ostrzeżenie', async () => {
    await seedLegacy()
    const held = await importFile(file(sheets)).catch(x => x)
    const dep = (await db.tx.toArray()).find(t => t.type === 'DEPOSIT')!
    await db.tx.update(dep.id!, { amount: 9000 })
    const before = await dump()
    const again = await importFile(file(sheets), { force: held.consent }).catch(x => x)
    expect(again).toBeInstanceOf(ImportNeedsDecision)
    expect(again.risk.reasons[0]).toMatch(/zmieniły się od chwili wyświetlenia ostrzeżenia/)
    expect(await dump()).toBe(before)
  })
  it('zmiana treści wiersza źródłowego przy tej samej liczbie wierszy też odnawia ostrzeżenie', async () => {
    await seedLegacy()
    const held = await importFile(file(sheets)).catch(x => x)
    await db.raw.put({ key: 'r1', account: ACC, kind: 'closed', asOf: '2026-12-02', data: {} as any })
    expect(await importFile(file(sheets), { force: held.consent }).catch(x => x)).toBeInstanceOf(ImportNeedsDecision)
  })
  it('bez zmian zgoda nadal działa', async () => {
    await seedLegacy()
    const held = await importFile(file(sheets)).catch(x => x)
    expect(await importFile(file(sheets), { force: held.consent })).toMatch(/zastąpiono 4 operacji/)
  })
})

describe('audyt #72: wybór rachunku z pliku CSV zapisuje się razem z operacjami', () => {
  it('błąd zapisu powiązania nie zostawia operacji', async () => {
    await db.accounts.put({ key: 'Dom|r1', broker: 'Dom', number: 'r1', label: 'Ręczny', wrapper: 'Zwykły', manual: true } as any)
    const text = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n2026-03-01;D;a;DEPOSIT;;;;PLN;;200\n'
    const held = await importFile(csv(text)).catch(x => x)
    expect(held).toBeInstanceOf(ImportNeedsAccount)
    const before = await dump()
    vi.spyOn(db.meta, 'put').mockRejectedValueOnce(new Error('awaria powiązania'))
    await expect(importFile(csv(text), { accounts: { 'D|a': 'Dom|r1' } })).rejects.toThrow(/awaria powiązania/)
    expect(await dump()).toBe(before)
  })
})

describe('audyt #20: korekta wpisu w kopii nie może zatrzymać przeliczenia', () => {
  const good = (edits: unknown) => ({ app: 'portfel', version: 2, exportedAt: '2026-12-18T10:00:00Z',
    accounts: [{ key: 'XTB|demo', broker: 'XTB', number: 'demo', label: 'XTB', wrapper: 'Zwykły' }],
    tx: [{ id: 1, account: 'XTB|demo', date: '2026-01-02T10:00:00Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 300, source: 'xtb', extId: 'xtb:demo:1' }],
    settings: { txEdits: edits } })

  it('data null w korekcie: kopia odrzucona ze wskazaniem wpisu i pola, baza bez zmian', async () => {
    await db.accounts.put({ key: 'M|1', broker: 'M', number: '1', label: 'M', wrapper: 'Zwykły' } as any)
    await db.tx.add({ account: 'M|1', date: '2026-01-01T10:00:00Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 900, source: 'manual' } as any)
    const before = JSON.stringify({ ...(await exportAll()), exportedAt: '' })
    await expect(importAll(good({ 'xtb:demo:1': { date: null } }))).rejects.toThrow(/korekta wpisu xtb:demo:1: błędna wartość pola date/)
    expect(JSON.stringify({ ...(await exportAll()), exportedAt: '' })).toBe(before)
  })
  it('niedozwolone pole i wynik złączenia sprzeczny z typem operacji są odrzucane', () => {
    expect(() => checkBackup(good({ 'xtb:demo:1': { type: 'BUY' } }))).toThrow(/niedozwolone pole type/)
    expect(() => checkBackup(good({ 'xtb:demo:1': { amount: Number.NaN } }))).toThrow(/błędna wartość pola amount/)
  })
  it('poprawna korekta i korekta bez wpisu w kopii (osierocona) przechodzą', () => {
    expect(checkBackup(good({ 'xtb:demo:1': { amount: 350, note: 'poprawka' }, 'xtb:demo:99': { amount: 5 } })).settings).toBeTruthy()
  })
  it('model pomija błędne pole korekty zapisanej wcześniej – reszta korekty działa', () => {
    const t = { id: 1, account: 'a', date: '2026-01-02T10:00:00Z', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 300, source: 'xtb', extId: 'x' } as any
    const [r] = applyTxEdits([t], { x: { date: null, amount: 350 } as any })
    expect(r.date).toBe('2026-01-02T10:00:00Z')
    expect(r.amount).toBe(350)
  })
})

describe('audyt #53: starszy raport nie zamyka obecnej rozbieżności', () => {
  const d = (s: string) => new Date(s + 'Z')
  /** Plik z innym wolumenem w raporcie i inną datą raportu; historia operacji bez zmian. */
  const variant = (volume: number, asOf: string): Sheet[] => {
    const o = open.map(r => [...r])
    o[2] = ['Data as of report generated', d(asOf)]
    o[7] = ['My Trades', 'Firma A', 'AAA.PL', 'STOCK', '', volume, 3000]
    return [{ sheet: 'Closed Positions', data: [] }, sheets[1], { sheet: 'Open Positions', data: o }]
  }
  const mism = async () => (await db.issues.toArray()).filter(i => i.level === 'mismatch')

  it('nowszy raport z różnicą, potem starszy zgodny: różnica zostaje otwarta, zapisany stan bez zmian', async () => {
    await importFile(file(variant(14, '2026-12-15T16:00:00')))
    expect((await mism()).map(i => i.status)).toEqual(['open'])
    const msg = await importFile(file(variant(13, '2026-11-15T16:00:00')))
    expect(msg).toMatch(/starszy niż zapisany stan z 2026-12-15 – otwarte różnice bez zmian/)
    expect((await mism()).map(i => [i.status, i.raw])).toEqual([['open', 'AAA.PL: z historii 13, w raporcie 14']])
    expect((await db.snapshots.get(ACC))!.asOf.slice(0, 10)).toBe('2026-12-15')
  })
  it('odwrotna kolejność: starszy zgodny, potem nowszy z różnicą – różnica otwarta', async () => {
    await importFile(file(variant(13, '2026-11-15T16:00:00')))
    expect(await mism()).toEqual([])
    await importFile(file(variant(14, '2026-12-15T16:00:00')))
    expect((await mism()).map(i => i.status)).toEqual(['open'])
  })
  it('nowszy raport bez różnicy zamyka ją; decyzja użytkownika (pominięte) zostaje przy starszym pliku', async () => {
    await importFile(file(variant(14, '2026-12-15T16:00:00')))
    const [i] = await mism()
    await db.issues.update(i.id!, { status: 'ignored' })
    await importFile(file(variant(13, '2026-11-15T16:00:00')))
    expect((await mism())[0].status).toBe('ignored')
    await db.issues.update(i.id!, { status: 'open' })
    await importFile(file(variant(13, '2026-12-16T16:00:00')))
    expect((await mism())[0].status).toBe('fixed')
  })
  it('starszy raport z różnicą nie otwiera rozbieżności wbrew nowszemu, zgodnemu stanowi', async () => {
    await importFile(file(variant(13, '2026-12-15T16:00:00')))
    await importFile(file(variant(14, '2026-11-15T16:00:00')))
    expect(await mism()).toEqual([])
  })
})
