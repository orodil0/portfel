import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Sheet } from '../src/core/parsers/xtb'
import { cash, open, sheets } from './fixtures/xtbSample'

// Odczyt xlsx i pdf.js zastępujemy – testujemy logikę importu na prawdziwym Dexie (fake-indexeddb).
vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: { sheets: Sheet[] }) => f.sheets }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db } = await import('../src/db')
const { importFile, ImportNeedsDecision } = await import('../src/importer')

const file = (s: Sheet[], name = 'PLN_11111111.xlsx') => ({ name, size: 1, lastModified: 0, sheets: s }) as unknown as File
const ACC = 'XTB|11111111'
/** Wpis z wersji 0.1: stary format ID, odtworzony z pozycji zamkniętych. */
const legacy = (date: string, type: 'BUY' | 'SELL', quantity: number) => ({ account: ACC, date, type, symbol: 'AAA.PL', quantity, price: 251, currency: 'PLN', fee: 0, amount: 0, source: 'xtb' as const, extId: `xtb:XTB|11111111:${date}:${type}:${quantity}` })

async function seedLegacy(rows = [legacy('2026-01-05T10:00:00', 'BUY', 20), legacy('2026-02-01T10:00:00', 'SELL', 7)]) {
  await db.accounts.put({ key: ACC, broker: 'XTB', number: '11111111', label: 'XTB PLN', wrapper: 'Zwykły' } as any)
  await db.tx.bulkAdd(rows as any)
  await db.raw.put({ key: 'r1', account: ACC, kind: 'closed', asOf: '2026-12-01', data: {} as any })
}
const counts = async () => ({ tx: await db.tx.count(), legacy: (await db.tx.toArray()).filter(t => !t.extId?.startsWith('xtb:11111111:')).length, raw: await db.raw.count() })

beforeEach(async () => { await Promise.all([db.tx.clear(), db.raw.clear(), db.accounts.clear(), db.issues.clear(), db.prices.clear(), db.meta.clear(), db.snapshots.clear()]) })

const emptyCash = () => [cash.slice(0, 5)[0], [], [], [], cash[4]]
const sh = (c: unknown[][], o: unknown[][] = open): Sheet[] => [{ sheet: 'Closed Positions', data: [] }, { sheet: 'Cash Operations', data: c }, { sheet: 'Open Positions', data: o }]

