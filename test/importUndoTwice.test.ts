import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '../src/core/types'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db, getMeta, setMeta, exportAll, importAll } = await import('../src/db')
const { importFile, ImportNeedsAccount } = await import('../src/importer')
const { previewUndo, undoImportLink } = await import('../src/importLink')
const { undoneAfter, undoneOf, validUndone } = await import('../src/core/undone')

/**
 * #71, uwagi z 23.12 (wariant C): dopisanie tego samego pliku cofnięte z dwóch rachunków. Zapis pamięta wszystkie dawne cele;
 * starszy zapis (jeden cel, nadpisywany) oznacza porównanie ze wszystkimi rachunkami – także dla wierszy wczytanych później.
 * Dane fikcyjne.
 */
const A: Account = { key: 'Własny|A', broker: 'Własny', number: 'A', label: 'Rachunek A', wrapper: 'Zwykły', manual: true, currency: 'PLN' }
const C: Account = { key: 'Własny|C', broker: 'Własny', number: 'C', label: 'Rachunek C', wrapper: 'Zwykły', manual: true, currency: 'PLN' }
const SRC = 'Fundusz|B'
const HEAD = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const D500 = '2026-01-01;Fundusz;B;DEPOSIT;;;;PLN;;500\n', D700 = '2026-01-03;Fundusz;B;DEPOSIT;;;;PLN;;700\n', BUY = '2026-01-02;Fundusz;B;BUY;ABC;5;100;PLN;0;\n'
const file = (...rows: string[]) => new File([HEAD + rows.join('')], 'fundusz.csv')
const deposits = async () => (await db.tx.toArray()).filter(t => t.type === 'DEPOSIT').reduce((s, t) => s + t.amount, 0)
const on = async (key: string) => (await db.tx.toArray()).filter(t => t.account === key).map(t => `${t.type} ${t.amount || t.quantity}`).sort()
const ask = async (f: File) => { const e = await importFile(f).catch(x => x); expect(e).toBeInstanceOf(ImportNeedsAccount); return e }
const left = (e: any) => (e.unknown[0].left ?? []).map((l: any) => [l.key, l.overlap.map((o: any) => o.text.replace(/^\S+ /, ''))])
/** Dopisanie pliku do `to` (zbieżne wiersze jawnie jako odrębne), operacje bez znacznika pochodzenia (jak starsze dane), cofnięcie z usunięciem `drop`. */
const linkAndUndo = async (f: File, to: string, drop: RegExp | null) => {
  const first = await importFile(f, { accounts: { [SRC]: to } }).catch(x => x)
  if (first instanceof ImportNeedsAccount || /pominięto/.test(String(first))) {
    const ids = (await ask(f).catch(() => null))?.unknown?.[0]?.left?.flatMap((l: any) => l.overlap.map((o: any) => o.id)) ?? []
    await importFile(f, { accounts: { [SRC]: to }, distinct: ids })
  }
  await db.tx.where('account').equals(to).modify(t => { delete t.linked })
  const p0 = (await previewUndo(SRC, to))!
  const pick = drop ? p0.uncertain.filter(o => drop.test(o.text)).map(o => o.id) : []
  const p = (await previewUndo(SRC, to, pick))!
  return undoImportLink(SRC, to, p.pick, p.print)
}

beforeEach(async () => {
  await Promise.all([db.tx.clear(), db.accounts.clear(), db.issues.clear(), db.snapshots.clear(), db.prices.clear(), db.raw.clear(), db.meta.clear()])
  await db.accounts.bulkPut([A, C])
})

