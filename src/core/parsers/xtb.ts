import type { XtbImport, XtbClosed, XtbCash, XtbLot, SnapshotPos } from '../types'
import { iso } from '../num'

export type Sheet = { sheet: string; data: unknown[][] }
const NEED = ['Closed Positions', 'Cash Operations', 'Open Positions']

export const detectXtb = (sheets: Sheet[]) => NEED.every(n => sheets.some(s => s.sheet === n))

const f = (x: unknown) => (x === null || x === undefined || x === '' ? 0 : Number(x))
const isDate = (x: unknown): x is Date => x instanceof Date && !isNaN(x.getTime())
const str = (x: unknown) => (x === null || x === undefined ? '' : String(x))
const pid = (x: unknown) => (x === null || x === undefined || x === '' ? '' : String(Math.round(Number(x))))

function headerIdx(rows: unknown[][], first: string, second?: string) {
  let idx = -1
  rows.forEach((r, i) => { if (r && r[0] === first && (!second || r[1] === second)) idx = i })
  return idx
}
const colMap = (row: unknown[]) => Object.fromEntries(row.map((c, j) => [str(c), j]).filter(([c]) => c))

const KINDS: Record<string, string> = {
  'dividend': 'dividend', 'withholding tax': 'withholding_tax', 'free funds interest': 'interest',
  'free funds interest tax': 'interest_tax', 'deposit': 'deposit', 'withdrawal': 'withdrawal', 'sec fee': 'fee',
  'stock purchase': 'buy', 'stock sell': 'sell', 'subaccount transfer': 'transfer',
}

/** Eksport XTB (xStation → Historia konta → xlsx). Kwoty w walucie rachunku. */
export function parseXtb(sheets: Sheet[], fileName = ''): XtbImport {
  const get = (n: string) => sheets.find(s => s.sheet === n)!.data
  const op = get('Open Positions')
  const number = str(op[0]?.[1])
  let currency = /^([A-Z]{3})_/.exec(fileName)?.[1] ?? ''
  for (const r of op) if (r?.[1] === 'Open position value' && r[3]) currency ||= str(r[3])
  const asOf = isDate(op[2]?.[1]) ? iso(op[2][1] as Date) : new Date().toISOString()

  const positions: SnapshotPos[] = []
  const lots: XtbLot[] = []
  const h = headerIdx(op, 'Product', 'Instrument/Position')
  if (h >= 0) {
    const c = colMap(op[h])
    const names: Record<string, string> = {}
    for (const r of op.slice(h + 1)) {
      if (!r?.[0]) continue
      const cat = str(r[c['Category']])
      const sym = str(r[c['Ticker']])
      const value = f(r[c['Value']]), gp = f(r[c['Gross Profit']]), qty = f(r[c['Volume']])
      if (cat) {
        names[sym] = str(r[c['Instrument/Position']])
        positions.push({ symbol: sym, name: names[sym], quantity: qty, price: null, currency, value, valueCurrency: currency,
          cost: value - gp, category: cat, section: str(r[c['Product']]) })
      } else if (isDate(r[c['Open time (UTC)']])) {
        lots.push({ symbol: sym, name: names[sym] ?? sym, positionId: str(r[c['Instrument/Position']]), quantity: qty,
          openTime: iso(r[c['Open time (UTC)']] as Date), cost: value - gp, value })
        const p = positions.find(p => p.symbol === sym)
        if (p && p.price === null && r[c['Current price']] !== '' && r[c['Current price']] != null) p.price = f(r[c['Current price']])
      }
    }
  }

  const closed: XtbClosed[] = []
  const cp = get('Closed Positions')
  const hc = headerIdx(cp, 'Instrument')
  if (hc >= 0) {
    const c = colMap(cp[hc])
    for (const r of cp.slice(hc + 1)) {
      if (!r?.[c['Ticker']] || !isDate(r[c['Close Time (UTC)']])) continue
      closed.push({ symbol: str(r[c['Ticker']]), name: str(r[c['Instrument']]), quantity: f(r[c['Volume']]),
        openTime: iso(r[c['Open Time (UTC)']] as Date), closeTime: iso(r[c['Close Time (UTC)']] as Date),
        purchaseValue: f(r[c['Purchase Value']]), saleValue: f(r[c['Sale Value']]), commission: f(r[c['Commission']]),
        profit: f(r[c['Profit/Loss']]), positionId: pid(r[c['Position ID']]) })
    }
  }

  const cash: XtbCash[] = []
  const co = get('Cash Operations')
  const hm = headerIdx(co, 'Type')
  if (hm >= 0) {
    const c = colMap(co[hm])
    for (const r of co.slice(hm + 1)) {
      if (!r?.[0] || !isDate(r[c['Time']])) continue
      cash.push({ kind: KINDS[str(r[0]).trim().toLowerCase()] ?? 'other', time: iso(r[c['Time']] as Date),
        amount: f(r[c['Amount']]), symbol: str(r[c['Ticker']]) || undefined, comment: str(r[c['Comment']]) || undefined })
    }
  }
  const account = `XTB|${number}`
  return { number, currency, asOf, closed, cash, lots,
    snapshot: { account, broker: 'XTB', number, asOf, positions } }
}
