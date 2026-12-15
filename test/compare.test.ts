// Test zgodności z wersją Python na prawdziwych eksportach (pliki w test/data – NIE commitować).
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import readXlsxU from 'read-excel-file/universal-single-thread'
const readXlsx = (p: string) => readXlsxU(new Blob([readFileSync(p)]))
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { parseXtb, detectXtb } from '../src/core/parsers/xtb'
import { parsePko, parseMbank, linesFromItems, detectPko, detectMbank } from '../src/core/parsers/pdf'
import { rebuildXtb, keyed, closedKey, cashKey } from '../src/core/xtbRebuild'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { parseCsv, TEMPLATE } from '../src/core/parsers/csv'
import { splitQtyPrice } from '../src/core/num'

const DIR = 'test/data'
const has = existsSync(`${DIR}/expected.json`)
// Oczekiwane wartości z wersji referencyjnej trzymamy obok prywatnych plików (poza repozytorium).
const X = has ? JSON.parse(readFileSync(`${DIR}/expected.json`, 'utf8')) : {}

async function pdfText(path: string) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)) }).promise
  const pages: string[] = []
  for (let i = 1; i <= doc.numPages; i++) pages.push(linesFromItems((await (await doc.getPage(i)).getTextContent()).items as any))
  return pages.join('\n')
}

describe('num', () => {
  it('rozdziela ilość i kurs', () => {
    expect(splitQtyPrice(['94', '94', '0', '302,90'], 28472.6)).toMatchObject({ qty: 94, price: 302.9 })
    expect(splitQtyPrice(['1', '200', '10,43'], 12516)).toMatchObject({ qty: 1200, price: 10.43 })
    expect(splitQtyPrice(['48', '88,36'], 17583.5, 4)).toMatchObject({ qty: 48, price: 88.36 })
  })
  it('CSV szablon', () => {
    const r = parseCsv(TEMPLATE)
    expect(r).toHaveLength(4)
    expect(r[1]).toMatchObject({ type: 'SELL', quantity: 40, price: 66.1, fee: 7.9 })
  })
})

describe.skipIf(!has)('zgodność z wersją Python', () => {
  it('XTB + PDF', async () => {
    const tx: any[] = []
    const prices = new Map()
    const snaps: any[] = []
    for (const f of readdirSync(DIR).filter(f => f !== 'expected.json')) {
      const p = `${DIR}/${f}`
      if (f.endsWith('.xlsx')) {
        const sheets = await readXlsx(p) as any
        expect(detectXtb(sheets)).toBe(true)
        const x = parseXtb(sheets, f)
        const closed = keyed(x.closed, closedKey).map(([, v]) => v)
        const cash = keyed(x.cash, cashKey).map(([, v]) => v)
        tx.push(...rebuildXtb(`XTB|${x.number}`, x.currency, closed, x.lots, cash))
        for (const pos of x.snapshot.positions) prices.set(pos.symbol, { symbol: pos.symbol, price: pos.value / pos.quantity, currency: pos.valueCurrency, asOf: x.asOf, source: 'XTB' })
      } else if (f.endsWith('.pdf')) {
        const t = await pdfText(p)
        snaps.push(detectPko(t) ? parsePko(t) : detectMbank(t) ? parseMbank(t) : null)
      }
    }
    const fx = new FX({}, X.fxFallback, null)
    const accounts = new Map()
    const e = new TaxEngine(tx.map((t, i) => ({ ...t, id: i })), accounts, fx, prices, [])
    const p = e.pit38(X.year)
    expect(p.income).toBeCloseTo(X.income, 1)
    expect(p.taxSales).toBe(X.taxSales)
    expect(p.taxDividends).toBe(X.taxDividends)
    for (const [acc, v] of Object.entries(X.incomeByAccount as Record<string, number>))
      expect(e.sales.filter(s => s.account === acc && s.year === X.year).reduce((a, s) => a + s.income, 0)).toBeCloseTo(v, 1)
    expect(e.holdings().map(x => x.symbol).sort()).toEqual(X.holdings)
    for (const s of snaps) {
      const want = X.snapshots[s.broker]
      expect(s.positions).toHaveLength(want.count)
      expect(s.positions.reduce((a: number, x: any) => a + x.value, 0)).toBeCloseTo(want.total, 1)
    }
  })
})
