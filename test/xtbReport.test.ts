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

  const noValue = (rows: unknown[][], empty = false) => { const h = rows.findIndex(r => r.includes('Value')), c = rows[h].indexOf('Value')
    return rows.map((r, i) => i < h ? r : empty ? r.map((x, j) => i > h && j === c ? '' : x) : r.filter((_, j) => j !== c)) }
  const withOpen = (o: unknown[][]) => sheets.map(x => x.sheet === 'Open Positions' ? { ...x, data: o } : x)
  for (const [label, empty] of [['bez kolumny Value', false], ['z pustą komórką wartości', true]] as const)
    it(`raport ${label}: zostaje liczba sztuk, 1 brak ceny, w tabeli cen nie ma ceny 0`, async () => {
      const { open } = await import('./fixtures/xtbSample')
      await importFile(file(withOpen(noValue(open, empty))))
      const m = await buildModel()
      expect(await db.prices.get('AAA.PL')).toBeUndefined()
      const p = performance(m.engine, m.tx, m.holdings, m.fx, () => true, '2026-12-16', m.reports)
      expect(p.endValue).toBeCloseTo(391.07)
      expect(p.missingPrices).toBe(1)
      const s = m.snapshots.find(x => x.account === 'XTB|11111111')!
      expect(s.positions.map(x => [x.symbol, x.quantity, x.noPrice])).toEqual([['AAA.PL', 13, true]])
      expect(reportState(s, m.engine, m.fx).securities).toBeNull() // stan z raportu: wartość papierów nieznana, nie 0 zł
    })
  it('raport bez wartości nie zastępuje poprawnej ceny zapisanej wcześniej', async () => {
    const { open } = await import('./fixtures/xtbSample')
    await db.prices.put({ symbol: 'AAA.PL', price: 300, currency: 'PLN', asOf: '2026-12-10T00:00:00.000Z', source: 'notowania' })
    await importFile(file(withOpen(noValue(open))))
    expect((await db.prices.get('AAA.PL'))!.price).toBe(300)
    const m = await buildModel()
    expect(performance(m.engine, m.tx, m.holdings, m.fx, () => true, '2026-12-16', m.reports).endValue).toBeCloseTo(13 * 300 + 391.07)
  })
  it('D3: rachunek bez historii, raport 10 × 100 zł, nowsze notowanie 120 zł → stan z raportu 1 000 zł, bieżąca wycena 1 200 zł', async () => {
    const A = 'D|a'
    await db.accounts.put({ key: A, broker: 'D', number: 'a', label: 'Alfa', wrapper: 'Zwykły' })
    const snap = { account: A, broker: 'D', number: 'a', asOf: '2026-12-01T12:00:00.000Z', cash: 0, positions: [
      { symbol: 'QQQ', name: 'QQQ', quantity: 10, price: 100, currency: 'PLN', value: 1000, valueCurrency: 'PLN', cost: null },
      { symbol: 'Lokata', name: 'Lokata', quantity: 1, price: 500, currency: 'PLN', value: 500, valueCurrency: 'PLN', cost: null, category: 'Aktywo (kwota)' }] }
    await db.snapshots.put(snap as any)
    await db.prices.bulkPut([{ symbol: 'QQQ', price: 120, currency: 'PLN', asOf: '2026-12-10', source: 'notowania' }, { symbol: 'Lokata', price: 9, currency: 'PLN', asOf: '2026-12-10', source: 'notowania' }])
    const m = await buildModel()
    const h = m.holdings.find(x => x.symbol === 'QQQ')!
    expect([h.value, h.price, h.priceAsOf]).toEqual([1200, 120, '2026-12-10'])
    expect(m.holdings.find(x => x.symbol === 'Lokata')!.value).toBe(500) // aktywo kwotowe zostaje przy kwocie z raportu
    expect(reportState(m.snapshots[0], m.engine, m.fx).securities).toBe(1500)
    await db.prices.put({ symbol: 'QQQ', price: 90, currency: 'PLN', asOf: '2026-11-20', source: 'notowania' }) // starsze niż raport – bez wpływu
    expect((await buildModel()).holdings.find(x => x.symbol === 'QQQ')!.value).toBe(1000)
  })
})
