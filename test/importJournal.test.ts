/** Etap 4 przebudowy importu: dziennik importów i „Cofnij import”. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
vi.stubGlobal('fetch', async () => { throw new Error('sieć wyłączona') })

const { db, getMeta, setMeta, exportAll, importAll, dataPrint } = await import('../src/db')
const { importFile, ImportNeedsAccount } = await import('../src/importer')
const { importJournal, previewImportUndo, undoImport, ImportUndoChanged } = await import('../src/importJournal')
const { checkBackup, knownMetaKey } = await import('../src/core/backup')
const { trim, UNDO_KEPT, rowHash, validJournal } = await import('../src/brokers/journal')

const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const csv = (text: string, name: string) => new File([H + text], name)
const DEP = (day: number, amount: number) => `2026-03-${String(day).padStart(2, '0')};X;1;DEPOSIT;;;;PLN;;${amount}\n`
const manual = { key: 'Dom|A', broker: 'Dom', number: 'A', label: 'Ręczny A', wrapper: 'Zwykły', manual: true, currency: 'PLN' }

/** Import z odpowiedzią „osobny rachunek z pliku” (albo wskazany cel). */
async function load(file: File, to?: string): Promise<string> {
  try { return await importFile(file) }
  catch (e: any) {
    if (!(e instanceof ImportNeedsAccount)) throw e
    return importFile(file, { accounts: Object.fromEntries(e.unknown.map((u: any) => [u.key, to ?? u.key])), seen: e.seen, existed: e.existed })
  }
}
const undo = async (id: string) => { const p = (await previewImportUndo(id))!; return undoImport(id, p.print) }
const entry = async (file: string) => (await importJournal()).find(e => e.file === file)!
const TABLES = ['tx', 'raw', 'accounts', 'snapshots', 'prices', 'issues', 'valuations'] as const
/** Dane bez dziennika i znaczników pochodzenia. */
const state = async () => {
  const out: Record<string, unknown> = {}
  for (const t of TABLES) out[t] = (await (db as any)[t].toArray()).map(({ imports: _i, ...r }: any) => r)
  out.meta = (await db.meta.toArray()).filter(m => m.key !== 'importJournal' && m.key !== 'fx')
  return JSON.parse(JSON.stringify(out))
}
const amounts = async () => (await db.tx.toArray()).map(t => t.amount).sort((a, b) => a - b)

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

describe('dziennik importów', () => {
  it('import zostawia pozycję: plik, dom, rachunek, dodane i już obecne; operacje niosą znacznik importu', async () => {
    expect(await load(csv(DEP(1, 100) + DEP(2, 200), 'a.csv'))).toMatch(/2 nowych/)
    const [e] = await importJournal()
    expect(e).toMatchObject({ file: 'a.csv', broker: 'CSV', accounts: ['X|1'], added: 2, same: 0, canUndo: true })
    expect((await db.tx.toArray()).every(t => t.imports?.length === 1 && t.imports[0] === e!.id)).toBe(true)
  })

  it('ponowny import tego samego pliku niczego nie zmienia: brak nowej pozycji, odcisk danych bez zmian (kopia pozostaje aktualna)', async () => {
    await load(csv(DEP(1, 100), 'a.csv'))
    const before = (await dataPrint()).digest, tx = JSON.stringify(await db.tx.toArray())
    expect(await load(csv(DEP(1, 100), 'a.csv'))).toMatch(/0 nowych/)
    expect((await importJournal()).length).toBe(1)
    expect(JSON.stringify(await db.tx.toArray())).toBe(tx)
    expect((await dataPrint()).digest).toBe(before)
  })

  it('stan sprzed importu jest przechowywany tylko dla ostatnich importów; starsze zostają na liście bez cofania', () => {
    const entries = Array.from({ length: UNDO_KEPT + 3 }, (_, i) => ({ id: `i${i}`, at: '', file: `${i}.csv`, print: String(i), broker: 'X', accounts: [], added: 1, same: 0, changes: [] }))
    const out = trim({ seq: entries.length, entries })
    expect(out.entries.length).toBe(UNDO_KEPT + 3)
    expect(out.entries.filter(e => e.changes).length).toBe(UNDO_KEPT)
    expect(out.entries.slice(0, 3).every(e => !e.changes && /starszy import/.test(e.noUndo!))).toBe(true)
  })

  it('klucz dziennika jest znany kontroli ustawień, a sam dziennik nie jest ustawieniem kopii', async () => {
    expect(knownMetaKey('importJournal')).toBe(true)
    await load(csv(DEP(1, 100), 'a.csv'))
    const d = await exportAll() as any
    expect(d.settings.importJournal).toBeUndefined()
    expect(d.importJournal.entries.length).toBe(1)
  })
})