describe('#71: zapis cofnięć pamięta wszystkie dawne cele', () => {
  it('zapis: starszy napis to jeden cel z szerokim porównaniem; kolejne cofnięcia dopisują cele i nie gubią szerokiego porównania', () => {
    expect(undoneOf('X|1')).toEqual({ to: ['X|1'], wide: true })
    expect(undoneAfter(undefined, 'X|1')).toEqual({ to: ['X|1'] })
    expect(undoneAfter({ to: ['X|1'] }, 'X|2')).toEqual({ to: ['X|1', 'X|2'] })
    expect(undoneAfter({ to: ['X|1'] }, 'X|1')).toEqual({ to: ['X|1'] })
    expect(undoneAfter('X|1', 'X|2')).toEqual({ to: ['X|1', 'X|2'], wide: true })
    expect([validUndone('X|1'), validUndone({ to: ['X|1'] }), validUndone({ to: ['X|1'], wide: true }), validUndone({ to: 'X|1' }), validUndone({ to: [1] }), validUndone(5)]).toEqual([true, true, true, false, false, false])
  })

  it('B → A cofnięte, 500 zostaje (kontrola): pytanie wskazuje 500 na A, po imporcie na osobny rachunek wpłaty 500', async () => {
    await linkAndUndo(file(D500, BUY), A.key, /BUY/)
    expect(await getMeta('importUndone', {})).toEqual({ [SRC]: { to: [A.key] } })
    const e = await ask(file(D500, BUY))
    expect(left(e)).toEqual([[A.key, ['DEPOSIT 500 PLN']]])
    await importFile(file(D500, BUY), { accounts: { [SRC]: SRC }, seen: e.seen, existed: e.existed })
    expect(await deposits()).toBe(500)
  })

  it('potem B → C cofnięte, nic nie zostaje: zapis ma oba cele, pytanie nadal wskazuje 500 na A, wpłaty 500 (nie 1000) – także po odtworzeniu kopii', async () => {
    await linkAndUndo(file(D500, BUY), A.key, /BUY/)
    await linkAndUndo(file(D500, BUY), C.key, /./)
    expect(await on(C.key)).toEqual([])
    expect(await getMeta('importUndone', {})).toEqual({ [SRC]: { to: [A.key, C.key] } })
    const copy = JSON.parse(JSON.stringify(await exportAll()))
    for (const restore of [false, true]) {
      if (restore) { await Promise.all([db.tx.clear(), db.accounts.clear(), db.meta.clear()]); await importAll(copy); expect(await getMeta('importUndone', {})).toEqual({ [SRC]: { to: [A.key, C.key] } }) }
      const e = await ask(file(D500, BUY))
      expect(left(e)).toEqual([[A.key, ['DEPOSIT 500 PLN']]])
      expect(await importFile(file(D500, BUY), { accounts: { [SRC]: SRC }, seen: e.seen, existed: e.existed })).toMatch(/1 nowych.*1 pominięto jako zapisane na innym rachunku/)
      expect(await deposits()).toBe(500)
      expect(await on(SRC)).toEqual(['BUY 5'])
    }
  })

  describe('na A zostaje 500, na C zostaje 700', () => {
    const FULL = () => file(D500, BUY, D700)
    beforeEach(async () => {
      await linkAndUndo(file(D500, BUY), A.key, /BUY/)
      await linkAndUndo(file(D700), C.key, null)
      expect([await on(A.key), await on(C.key)]).toEqual([['DEPOSIT 500'], ['DEPOSIT 700']])
    })

    it('pytanie wymienia zbieżne wpisy osobno dla A i dla C; osobny rachunek B: wpłaty 1200 (nie 1700)', async () => {
      const e = await ask(FULL())
      expect(left(e)).toEqual([[A.key, ['DEPOSIT 500 PLN']], [C.key, ['DEPOSIT 700 PLN']]])
      expect(e.manual.map((m: any) => m.key).sort()).toEqual([A.key, C.key])
      expect(await importFile(FULL(), { accounts: { [SRC]: SRC }, seen: e.seen, existed: e.existed })).toMatch(/1 nowych.*2 pominięto jako zapisane na innym rachunku/)
      expect(await deposits()).toBe(1200)
      // decyzja zapamiętana: ponowny import nie pyta i niczego nie dopisuje
      expect(await importFile(FULL())).toMatch(/0 nowych/)
      expect(await deposits()).toBe(1200)
    })

    it('wybór A: 500 rozpoznane na A, 700 z C nie dopisuje się drugi raz – wpłaty 1200', async () => {
      const e = await ask(FULL())
      await importFile(FULL(), { accounts: { [SRC]: A.key }, seen: e.seen, existed: e.existed })
      expect(await deposits()).toBe(1200)
      expect(await on(A.key)).toEqual(['BUY 5', 'DEPOSIT 500'])
      // kolejny import trafia na A bez pytania i nadal nie dubluje 700 z C
      expect(await importFile(FULL())).toMatch(/0 nowych/)
      expect(await deposits()).toBe(1200)
    })

    it('pominięcie zapisane dla osobnego rachunku nie działa po zmianie celu na C: aplikacja pyta jeszcze raz o 500 z A, wpłaty nie rosną do 1700', async () => {
      const first = await ask(file(D500))
      await importFile(file(D500), { accounts: { [SRC]: SRC }, seen: first.seen, existed: first.existed })
      const second = await ask(file(D700))
      await importFile(file(D700), { accounts: { [SRC]: C.key }, seen: second.seen, existed: second.existed })
      expect(await deposits()).toBe(1200)
      const again = await ask(file(D500)) // plik trafiałby już na C
      expect(left(again)).toEqual([[A.key, ['DEPOSIT 500 PLN']]])
      await importFile(file(D500), { accounts: { [SRC]: C.key }, seen: again.seen, existed: again.existed })
      expect(await deposits()).toBe(1200)
      expect(await importFile(file(D500))).toMatch(/0 nowych/) // decyzja dla C zapamiętana
      expect(await deposits()).toBe(1200)
    })

    it('wybór C: 700 rozpoznane na C, 500 z A nie dopisuje się drugi raz – wpłaty 1200', async () => {
      const e = await ask(FULL())
      await importFile(FULL(), { accounts: { [SRC]: C.key }, seen: e.seen, existed: e.existed })
      expect(await deposits()).toBe(1200)
      expect(await on(C.key)).toEqual(['BUY 5', 'DEPOSIT 700'])
    })

    it('wiersz zaznaczony jako odrębna operacja zapisuje się; pozostałe zbieżne nie', async () => {
      const e = await ask(FULL())
      const id = e.unknown[0].left[1].overlap[0].id
      await importFile(FULL(), { accounts: { [SRC]: SRC }, distinct: [id], seen: e.seen, existed: e.existed })
      expect(await on(SRC)).toEqual(['BUY 5', 'DEPOSIT 700'])
      expect(await deposits()).toBe(1900)
    })

    it('kopia w starym formacie (jeden cel: C): po odtworzeniu pytanie obejmuje wszystkie rachunki i wskazuje także 500 na A', async () => {
      const copy = JSON.parse(JSON.stringify(await exportAll()))
      copy.settings.importUndone = { [SRC]: C.key }
      await Promise.all([db.tx.clear(), db.accounts.clear(), db.meta.clear()])
      await importAll(copy)
      expect(await getMeta('importUndone', {})).toEqual({ [SRC]: C.key })
      const e = await ask(FULL())
      expect(left(e).sort()).toEqual([[A.key, ['DEPOSIT 500 PLN']], [C.key, ['DEPOSIT 700 PLN']]])
      await importFile(FULL(), { accounts: { [SRC]: SRC }, seen: e.seen, existed: e.existed })
      expect(await deposits()).toBe(1200)
    })

    it('stary format: decyzja o pliku częściowym (tylko 700) nie kończy kontroli – późniejszy plik z 500 nadal pyta o wpis na A', async () => {
      await setMeta('importUndone', { [SRC]: C.key })
      const e1 = await ask(file(D700))
      expect(left(e1)).toEqual([[C.key, ['DEPOSIT 700 PLN']]])
      expect(await importFile(file(D700), { accounts: { [SRC]: SRC }, seen: e1.seen, existed: e1.existed })).toMatch(/0 nowych.*1 pominięto/)
      expect(await getMeta('importUndone', {})).toEqual({ [SRC]: C.key }) // szerokie porównanie zostaje
      const e2 = await ask(FULL())
      expect(left(e2)).toEqual([[A.key, ['DEPOSIT 500 PLN']]]) // o 700 już zdecydowano
      expect(await importFile(FULL(), { accounts: { [SRC]: SRC }, seen: e2.seen, existed: e2.existed })).toMatch(/1 nowych.*2 pominięto/)
      expect(await deposits()).toBe(1200)
      expect(await on(SRC)).toEqual(['BUY 5'])
    })

    it('stary format: nowe cofnięcie dopisuje cel i zachowuje szerokie porównanie', async () => {
      await setMeta('importUndone', { [SRC]: C.key })
      const e = await ask(file(BUY))
      expect(left(e)).toEqual([])
      await importFile(file(BUY), { accounts: { [SRC]: A.key }, seen: e.seen, existed: e.existed })
      const p = (await previewUndo(SRC, A.key))!
      await undoImportLink(SRC, A.key, p.pick, p.print)
      expect(await getMeta('importUndone', {})).toEqual({ [SRC]: { to: [C.key, A.key], wide: true } })
    })
  })

  it('nowy zapis nie rozszerza porównania: podobna operacja na niezwiązanym rachunku nie wywołuje pytania o zbieżność', async () => {
    await linkAndUndo(file(D500, BUY), A.key, /./) // nic nie zostaje na A
    // identyczna wpłata 500 zapisana niezależnie na C (ten sam dzień i kwota)
    await importFile(file(D500), { accounts: { [SRC]: C.key } })
    await db.tx.where('account').equals(C.key).modify(t => { delete t.linked; delete t.origin; delete t.batch })
    await setMeta('importLinks', []); await setMeta('accountAliases', {})
    const e = await ask(file(D500, BUY))
    expect(left(e)).toEqual([])
    // ten sam stan ze starszym zapisem: szerokie porównanie wskazuje wpis na C
    await setMeta('importUndone', { [SRC]: A.key })
    expect(left(await ask(file(D500, BUY)))).toEqual([[C.key, ['DEPOSIT 500 PLN']]])
  })
})
