/** #266, #267, #270: ręczne zmiany operacji a „Cofnij import”. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tx } from '../src/core/types'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
vi.stubGlobal('fetch', async () => { throw new Error('sieć wyłączona') })

const { db, setMeta, exportAll, importAll } = await import('../src/db')
const { importFile, ImportNeedsAccount } = await import('../src/importer')
const { importJournal, previewImportUndo, undoImport, ImportUndoChanged } = await import('../src/importJournal')
const { saveEdit } = await import('../src/views/Transactions')
const { checkBackup } = await import('../src/core/backup')

const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const DEP = (day: number, amount: number) => `2026-03-0${day};X;1;DEPOSIT;;;;PLN;;${amount}\n`
const BUY = '2026-03-05;X;1;BUY;ALFA;10;10;PLN;;\n'
async function load(text: string, name: string) {
  const file = new File([H + text], name)
  try { await importFile(file) }
  catch (e: any) {
    if (!(e instanceof ImportNeedsAccount)) throw e
    await importFile(file, { accounts: Object.fromEntries(e.unknown.map((u: any) => [u.key, u.key])), seen: e.seen, existed: e.existed })
  }
}
const id = async (file: string) => (await importJournal()).find(e => e.file === file)!.id
const undo = async (file: string) => { const i = await id(file); const p = (await previewImportUndo(i))!; await undoImport(i, p.print); return p }
const byAmount = async (amount: number) => (await db.tx.toArray()).find(t => t.amount === amount)!
const amounts = async () => (await db.tx.toArray()).map(t => t.amount).sort((a, b) => a - b)
/** Zapis z otwartego formularza: `opened` to wiersz z chwili otwarcia, `patch` – to, co użytkownik zmienił. */
const edit = (opened: Tx, patch: Partial<Tx>) => saveEdit(opened.id!, opened, opened, { ...opened, ...patch })

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

describe('#266: zapis formularza', () => {
  it('nie gubi potwierdzenia importu dodanego po otwarciu; po cofnięciu pierwszego zostają obie wpłaty i notatka', async () => {
    await load(DEP(1, 100), 'a.csv')
    const opened = await byAmount(100)
    await load(DEP(1, 100) + DEP(2, 200), 'b.csv')
    await edit(opened, { note: 'opis' })
    expect((await byAmount(100)).imports).toEqual([await id('a.csv'), await id('b.csv')])
    await undo('a.csv')
    expect(await amounts()).toEqual([100, 200])
    expect(await byAmount(100)).toMatchObject({ note: 'opis', imports: [await id('b.csv')] })
  })

  it('to samo pole zmienione w międzyczasie albo wpis usunięty: komunikat i nic nie zapisane', async () => {
    await load(DEP(1, 100), 'a.csv')
    const opened = await byAmount(100)
    await db.tx.update(opened.id!, { note: 'z drugiej karty' })
    await expect(edit(opened, { note: 'moja', amount: 150 })).rejects.toThrow(/notatka/)
    expect(await db.tx.get(opened.id!)).toMatchObject({ note: 'z drugiej karty', amount: 100 })
    await db.tx.delete(opened.id!)
    await expect(edit(opened, { note: 'moja' })).rejects.toThrow(/nie ma/)
    expect(await db.tx.count()).toBe(0)
  })

  it('zapis bez zmian niczego nie oznacza, a inne pole zmienione w międzyczasie zostaje', async () => {
    await load(DEP(1, 100), 'a.csv')
    const opened = await byAmount(100)
    await db.tx.update(opened.id!, { note: 'z drugiej karty' })
    await edit(opened, {})
    expect((await db.tx.get(opened.id!))!.handEdited).toBeUndefined()
    await edit(opened, { amount: 150 })
    expect(await db.tx.get(opened.id!)).toMatchObject({ note: 'z drugiej karty', amount: 150, handEdited: true })
  })
})

describe('#267: operacja zmieniona ręcznie zostaje przy cofnięciu', () => {
  const second = { key: 'Y|2', broker: 'Y', number: '2', label: 'Drugi', wrapper: 'Zwykły' as const }

  it.each([['z przeniesieniem', 'Y|2'], ['bez przeniesienia', 'X|1']])('10 → 7 %s: podgląd ją wymienia z bieżącym rachunkiem', async (_n, account) => {
    await db.accounts.put(second)
    await load(BUY, 'a.csv')
    const [opened] = await db.tx.toArray()
    await edit(opened!, { quantity: 7, account })
    const p = (await previewImportUndo(await id('a.csv')))!
    expect(p.remove).toBe(0)
    expect(p.stays.join('\n')).toMatch(/zmieniona ręcznie, zostaje: 2026-03-05 Kupno ALFA 7 szt\./)
    expect(p.accounts.map(a => a.key)).toContain(account)
    await undo('a.csv')
    expect(await db.tx.toArray()).toMatchObject([{ quantity: 7, account, imports: [] }])
  })

  it('cofnięcie usuwa niezmienione i zostawia zmienione; ponowny import niczego nie dubluje', async () => {
    await load(DEP(1, 100) + DEP(2, 200), 'a.csv')
    await edit(await byAmount(100), { note: 'ważne' })
    await undo('a.csv')
    expect(await amounts()).toEqual([100])
    await load(DEP(1, 100) + DEP(2, 200), 'a.csv')
    expect(await amounts()).toEqual([100, 200])
  })

  it('oznaczenie przechodzi kontrolę i odtworzenie kopii; błędne jest odrzucane', async () => {
    await load(DEP(1, 100), 'a.csv')
    await edit(await byAmount(100), { amount: 150 })
    const copy = JSON.parse(JSON.stringify(await exportAll()))
    await Promise.all(db.tables.map(t => t.clear()))
    await importAll(copy)
    expect((await byAmount(150)).handEdited).toBe(true)
    expect((await previewImportUndo(await id('a.csv')))!.remove).toBe(0)
    copy.tx[0].handEdited = 'tak'
    expect(() => checkBackup(copy)).toThrow(/ręcznej zmiany/)
  })
})

describe('#270: korekty w odcisku planu', () => {
  const extId = async () => (await db.tx.toArray())[0]!.extId!
  it.each([
    ['dodanie', undefined, { amount: 1000 }],
    ['zmiana', { amount: 500 }, { amount: 1000 }],
    ['usunięcie', { amount: 500 }, undefined],
  ])('%s korekty po podglądzie unieważnia zgodę', async (_n, before, after) => {
    await load(DEP(1, 100), 'a.csv')
    const key = await extId(), i = await id('a.csv')
    if (before) await setMeta('txEdits', { [key]: before })
    const p = (await previewImportUndo(i))!
    await setMeta('txEdits', after ? { [key]: after } : {})
    await expect(undoImport(i, p.print)).rejects.toThrow(ImportUndoChanged)
    expect(await db.tx.count()).toBe(1)
    await undo('a.csv')
    expect(await db.tx.count()).toBe(0)
  })

  it('korekta innej operacji nie unieważnia zgody', async () => {
    await load(DEP(1, 100), 'a.csv')
    const i = await id('a.csv'), p = (await previewImportUndo(i))!
    await setMeta('txEdits', { 'xtb:1:999': { amount: 5 } })
    await undoImport(i, p.print)
    expect(await db.tx.count()).toBe(0)
  })
})
