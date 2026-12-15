import type { Tx, XtbClosed, XtbCash, XtbLot } from './types'

/** Klucz z licznikiem wystąpień: ten sam rekord może legalnie wystąpić kilka razy w jednym pliku. */
export function keyed<T>(items: T[], key: (t: T) => string): [string, T][] {
  const seen: Record<string, number> = {}
  return items.map(t => { const k = key(t); seen[k] = (seen[k] ?? 0) + 1; return [`${k}#${seen[k]}`, t] })
}
export const closedKey = (t: XtbClosed) => ['c', t.positionId, t.openTime, t.closeTime, t.quantity, t.saleValue].join('|')
export const cashKey = (e: XtbCash) => ['m', e.kind, e.time, e.amount, e.symbol, e.comment].join('|')

const CASH: Record<string, Tx['type']> = { dividend: 'DIVIDEND', withholding_tax: 'WHT', interest: 'INTEREST', interest_tax: 'INTEREST_TAX',
  deposit: 'DEPOSIT', withdrawal: 'WITHDRAWAL', fee: 'FEE' }

/**
 * Odtwarza transakcje XTB: każdy zamknięty fragment i każdy otwarty lot to kupno z datą/ceną otwarcia,
 * zamknięcia to sprzedaże. FIFO liczymy sami, niezależnie od lotów wybranych przez XTB.
 */
export function rebuildXtb(account: string, currency: string, closed: XtbClosed[], lots: XtbLot[], cash: XtbCash[]): Tx[] {
  const rows: Tx[] = []
  const base = { account, currency, fee: 0, amount: 0, source: 'xtb' as const }
  for (const d of closed) {
    rows.push({ ...base, date: d.openTime, type: 'BUY', symbol: d.symbol, name: d.name, quantity: d.quantity, price: d.purchaseValue / d.quantity, note: `poz. ${d.positionId}` })
    rows.push({ ...base, date: d.closeTime, type: 'SELL', symbol: d.symbol, name: d.name, quantity: d.quantity, price: d.saleValue / d.quantity,
      fee: d.commission, note: `poz. ${d.positionId}; wynik XTB ${d.profit.toFixed(2)}` })
  }
  for (const l of lots)
    rows.push({ ...base, date: l.openTime, type: 'BUY', symbol: l.symbol, name: l.name, quantity: l.quantity, price: l.cost / l.quantity, note: `poz. ${l.positionId} (otwarta)` })
  for (const e of cash) {
    const t = CASH[e.kind]
    if (t) rows.push({ ...base, date: e.time, type: t, symbol: e.symbol, quantity: 0, price: 0, amount: e.amount, note: e.comment })
  }
  return rows
}
