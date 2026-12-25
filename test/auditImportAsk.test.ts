/** #265, #268, #269: odpowiedzi na pytania importu i ostrzeżenia o pominiętych zleceniach PKO. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
vi.stubGlobal('fetch', async () => { throw new Error('sieć wyłączona') })

const { db } = await import('../src/db')
const { importFile, ImportNeedsAccount, ImportNeedsOverlap } = await import('../src/importer')
const { importJournal, previewImportUndo, undoImport } = await import('../src/importJournal')

const HEAD = 'Id zlecenia;Walor;Giełda;Waluta notowania;Oferta;Ilość;Ilość wykonana;Typ zlecenia;Limit ceny;Waluta Limit ceny;Stan;Ważność'
const order = (id: string) => `${id};ALFA;GPW;PLN;Kupno;1;1;Limit;100,00;PLN;Zrealizowane;05.03.2026`
const file = (name: string, text: string) => new File([text], name)
const orders = (...ids: string[]) => file('Raport_historia_zlecen.csv', [HEAD, ...ids.map(order), ''].join('\n'))
const account = (n: string, label: string) => db.accounts.put({ key: `PKO|${n}`, broker: 'PKO', number: n, label, wrapper: 'Zwykły' })
const ask = async (f: File, opt = {}) => importFile(f, opt).then(() => { throw new Error('bez pytania') }, (e: any) => e)
const answer = (e: any, to: string) => ({ accounts: { [e.unknown[0].key]: to }, seen: e.seen, existed: e.existed })
const rows = async () => (await db.tx.toArray()).map(t => `${t.account} ${t.extId}`).sort()
const CSV = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n' + '2026-03-05;PKO;1;BUY;ALFA;1;100;PLN;;\n'.repeat(2)
/** Własny CSV na PKO|1, potem pytanie o zbieżne wiersze historii zleceń. */
async function overlapAsked(...ids: string[]) {
  await account('1', 'R1')
  await importFile(file('wlasny.csv', CSV))
  const q = await ask(orders(...ids))
  expect(q).toBeInstanceOf(ImportNeedsAccount)
  const e = await ask(orders(...ids), answer(q, 'PKO|1'))
  expect(e).toBeInstanceOf(ImportNeedsOverlap)
  return e
}
const csvImport = async () => (await importJournal()).find(e => e.file === 'wlasny.csv')!.id
const undoCsv = async () => { const id = await csvImport(); await undoImport(id, (await previewImportUndo(id))!.print) }

beforeEach(async () => { await Promise.all(db.tables.map(t => t.clear())) })

describe('#265: odpowiedź o rachunku sprzeczna z zapisanymi zleceniami', () => {
  const prepare = async () => {
    await account('1', 'R1'); await account('2', 'R2')
    const q = await ask(orders('A', 'B'))
    const other = await ask(orders('A'))
    await importFile(orders('A'), answer(other, 'PKO|2'))
    return q
  }
  it('inny rachunek: nic nie zapisane, komunikat z nazwami obu', async () => {
    const q = await prepare()
    await expect(importFile(orders('A', 'B'), answer(q, 'PKO|1'))).rejects.toThrow(/„R2”, a wybrano rachunek „R1”/)
    expect(await rows()).toEqual(['PKO|2 pkozl:A'])
  })
  it('zgodny rachunek: B dopisane raz; ponowienie bez pytania nie duplikuje', async () => {
    const q = await prepare()
    await importFile(orders('A', 'B'), answer(q, 'PKO|2'))
    await importFile(orders('A', 'B'))
    expect(await rows()).toEqual(['PKO|2 pkozl:A', 'PKO|2 pkozl:B'])
  })
})

describe('#268: odpowiedź o zbieżnych, gdy lista się zmieniła', () => {
  it('2 → 0: nic nie zapisane; po ponownym imporcie obie operacje raz', async () => {
    const e = await overlapAsked('A', 'B')
    await undoCsv()
    await expect(importFile(orders('A', 'B'), { ...e.answers, overlap: { print: e.print, distinct: [] } })).rejects.toThrow(/żadnej już nie ma/)
    expect(await db.tx.count()).toBe(0)
    const q = await ask(orders('A', 'B'))
    await importFile(orders('A', 'B'), answer(q, 'PKO|1'))
    expect(await rows()).toEqual(['PKO|1 pkozl:A', 'PKO|1 pkozl:B'])
  })
  it('2 → 1: pytanie od nowa', async () => {
    const e = await overlapAsked('A', 'B')
    await db.tx.delete((await db.tx.toArray())[0]!.id!)
    const again = await ask(orders('A', 'B'), { ...e.answers, overlap: { print: e.print, distinct: [] } })
    expect(again).toBeInstanceOf(ImportNeedsOverlap)
    expect(await db.tx.count()).toBe(1)
  })
})

describe('#269: dwa pominięte zlecenia o tej samej treści', () => {
  const issues = async () => (await db.issues.toArray()).filter(i => i.opId).sort((a, b) => a.opId!.localeCompare(b.opId!))
  const skipBoth = async () => { const e = await overlapAsked('A', 'B'); return importFile(orders('A', 'B'), { ...e.answers, overlap: { print: e.print, distinct: [] } }) }

  it('dwie sprawy z osobnymi decyzjami, licznik równy liczbie spraw, ponowny import bez kopii', async () => {
    expect(await skipBoth()).toMatch(/2 do /)
    const [a, b] = await issues()
    expect([a!.opId, b!.opId, a!.proposal!.extId, b!.proposal!.extId]).toEqual(['pkozl:A', 'pkozl:B', 'pkozl:A', 'pkozl:B'])
    await db.issues.update(a!.id!, { status: 'ignored' })
    // zleceń nie ma na żadnym rachunku, więc import znów pyta o rachunek; pominięte wcześniej pozostają pominięte
    const q = await ask(orders('A', 'B'))
    await importFile(orders('A', 'B'), answer(q, 'PKO|1'))
    expect((await issues()).map(i => i.status)).toEqual(['ignored', 'open'])
    expect(await db.issues.count()).toBe(2)
  })

  it('starszy wpis bez identyfikatora w kluczu jest przejmowany razem z decyzją', async () => {
    await skipBoth()
    const [a, b] = await issues()
    // tak zapisywała to poprzednia wersja: jeden wpis (drugiego zlecenia) pod kluczem z samej treści
    const legacy = b!.key.replace(/:pkozl:B$/, '')
    await db.issues.delete(a!.id!)
    await db.issues.update(b!.id!, { key: legacy, opId: undefined, status: 'ignored' })
    await db.tx.filter(t => !!t.extId?.startsWith('pkozl:')).delete()
    await db.meta.delete('importChoices')
    const e = await ask(orders('A', 'B'))
    await importFile(orders('A', 'B'), { ...(e instanceof ImportNeedsOverlap ? { ...e.answers, overlap: { print: e.print, distinct: [] } } : answer(e, 'PKO|1')) }).catch(async (x: any) =>
      importFile(orders('A', 'B'), { ...x.answers, overlap: { print: x.print, distinct: [] } }))
    const after = await issues()
    expect(after.map(i => [i.opId, i.status])).toEqual([['pkozl:A', 'open'], ['pkozl:B', 'ignored']])
    expect(await db.issues.count()).toBe(2)
    expect(after[1]!.id).toBe(b!.id)
  })
})