describe('cofnięcie importu', () => {
  it('import i cofnięcie zostawiają stan sprzed importu: operacje, rachunek utworzony przez import i zapamiętane dane znikają', async () => {
    const before = await state()
    await load(csv(DEP(1, 100) + DEP(2, 200), 'a.csv'))
    expect((await db.accounts.toArray()).length).toBe(1)
    const p = (await previewImportUndo((await entry('a.csv')).id))!
    expect(p).toMatchObject({ remove: 2, edited: 0, kept: 0, negative: [] })
    expect(p.restore.join(' ')).toMatch(/rachunek „.*” utworzony tym importem zostanie usunięty/)
    expect(await undoImport(p.entry.id, p.print)).toEqual({ removed: 2, kept: 0 })
    expect(await state()).toEqual(before)
    const e = await entry('a.csv')
    expect(e.canUndo).toBe(false)
    expect(e.undone).toBeTruthy()
  })

  it('ten sam wpis w dwóch plikach: zostaje po cofnięciu jednego, znika po cofnięciu obu (obie kolejności)', async () => {
    for (const order of [['a.csv', 'b.csv'], ['b.csv', 'a.csv']]) {
      await Promise.all(db.tables.map(t => t.clear()))
      const before = await state()
      await load(csv(DEP(1, 100) + DEP(2, 200), 'a.csv'))
      expect(await load(csv(DEP(2, 200) + DEP(3, 300), 'b.csv'))).toMatch(/1 nowych/)
      expect((await db.tx.toArray()).find(t => t.amount === 200)!.imports!.length).toBe(2)
      const first = (await previewImportUndo((await entry(order[0]!)).id))!
      expect(first).toMatchObject({ remove: 1, kept: 1 })
      expect(first.stays.join(' ')).toMatch(/1 operacja zostaje, bo jest także w innym imporcie/)
      await undoImport(first.entry.id, first.print)
      expect(await amounts()).toEqual(order[0] === 'a.csv' ? [200, 300] : [100, 200])
      expect((await db.accounts.toArray()).length).toBe(1) // rachunek ma jeszcze operacje drugiego pliku
      await undo((await entry(order[1]!)).id)
      expect(await state()).toEqual(before)
    }
  })

  it('operacja sprzed dziennika nie dostaje znacznika wstecz i nigdy nie jest usuwana', async () => {
    await load(csv(DEP(1, 100), 'a.csv'))
    await db.tx.toCollection().modify(t => { delete t.imports }) // stan jak po imporcie w starszej wersji
    await db.meta.delete('importJournal')
    expect(await load(csv(DEP(1, 100) + DEP(2, 200), 'b.csv'))).toMatch(/1 nowych/)
    expect((await db.tx.toArray()).find(t => t.amount === 100)!.imports).toBeUndefined()
    await undo((await entry('b.csv')).id)
    expect(await amounts()).toEqual([100])
    expect((await db.accounts.toArray()).length).toBe(1)
  })

  it('ręczna korekta cofniętej operacji zostaje, podgląd podaje ich liczbę, a po ponownym imporcie korekta wraca', async () => {
    await load(csv(DEP(1, 100) + DEP(2, 200), 'a.csv'))
    const t = (await db.tx.toArray()).find(x => x.amount === 100)!
    await setMeta('txEdits', { [t.extId!]: { note: 'moja notatka' } })
    const p = (await previewImportUndo((await entry('a.csv')).id))!
    expect(p.edited).toBe(1)
    await undoImport(p.entry.id, p.print)
    expect(await db.tx.count()).toBe(0)
    expect(await getMeta('txEdits', {})).toEqual({ [t.extId!]: { note: 'moja notatka' } })
    await load(csv(DEP(1, 100) + DEP(2, 200), 'a.csv'))
    expect((await db.tx.toArray()).some(x => x.extId === t.extId)).toBe(true)
    expect(await getMeta('txEdits', {})).toEqual({ [t.extId!]: { note: 'moja notatka' } })
  })

  it('wpis ręczny na rachunku z importu zostaje, a z nim rachunek', async () => {
    await load(csv(DEP(1, 100), 'a.csv'))
    await db.tx.add({ date: '2026-03-09T00:00:00.000Z', type: 'DEPOSIT', quantity: 0, price: 0, amount: 55, currency: 'PLN', fee: 0, broker: 'X', account: 'X|1', source: 'manual' } as any)
    const p = (await previewImportUndo((await entry('a.csv')).id))!
    expect(p.stays.join(' ')).toMatch(/rachunek „.*”: zostaje, bo ma inne dane/)
    await undoImport(p.entry.id, p.print)
    expect(await amounts()).toEqual([55])
    expect((await db.accounts.toArray()).length).toBe(1)
  })

  it('plik dopisany do rachunku dodanego ręcznie: cofnięcie zabiera operacje i zapamiętane przypisanie, rachunek zostaje', async () => {
    await db.accounts.put(manual as any)
    const before = await state()
    await load(csv(DEP(1, 100), 'a.csv'), manual.key)
    expect(await getMeta('accountAliases', {})).toEqual({ 'X|1': manual.key })
    const p = (await previewImportUndo((await entry('a.csv')).id))!
    expect(p.restore.join(' ')).toMatch(/zapamiętane przypisania rachunków/)
    await undoImport(p.entry.id, p.print)
    expect(await getMeta('accountAliases', {})).toEqual({})
    expect(await state()).toEqual(before)
  })

  it('podgląd ostrzega, gdy po cofnięciu ilość spadnie poniżej zera', async () => {
    await load(csv('2026-03-01;X;1;DEPOSIT;;;;PLN;;1000\n2026-03-02;X;1;BUY;ABC;10;10;PLN;0;-100\n', 'kupno.csv'))
    await load(csv('2026-03-05;X;1;SELL;ABC;4;12;PLN;0;48\n', 'sprzedaz.csv'))
    const p = (await previewImportUndo((await entry('kupno.csv')).id))!
    expect(p.negative).toEqual([{ account: expect.any(String), symbol: 'ABC', quantity: -4 }])
    expect((await previewImportUndo((await entry('sprzedaz.csv')).id))!.negative).toEqual([])
  })

  it('druga karta zmieniła dane po podglądzie: zapis zatrzymany, nic nie zmieniono; nowy podgląd przechodzi', async () => {
    await load(csv(DEP(1, 100) + DEP(2, 200), 'a.csv'))
    const id = (await entry('a.csv')).id, p = (await previewImportUndo(id))!
    await load(csv(DEP(2, 200) + DEP(3, 300), 'b.csv')) // „druga karta”: inny plik potwierdził jedną z operacji
    const before = await state()
    const err = await undoImport(id, p.print).catch(x => x)
    expect(err).toBeInstanceOf(ImportUndoChanged)
    expect(err.gone).toBe(false)
    expect(await state()).toEqual(before)
    expect(await undo(id)).toEqual({ removed: 1, kept: 1 })
    const again = await undoImport(id, p.print).catch(x => x) // import cofnięty w innej karcie
    expect(again).toBeInstanceOf(ImportUndoChanged)
    expect(again.gone).toBe(true)
  })

  it('operacja usunięta ręcznie po imporcie: cofnięcie zabiera pozostałe', async () => {
    await load(csv(DEP(1, 100) + DEP(2, 200), 'a.csv'))
    await db.tx.delete((await db.tx.toArray()).find(x => x.amount === 100)!.id!)
    expect(await undo((await entry('a.csv')).id)).toEqual({ removed: 1, kept: 0 })
    expect(await db.tx.count()).toBe(0)
  })
})

