import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Sheet } from '../src/core/parsers/xtb'
import { sheets } from './fixtures/xtbSample'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async (f: { sheets: Sheet[] }) => f.sheets }))
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db, setMeta } = await import('../src/db')
const { importFile } = await import('../src/importer')
const { buildModel, reconcile, reconIssues } = await import('../src/model')
const { reportState } = await import('../src/core/reports')
const { performance } = await import('../src/core/performance')
const file = (s: Sheet[]) => ({ name: 'PLN_11111111.xlsx', size: 1, lastModified: 0, sheets: s }) as unknown as File

beforeEach(async () => { await Promise.all([db.tx.clear(), db.raw.clear(), db.accounts.clear(), db.issues.clear(), db.prices.clear(), db.snapshots.clear()]); await setMeta('fxFallback', { EUR: 4.3, USD: 4 }) })

describe('#9 B: stan z raportu XTB obok bieżącej wyceny', () => {
  it('przykład audytora: papiery 3 000 + gotówka 391,07 = 3 391,07 zł na datę raportu; bieżąca wycena 3 391,07', async () => {
    await importFile(file(sheets))
    const m = await buildModel()
    const s = m.snapshots.find(x => x.account === 'XTB|11111111')!
    expect(s.asOf.slice(0, 10)).toBe('2026-12-15')
    const r = reportState(s, m.engine, m.fx)
    expect([r.securities, r.cash, r.total]).toEqual([3000, 391.07, 3391.07])
    const p = performance(m.engine, m.tx, m.holdings, m.fx, () => true, '2026-12-16', m.reports)
    expect(p.endValue).toBeCloseTo(3391.07)
    expect(p.missingPrices).toBe(0)
    expect(reconIssues(reconcile(m))).toEqual([]) // stan z raportu zgodny z historią – brak banera
  })

  it('starszy raport nie nadpisuje nowszej ceny; ręczna cena z tą samą datą wygrywa', async () => {
    await db.prices.put({ symbol: 'AAA.PL', price: 999, currency: 'PLN', asOf: '2026-12-15T16:00:00.000Z', source: 'ręcznie' })
    await importFile(file(sheets))
    expect((await db.prices.get('AAA.PL'))!.price).toBe(999)
    await db.prices.put({ symbol: 'AAA.PL', price: 250, currency: 'PLN', asOf: '2026-12-20T00:00:00.000Z', source: 'notowania' })
    await importFile(file(sheets))
    expect((await db.prices.get('AAA.PL'))!.price).toBe(250)
  })
})
