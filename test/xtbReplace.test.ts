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

beforeEach(async () => { await Promise.all([db.tx.clear(), db.raw.clear(), db.accounts.clear(), db.issues.clear(), db.prices.clear()]) })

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
    const msg = await importFile(file(sh(emptyCash(), open.slice(0, 7))), { force: true })
    expect(msg).toMatch(/zastąpiono 2 operacji.*mimo ostrzeżenia/)
    expect(await counts()).toEqual({ tx: 0, legacy: 0, raw: 0 })
  })

  it('pełny, zgodny eksport pokrywający starą historię: zastępuje automatycznie', async () => {
    await seedLegacy()
    const msg = await importFile(file(sheets))
    expect(msg).toMatch(/15 nowych operacji.*stan zgodny.*zastąpiono 2 operacji/)
    expect(await counts()).toEqual({ tx: 15, legacy: 0, raw: 0 })
    // ponowny import tego samego pliku niczego nie gubi ani nie dubluje
    expect(await importFile(file(sheets))).toMatch(/0 nowych operacji \(z 15\)/)
    expect(await db.tx.count()).toBe(15)
  })

  it('bez danych z wersji 0.1 zwykły import nie pyta; pusty plik ≠ „stan zgodny”', async () => {
    const msg = await importFile(file(sh(emptyCash(), open.slice(0, 7))))
    expect(msg).toMatch(/brak danych do porównania/)
    expect(msg).not.toMatch(/stan zgodny/)
  })
})