describe('dziennik w kopii zapasowej', () => {
  it('kopia niesie dziennik: po przywróceniu na pustym urządzeniu import nadal da się cofnąć do stanu sprzed', async () => {
    const before = await state()
    await load(csv(DEP(1, 100) + DEP(2, 200), 'a.csv'))
    const backup = JSON.parse(JSON.stringify(await exportAll()))
    expect(checkBackup(backup).journal).toBe(true)
    await Promise.all(db.tables.map(t => t.clear()))
    await importAll(backup)
    const e = await entry('a.csv')
    expect(e.canUndo).toBe(true)
    await undo(e.id)
    expect({ ...(await state()), meta: [] }).toEqual({ ...before, meta: [] })
    expect(await db.tx.count()).toBe(0)
  })

  it('starsza kopia bez dziennika zastępuje operacje: dziennik nie wskazuje wpisów, których już nie ma', async () => {
    await load(csv(DEP(1, 100), 'stary.csv'))
    const old = JSON.parse(JSON.stringify(await exportAll()))
    delete old.importJournal
    old.tx = old.tx.map(({ imports: _i, ...t }: any) => t)
    await load(csv(DEP(5, 500), 'nowy.csv'))
    expect((await importJournal()).length).toBe(2)
    await importAll(old)
    expect(await importJournal()).toEqual([])
    expect(await amounts()).toEqual([100])
  })

  it('kopia bez sekcji dziennika, ale z operacjami tego dziennika: pozycje pasujące do danych zostają', async () => {
    await load(csv(DEP(1, 100), 'a.csv'))
    const partial = JSON.parse(JSON.stringify(await exportAll()))
    delete partial.importJournal
    await load(csv(DEP(5, 500), 'b.csv'))
    await importAll(partial)
    expect((await importJournal()).map(e => e.file)).toEqual(['a.csv'])
    await undo((await entry('a.csv')).id)
    expect(await db.tx.count()).toBe(0)
  })

  it('uszkodzony dziennik w kopii zatrzymuje przywrócenie z jasnym błędem', async () => {
    await load(csv(DEP(1, 100), 'a.csv'))
    const d = JSON.parse(JSON.stringify(await exportAll()))
    expect(() => checkBackup({ ...d, importJournal: { seq: 1, entries: [{ id: 5 }] } })).toThrow(/dziennik importów ma zły format/)
    expect(() => checkBackup({ ...d, importJournal: { seq: 1, entries: [{ ...d.importJournal.entries[0], changes: [{ table: 'meta', key: 'pitRate', before: 1, after: 'x' }] }] } })).toThrow(/dziennik importów/)
  })
})