describe('audyt #8: import XTB nie usuwa historii bez decyzji użytkownika', () => {
  it('pusty eksport: wstrzymany, nic nie zmienione, powód widoczny', async () => {
    await seedLegacy()
    const e = await importFile(file(sh(emptyCash(), open.slice(0, 7)))).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsDecision)
    expect(e.risk.reasons.join(' ')).toMatch(/nie zawiera żadnych operacji/)
    expect(e.risk.oldCount).toBe(2)
    expect(await counts()).toEqual({ tx: 2, legacy: 2, raw: 1 })
  })

  it('częściowy eksport (brak początku historii): wstrzymany, wskazuje brakujące operacje', async () => {
    await seedLegacy()
    const partial = [...cash.slice(0, 5), ...cash.slice(8)]
    const e = await importFile(file(sh(partial))).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsDecision)
    expect(e.risk.uncovered).toEqual([{ date: '2026-01-05', type: 'BUY', symbol: 'AAA.PL', quantity: 20 }])
    expect(await counts()).toEqual({ tx: 2, legacy: 2, raw: 1 })
  })

  it('brakujące wpłata i wypłata (saldo się znosi): wstrzymany, oba przepływy pokazane (weryfikacja audytora)', async () => {
    const flow = (date: string, type: 'DEPOSIT' | 'WITHDRAWAL', amount: number) => ({ ...legacy(date, 'BUY', 0), type, symbol: undefined, quantity: 0, price: 0, amount, extId: `xtb:XTB|11111111:${date}:${type}` })
    await seedLegacy([legacy('2026-01-05T10:00:00', 'BUY', 20), legacy('2026-02-01T10:00:00', 'SELL', 7), flow('2026-02-10T10:00:00', 'DEPOSIT', 100), flow('2026-02-11T10:00:00', 'WITHDRAWAL', -100)] as any)
    const e = await importFile(file(sheets)).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsDecision)
    expect(e.risk.uncovered).toEqual([{ date: '2026-02-10', type: 'DEPOSIT', symbol: '', amount: 100 }, { date: '2026-02-11', type: 'WITHDRAWAL', symbol: '', amount: -100 }])
    expect(await counts()).toEqual({ tx: 4, legacy: 4, raw: 1 })
  })

  it('wpis późniejszy niż raport w pliku: wstrzymany', async () => {
    const dep = { ...legacy('2026-12-16T10:00:00', 'BUY', 0), type: 'DEPOSIT', symbol: undefined, quantity: 0, amount: 50, extId: 'xtb:XTB|11111111:late' }
    await seedLegacy([legacy('2026-01-05T10:00:00', 'BUY', 20), legacy('2026-02-01T10:00:00', 'SELL', 7), dep] as any)
    const e = await importFile(file(sheets)).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsDecision)
    expect(e.risk.reasons.join(' ')).toMatch(/późniejszych niż raport/)
    expect(await counts()).toEqual({ tx: 3, legacy: 3, raw: 1 })
  })

  it('wymuszenie po decyzji użytkownika zastępuje i mówi o tym', async () => {
    await seedLegacy()
    const held = await importFile(file(sh(emptyCash(), open.slice(0, 7)))).catch(x => x)
    expect(held).toBeInstanceOf(ImportNeedsDecision)
    const msg = await importFile(file(sh(emptyCash(), open.slice(0, 7))), { force: held.consent })
    expect(msg).toMatch(/zastąpiono 2 operacji.*mimo ostrzeżenia/)
    expect(await counts()).toEqual({ tx: 0, legacy: 0, raw: 0 })
  })

  it('pełny, zgodny eksport pokrywający starą historię: zastępuje automatycznie', async () => {
    await seedLegacy()
    const msg = await importFile(file(sheets))
    expect(msg).toMatch(/15 nowych operacji.*stan zgodny.*zastąpiono 2 operacji/)
    expect(await counts()).toEqual({ tx: 15, legacy: 0, raw: 0 })
    // etap 4: import, który zastąpił wcześniejszą historię, jest na liście bez „Cofnij” i z wyjaśnieniem
    const { importJournal, previewImportUndo } = await import('../src/importJournal')
    const [entry] = await importJournal()
    expect(entry).toMatchObject({ canUndo: false, added: 15 })
    expect(entry!.noUndo).toMatch(/zastąpił wcześniejszą historię/)
    expect(await previewImportUndo(entry!.id)).toBeNull()
    // ponowny import tego samego pliku niczego nie gubi ani nie dubluje
    expect(await importFile(file(sheets))).toMatch(/0 nowych operacji \(z 15\)/)
    expect(await db.tx.count()).toBe(15)
  })

  it('bez danych z wersji 0.1 zwykły import nie pyta; pusty plik ≠ „stan zgodny”', async () => {
    const msg = await importFile(file(sh(emptyCash(), open.slice(0, 7))))
    expect(msg).toMatch(/brak danych do porównania/)
    expect(msg).not.toMatch(/stan zgodny/)
  })

  it('weryfikacja #8: większa wpłata w pliku nie przykrywa dwóch mniejszych starych wpisów z tego dnia', async () => {
    const dep = (amount: number) => ({ ...legacy('2026-01-02T09:00:00', 'BUY', 0), type: 'DEPOSIT', symbol: undefined, quantity: 0, price: 0, amount, extId: `xtb:XTB|11111111:dep:${amount}` })
    await seedLegacy([dep(100), dep(200)] as any)
    const e = await importFile(file(sheets)).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsDecision)
    expect(e.risk.uncovered.map((u: any) => u.amount)).toEqual([100, 200])
    expect(await counts()).toEqual({ tx: 2, legacy: 2, raw: 1 })
  })

  it('weryfikacja #8: brak arkusza otwartych pozycji to brak kontroli, nie zgodność – wstrzymany', async () => {
    await seedLegacy([legacy('2026-01-05T10:00:00', 'BUY', 20)])
    const e = await importFile(file(sheets.filter(x => x.sheet !== 'Open Positions'))).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsDecision)
    expect(e.risk.reasons.join(' ')).toMatch(/brak arkusza otwartych pozycji/)
    expect(await counts()).toEqual({ tx: 1, legacy: 1, raw: 1 })
  })

  it('#50: zgoda dla rachunku B nie zmienia rachunku A; zmiana bazy unieważnia zgodę', async () => {
    await seedLegacy()
    const B = 'XTB|22222222'
    await db.accounts.put({ key: B, broker: 'XTB', number: '22222222', label: 'XTB B', wrapper: 'Zwykły' } as any)
    await db.tx.add({ ...legacy('2026-01-05T10:00:00', 'BUY', 5), account: B, extId: 'xtb:XTB|22222222:old' } as any)
    const before = await db.tx.toArray()
    // zgoda wystawiona dla B (układ z ręcznie poprawionym numerem)
    const heldB = await importFile(file(sh(emptyCash(), open.slice(0, 7))), { layout: { number: '22222222' } }).catch(x => x)
    expect(heldB).toBeInstanceOf(ImportNeedsDecision)
    expect(heldB.account).toBe(B)
    expect(heldB.layout).toMatchObject({ number: '22222222', currency: 'PLN', cash: { sheet: 'Cash Operations' } }) // pełny układ zamrożony na karcie
    // ponowienie bez układu trafia w A: zgoda dla B nie wystarcza, nic nie zapisano
    const again = await importFile(file(sh(emptyCash(), open.slice(0, 7))), { force: heldB.consent }).catch(x => x)
    expect(again).toBeInstanceOf(ImportNeedsDecision)
    expect(again.account).toBe(ACC)
    expect(again.risk.reasons[0]).toMatch(/zgoda dotyczyła rachunku 22222222/)
    expect(await db.tx.toArray()).toEqual(before)
    // baza zmieniła się między ostrzeżeniem a potwierdzeniem: zgoda nieważna
    await db.tx.add({ ...legacy('2026-01-06T10:00:00', 'BUY', 1), account: B, extId: 'xtb:XTB|22222222:new' } as any)
    const stale = await importFile(file(sh(emptyCash(), open.slice(0, 7))), { force: heldB.consent, layout: heldB.layout }).catch(x => x)
    expect(stale).toBeInstanceOf(ImportNeedsDecision)
    expect(stale.risk.reasons[0]).toMatch(/zmieniły się od chwili wyświetlenia/)
    expect((await db.tx.toArray()).length).toBe(before.length + 1)
    expect(await db.meta.get('columnAliases')).toBeUndefined()
    // właściwa, aktualna zgoda usuwa tylko wpisy B
    await importFile(file(sh(emptyCash(), open.slice(0, 7))), { force: stale.consent, layout: stale.layout })
    const after = await db.tx.toArray()
    expect(after.filter(t => t.account === ACC)).toEqual(before.filter(t => t.account === ACC))
    expect(after.filter(t => t.account === B)).toEqual([])
  })

  it('#50: wstrzymany import nie zapamiętuje układu kolumn ani nie tworzy rachunku', async () => {
    await db.tx.add({ ...legacy('2026-01-05T10:00:00', 'BUY', 5), account: 'XTB|33333333', extId: 'xtb:XTB|33333333:old' } as any)
    const e = await importFile(file(sh(emptyCash(), open.slice(0, 7))), { layout: { number: '33333333' }, remember: true }).catch(x => x)
    expect(e).toBeInstanceOf(ImportNeedsDecision)
    expect(await db.meta.get('columnAliases')).toBeUndefined()
    expect(await db.accounts.count()).toBe(0)
  })

  // #50, wariant A: zgoda obejmuje także to, co zostanie zapisane – układ z walutą i treść nowej księgi.
  describe('#50: zgoda związana z planem importu', () => {
    const B = 'XTB|22222222'
    const dump = async () => JSON.stringify({ tx: await db.tx.toArray(), raw: await db.raw.toArray(), accounts: await db.accounts.toArray(), meta: await db.meta.toArray(), snapshots: await db.snapshots.toArray(), prices: await db.prices.toArray(), issues: await db.issues.toArray() })
    const seedB = async () => {
      await db.accounts.put({ key: B, broker: 'XTB', number: '22222222', label: 'XTB B', wrapper: 'Zwykły' } as any)
      await db.tx.add({ ...legacy('2026-01-05T10:00:00', 'BUY', 5), account: B, extId: 'xtb:XTB|22222222:old' } as any)
    }
    const partial = () => file(sh(cash, open)) // pełna księga z próbki: 5 operacji, stara historia B jej nie pokrywa

    for (const remember of [true, false]) it(`próba audytora: zgoda dla PLN, ponowienie z walutą EUR – bez zapisu do nowego potwierdzenia (zapamiętaj: ${remember})`, async () => {
      await seedB()
      const held = await importFile(partial(), { layout: { number: '22222222' }, remember }).catch(x => x)
      expect(held).toBeInstanceOf(ImportNeedsDecision)
      expect(held.read).toMatchObject({ number: '22222222', currency: 'PLN' })
      const before = await dump()
      const again = await importFile(partial(), { force: held.consent, layout: { ...held.layout, currency: 'EUR' }, remember }).catch(x => x)
      expect(again).toBeInstanceOf(ImportNeedsDecision)
      expect(again.risk.reasons[0]).toMatch(/sposób jego odczytu \(waluta, kolumny\) zmienił się/)
      expect(again.read.currency).toBe('EUR')
      expect(await dump()).toBe(before)
      // nowa zgoda, wystawiona dla EUR, działa – i zapisuje operacje w EUR świadomie
      await importFile(partial(), { force: again.consent, layout: again.layout, remember })
      expect((await db.tx.where('account').equals(B).toArray()).every(t => t.currency === 'EUR')).toBe(true)
    })

    it('audyt po #150: powody ostrzeżenia zniknęły po zmianie danych w drugiej karcie – stara zgoda nie wystarcza, zapis dopiero po nowym potwierdzeniu', async () => {
      await seedB()
      const held = await importFile(partial(), { layout: { number: '22222222' } }).catch(x => x)
      expect(held).toBeInstanceOf(ImportNeedsDecision)
      expect(held.risk.reasons.length).toBeGreaterThan(0)
      // druga karta usuwa starą historię: ostrzeżenie nie ma już powodów, ale zgoda dotyczyła innego stanu rachunku
      await db.tx.where('account').equals(B).delete()
      const before = await dump()
      const again = await importFile(partial(), { force: held.consent, layout: held.layout, remember: held.remember }).catch(x => x)
      expect(again).toBeInstanceOf(ImportNeedsDecision)
      expect(again.risk.reasons).toEqual(['dane rachunku zmieniły się od chwili wyświetlenia ostrzeżenia'])
      expect(await dump()).toBe(before)
      // potwierdzenie wystawione dla stanu PO zmianie zapisuje; komunikat nie mówi o wymuszeniu, bo ostrzeżenia już nie ma
      const msg = await importFile(partial(), { force: again.consent, layout: again.layout, remember: again.remember })
      expect(msg).not.toMatch(/mimo ostrzeżenia/)
      expect(await db.tx.where('account').equals(B).count()).toBeGreaterThan(0)
      // świeży import bez zgody i bez powodów przechodzi jak dotąd
      await db.tx.where('account').equals(B).delete(); await db.raw.clear()
      expect(await importFile(partial(), { layout: { number: '22222222' } })).toEqual(expect.any(String))
    })

    it('bez zmian: jedno potwierdzenie wystarcza, także dla pliku rozpoznanego automatycznie; układ automatyczny nie staje się zapamiętanym mapowaniem', async () => {
      await seedLegacy()
      const held = await importFile(file(sh(emptyCash(), open.slice(0, 7)))).catch(x => x)
      expect(held).toBeInstanceOf(ImportNeedsDecision)
      expect(held.remember).toBe(false)
      expect(await importFile(file(sh(emptyCash(), open.slice(0, 7))), { force: held.consent, layout: held.layout, remember: held.remember })).toMatch(/zastąpiono 2 operacji/)
      expect(await db.meta.get('columnAliases')).toBeUndefined()
    })

    it('zmiana zapamiętanego mapowania kolumn między ostrzeżeniem a potwierdzeniem: karta używa zamrożonego układu, a ponowienie bez niego wymaga nowej zgody', async () => {
      await seedLegacy()
      const held = await importFile(file(sh(emptyCash(), open.slice(0, 7)))).catch(x => x)
      const before = await dump()
      // inna karta zapamiętała w międzyczasie inne mapowanie kolumn dla tego formatu
      const col = Object.keys(held.layout.cash.cols)[0]
      const moved = { ...held.layout, cash: { ...held.layout.cash, cols: { ...held.layout.cash.cols, [col]: held.layout.cash.cols[col] + 1 } } }
      const other = await importFile(file(sh(emptyCash(), open.slice(0, 7))), { force: held.consent, layout: moved }).catch(x => x)
      expect(other).toBeInstanceOf(ImportNeedsDecision)
      expect(other.risk.reasons[0]).toMatch(/sposób jego odczytu/)
      expect(await dump()).toBe(before)
      // ta sama karta, zamrożony układ: przechodzi jednym potwierdzeniem
      expect(await importFile(file(sh(emptyCash(), open.slice(0, 7))), { force: held.consent, layout: held.layout, remember: held.remember })).toMatch(/zastąpiono 2 operacji/)
    })

    it('podmiana treści pliku przy tej samej nazwie: zgoda nieważna, pełny stan bez różnic', async () => {
      await seedB()
      const held = await importFile(partial(), { layout: { number: '22222222' } }).catch(x => x)
      expect(held).toBeInstanceOf(ImportNeedsDecision)
      const before = await dump()
      const changed = cash.map(r => [...r]); const last = changed[changed.length - 1]
      const k = last.findIndex(c => typeof c === 'number'); last[k] = (last[k] as number) + 1
      const again = await importFile(file(sh(changed, open)), { force: held.consent, layout: held.layout }).catch(x => x)
      expect(again).toBeInstanceOf(ImportNeedsDecision)
      expect(again.risk.reasons[0]).toMatch(/zgoda dotyczyła innej treści/)
      expect(await dump()).toBe(before)
    })

    it('zgoda bez skrótu planu (np. z karty otwartej przed aktualizacją) nie wystarcza', async () => {
      await seedLegacy()
      const held = await importFile(file(sh(emptyCash(), open.slice(0, 7)))).catch(x => x)
      const { plan: _p, ...old } = held.consent
      const e = await importFile(file(sh(emptyCash(), open.slice(0, 7))), { force: old as any, layout: held.layout }).catch(x => x)
      expect(e).toBeInstanceOf(ImportNeedsDecision)
      expect(await counts()).toEqual({ tx: 2, legacy: 2, raw: 1 })
    })
  })
})