describe('uwagi z przeglądu PR: zgoda dotyczy dokładnie tego, co pokazał podgląd', () => {
  const snap = (account: string, day: string) => ({ account, broker: 'TEST', asOf: `2026-03-${day}T00:00:00.000Z`, positions: [], cash: [] })
  const acc = (n: string) => ({ key: `TEST|${n}`, broker: 'TEST', number: n, label: `Test ${n}`, wrapper: 'Zwykły', currency: 'PLN' })
  const item = (id: string, changes: unknown[]) => ({ id, at: '2026-03-10T00:00:00.000Z', file: `${id}.pdf`, print: id, broker: 'TEST', accounts: ['TEST|1'], added: 0, same: 0, changes })
  const op = (day: number, type: string, quantity: number, extra: object = {}) => ({ date: `2026-03-${String(day).padStart(2, '0')}T10:00:00.000Z`, type, symbol: 'ALFA', quantity, price: type === 'SPLIT' ? 0 : 10,
    amount: type === 'BUY' ? -10 * quantity : type === 'SELL' ? 10 * quantity : 0, currency: 'PLN', fee: 0, broker: 'X', account: 'X|1', source: 'manual', ...extra })
  const BUY10 = '2026-03-02;X;1;BUY;ALFA;10;10;PLN;0;-100\n'

  it('raport: druga karta cofnęła wcześniejszy import – stara zgoda nie przywraca innego raportu niż pokazany', async () => {
    const v1 = snap('TEST|1', '01'), v2 = snap('TEST|1', '02'), v3 = snap('TEST|1', '03')
    await db.accounts.put(acc('1') as any); await db.snapshots.put(v3 as any)
    await setMeta('importJournal', { seq: 2, entries: [
      item('a', [{ table: 'snapshots', key: 'TEST|1', before: v1, after: rowHash('snapshots', v2) }]),
      item('b', [{ table: 'snapshots', key: 'TEST|1', before: v2, after: rowHash('snapshots', v3) }])] })
    const p = (await previewImportUndo('b'))!
    expect(p.restore.join(' ')).toMatch(/raport rachunku z 2026-03-02/)
    await undo('a') // druga karta: raport A jest już zastąpiony, więc jego stan sprzed przejmuje B
    const before = await state()
    const err = await undoImport('b', p.print).catch(x => x)
    expect(err).toBeInstanceOf(ImportUndoChanged)
    expect(await state()).toEqual(before)
    const fresh = (await previewImportUndo('b'))!
    expect(fresh.restore.join(' ')).toMatch(/raport rachunku z 2026-03-01/)
    await undoImport('b', fresh.print)
    expect((await db.snapshots.get('TEST|1'))!.asOf).toBe(v1.asOf)
  })

  it('sprzedaż dopisana po podglądzie (niepotwierdzająca żadnego wiersza importu) unieważnia zgodę; nowy podgląd ostrzega', async () => {
    await db.accounts.put({ key: 'X|1', broker: 'X', number: '1', label: 'X 1', wrapper: 'Zwykły', currency: 'PLN' } as any)
    await load(csv(BUY10, 'kupno.csv'))
    const id = (await entry('kupno.csv')).id, p = (await previewImportUndo(id))!
    expect(p.negative).toEqual([])
    await db.tx.add(op(5, 'SELL', 4) as any) // druga karta: ręczna sprzedaż
    const before = await state()
    const err = await undoImport(id, p.print).catch(x => x)
    expect(err).toBeInstanceOf(ImportUndoChanged)
    expect(await state()).toEqual(before)
    const fresh = (await previewImportUndo(id))!
    expect(fresh.negative).toEqual([{ account: 'X 1', symbol: 'ALFA', quantity: -4 }])
    expect(fresh.print).not.toBe(p.print)
  })

  it('ostrzeżenie liczy podziały i scalenia: scalenie 2:1 daje −3, podział ×2 daje +2 (bez ostrzeżenia)', async () => {
    await db.accounts.put({ key: 'X|1', broker: 'X', number: '1', label: 'X 1', wrapper: 'Zwykły', currency: 'PLN' } as any)
    await db.tx.bulkAdd([op(1, 'BUY', 10), op(3, 'SPLIT', 0.5), op(4, 'SELL', 8)] as any)
    await load(csv(BUY10, 'kupno.csv'))
    expect((await previewImportUndo((await entry('kupno.csv')).id))!.negative).toEqual([{ account: 'X 1', symbol: 'ALFA', quantity: -3 }])
    await db.tx.clear(); await db.meta.clear()
    await db.tx.bulkAdd([op(1, 'BUY', 5), op(3, 'SPLIT', 2), op(4, 'SELL', 8)] as any)
    await load(csv(BUY10, 'kupno.csv'))
    expect((await previewImportUndo((await entry('kupno.csv')).id))!.negative).toEqual([])
  })

  it('cofnięcie importu zawierającego tylko podział też sprawdza ilość', async () => {
    await db.accounts.put({ key: 'X|1', broker: 'X', number: '1', label: 'X 1', wrapper: 'Zwykły', currency: 'PLN' } as any)
    await db.tx.bulkAdd([op(1, 'BUY', 10), op(3, 'SPLIT', 2, { imports: ['s'], source: 'csv', extId: 'csv2:podzial' }), op(4, 'SELL', 15)] as any)
    await setMeta('importJournal', { seq: 1, entries: [{ ...item('s', []), accounts: ['X|1'], added: 1 }] })
    const p = (await previewImportUndo('s'))!
    expect(p.remove).toBe(1)
    expect(p.negative).toEqual([{ account: 'X 1', symbol: 'ALFA', quantity: -5 }])
  })

  it('niespójny wpis dziennika (wiersz innego rachunku pod kluczem tego) jest odrzucany w kopii i nie jest wykonywany', async () => {
    const v1 = snap('TEST|1', '01'), v2 = snap('TEST|1', '02'), other = snap('TEST|2', '05')
    const bad = item('a', [{ table: 'snapshots', key: 'TEST|1', before: { ...v1, account: 'TEST|2' }, after: rowHash('snapshots', v2) }])
    expect(validJournal({ seq: 1, entries: [item('a', [{ table: 'snapshots', key: 'TEST|1', before: v1, after: 'x' }])] })).toBe(true)
    expect(validJournal({ seq: 1, entries: [bad] })).toBe(false)
    expect(validJournal({ seq: 1, entries: [item('a', [{ table: 'valuations', key: ['TEST|1', '2026-03-01'], before: { account: 'TEST|2', date: '2026-03-01', value: 1 }, after: 'x' }])] })).toBe(false)
    expect(validJournal({ seq: 1, entries: [item('a', [{ table: 'tx', key: 7, before: { id: 8 }, after: 'x' }])] })).toBe(false)
    const d = JSON.parse(JSON.stringify(await exportAll()))
    expect(() => checkBackup({ ...d, importJournal: { seq: 1, entries: [bad] } })).toThrow(/dziennik importów ma zły format/)
    // wpis, który mimo to znalazł się w bazie: cofnięcie go pomija, oba raporty zostają
    await db.accounts.bulkPut([acc('1'), acc('2')] as any); await db.snapshots.bulkPut([v2, other] as any)
    await setMeta('importJournal', { seq: 1, entries: [bad] })
    const p = (await previewImportUndo('a'))!
    expect(p.stays.join(' ')).toMatch(/niespójne wpisy dziennika pominięte: 1/)
    await undoImport('a', p.print)
    expect((await db.snapshots.toArray()).map(s => [s.account, s.asOf]).sort()).toEqual([['TEST|1', v2.asOf], ['TEST|2', other.asOf]])
  })
})

