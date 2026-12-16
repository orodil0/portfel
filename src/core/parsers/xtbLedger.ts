import type { ImportProblem, Tx, TxType } from '../types'
import type { Sheet } from './xtb'

/** Eksport XTB (xStation → Historia → xlsx, pełny zakres dat) jako księga transakcji.
 *  Źródłem jest arkusz „Cash Operations”: każda operacja ma unikalne ID, więc ponowny lub nakładający się
 *  import niczego nie dubluje i niczego nie gubi. Kwoty w walucie rachunku.
 *  „Open Positions” służy tylko do kontroli: stan z księgi musi się zgadzać ze stanem w raporcie. */

export interface XtbLedger {
  number: string
  currency: string
  asOf: string
  /** Czy plik podaje datę raportu (bez niej asOf = chwila importu, a stan raportowy nie jest zapisywany). */
  asOfKnown: boolean
  tx: Tx[]
  /** Stan pozycji według raportu XTB (do uzgodnienia z księgą na tę samą chwilę). */
  reported: Record<string, number>
  /** Wycena otwartych pozycji z raportu XTB (w walucie rachunku) – źródło bieżących cen. */
  values: Record<string, { value: number; volume: number; name: string }>
  /** Saldo gotówki według wiersza „Total”. */
  reportedCash: number | null
  unknown: ImportProblem[]
}

const str = (x: unknown) => (x === null || x === undefined ? '' : String(x).trim())
const num = (x: unknown) => (x === null || x === undefined || x === '' ? 0 : Number(x))
const isDate = (x: unknown): x is Date => x instanceof Date && !isNaN(x.getTime())
const colMap = (row: unknown[]) => Object.fromEntries(row.map((c, j) => [str(c), j]).filter(([c]) => c))
const headerAt = (rows: unknown[][], first: string, second?: string) => rows.findIndex(r => str(r?.[0]) === first && (!second || str(r?.[1]) === second))

/** „OPEN BUY SCW.PL 10 @ 251.00”, „CLOSE BUY 7/9 @ 272.00” (ticker bywa pominięty; 7 z lotu 9). */
const TRADE = /^(OPEN|CLOSE) (BUY|SELL)(?: (\S+))? ([\d.]+)(?:\/([\d.]+))? @ ([\d.]+)$/

type Kind = { type: TxType; note?: string }
const KINDS: Record<string, Kind> = {
  'deposit': { type: 'DEPOSIT' },
  'withdrawal': { type: 'WITHDRAWAL' },
  'subaccount transfer': { type: 'TRANSFER', note: 'przelew między podkontami XTB' },
  'transfer': { type: 'TRANSFER', note: 'przewalutowanie między rachunkami XTB' },
  'dividend': { type: 'DIVIDEND' },
  'withholding tax': { type: 'WHT' },
  'free funds interest': { type: 'INTEREST' },
  'free funds interest tax': { type: 'INTEREST_TAX' },
  'sec fee': { type: 'FEE', note: 'opłata SEC (USA)' },
  'tax iftt': { type: 'FEE', note: 'podatek od transakcji finansowych (FTT)' },
  'correction': { type: 'FEE', note: 'korekta opłaty' },
}

export function parseXtbLedger(sheets: Sheet[], fileName = ''): XtbLedger {
  const get = (n: string) => sheets.find(s => s.sheet === n)?.data ?? []
  const op = get('Open Positions'), co = get('Cash Operations')
  const number = str(op.find(r => str(r?.[0]) === 'Account number')?.[1]) || (/_(\d+)_/.exec(fileName)?.[1] ?? '')
  let currency = /^([A-Z]{3})_/.exec(fileName.split('/').pop() ?? '')?.[1] ?? ''
  for (const r of op) if (str(r?.[1]) === 'Open position value' && str(r?.[3])) currency ||= str(r[3])
  const asOfCell = op.find(r => str(r?.[0]).startsWith('Data as of'))?.[1]
  const asOf = isDate(asOfCell) ? asOfCell.toISOString() : new Date().toISOString()
  const account = `XTB|${number}`

  const tx: Tx[] = [], unknown: XtbLedger['unknown'] = []
  let reportedCash: number | null = null
  const h = headerAt(co, 'Type')
  if (h >= 0) {
    const c = colMap(co[h])
    for (let i = h + 1; i < co.length; i++) {
      const r = co[i]
      const kind = str(r?.[0]), lower = kind.toLowerCase()
      if (lower === 'total') { reportedCash = num(r[c['Amount']]); continue }
      if (!kind || !isDate(r[c['Time']])) continue
      const date = (r[c['Time']] as Date).toISOString(), amount = num(r[c['Amount']]), comment = str(r[c['Comment']])
      const symbol = str(r[c['Ticker']]) || undefined, name = str(r[c['Instrument']]) || undefined
      const product = str(r[c['Product']]), id = str(r[c['ID']])
      const where = `Cash Operations, wiersz ${i + 1}${id ? `, ID ${id}` : ''}`
      const raw = (r ?? []).map(x => isDate(x) ? x.toISOString().slice(0, 19).replace('T', ' ') : str(x)).join(' | ')
      const prob = { where, date, symbol: symbol ?? name, amount, currency, raw }
      const base = { account, date, symbol, name, currency, fee: 0, source: 'xtb' as const, extId: `xtb:${number}:${id}` }
      if (lower === 'stock purchase' || lower === 'stock sell') {
        const m = TRADE.exec(comment)
        if (!m) { unknown.push({ ...prob, level: 'error', reason: `nie rozpoznano opisu transakcji „${comment}” – brak ilości lub ceny` }); continue }
        const qty = Number(m[4]), sell = m[1] === 'CLOSE'
        tx.push({ ...base, type: sell ? 'SELL' : 'BUY', symbol: symbol ?? m[3], quantity: qty, price: Math.abs(amount) / qty, amount: 0,
          note: [product === 'Investment Plans' ? 'Plan inwestycyjny' : '', `pozycja ${str(r[c['Position ID']])}`].filter(Boolean).join(' · ') })
        continue
      }
      const k = KINDS[lower]
      if (!k) { unknown.push({ ...prob, level: 'warning', extId: base.extId, reason: `nieznany typ operacji XTB „${kind}” – zaimportowano jako ${amount < 0 ? 'opłatę' : 'odsetki'}, sprawdź` }); tx.push({ ...base, type: amount < 0 ? 'FEE' : 'INTEREST', quantity: 0, price: 0, amount, note: `nieznany typ XTB: ${kind}` }); continue }
      tx.push({ ...base, type: k.type, quantity: 0, price: 0, amount, note: [k.note, comment].filter(Boolean).join(' · ').slice(0, 160) })
    }
  }

  const reported: Record<string, number> = {}
  const values: XtbLedger['values'] = {}
  const ho = headerAt(op, 'Product', 'Instrument/Position')
  if (ho >= 0) {
    const c = colMap(op[ho])
    for (const r of op.slice(ho + 1)) if (str(r?.[c['Category']])) {
      const t = str(r[c['Ticker']])
      reported[t] = (reported[t] ?? 0) + num(r[c['Volume']])
      const v = values[t] ?? { value: 0, volume: 0, name: str(r[c['Instrument/Position']]) }
      v.value += num(r[c['Value']]); v.volume += num(r[c['Volume']]); values[t] = v
    }
  }
  return { number, currency, asOf, asOfKnown: isDate(asOfCell), tx, reported, values, reportedCash, unknown }
}

/** Uzgodnienie na tę samą chwilę (koniec eksportu): ilości z księgi vs raport XTB, saldo gotówki vs „Total”. */
export function reconcileXtb(l: XtbLedger) {
  const qty: Record<string, number> = {}
  let cash = 0
  for (const t of l.tx) {
    if (t.type === 'BUY') { qty[t.symbol!] = (qty[t.symbol!] ?? 0) + t.quantity; cash -= t.quantity * t.price }
    else if (t.type === 'SELL') { qty[t.symbol!] = (qty[t.symbol!] ?? 0) - t.quantity; cash += t.quantity * t.price }
    else cash += t.amount
  }
  const symbols = new Set([...Object.keys(qty), ...Object.keys(l.reported)])
  const diffs = [...symbols].map(s => ({ symbol: s, ledger: +(qty[s] ?? 0).toFixed(6), reported: l.reported[s] ?? 0 }))
    .filter(d => Math.abs(d.ledger - d.reported) > 1e-6)
  return { diffs, cash: +cash.toFixed(2), reportedCash: l.reportedCash, cashDiff: l.reportedCash === null ? null : +(cash - l.reportedCash).toFixed(2) }
}

/** Ocena, czy import może bezpiecznie zastąpić dane XTB z wersji 0.1 (audyt #8, wariant właściciela). */
export interface XtbReplaceRisk {
  oldCount: number
  rawCount: number
  oldRange: [string, string] | null
  fileRange: [string, string] | null
  /** Stare wpisy (każdego typu), których nie ma w pliku: dzień + typ + papier + ilość lub kwota. */
  uncovered: { date: string; type: string; symbol: string; quantity?: number; amount?: number }[]
  /** Powody wątpliwości; pusta lista = zastąpienie bezpieczne. */
  reasons: string[]
}

const day = (d: string) => d.slice(0, 10)
const range = (tx: Tx[]): [string, string] | null => tx.length ? [day(tx.reduce((a, t) => t.date < a ? t.date : a, tx[0].date)), day(tx.reduce((a, t) => t.date > a ? t.date : a, tx[0].date))] : null

/**
 * Zastąpienie starej historii wymaga dowodu kompletności nowej: plik ma operacje, saldo kontrolne istnieje
 * i zgadza się, pozycje zgadzają się z raportem, a każda stara operacja kupna/sprzedaży ma odpowiednik w pliku.
 * Brak danych do porównania NIE oznacza zgodności.
 */
export function xtbReplaceRisk(old: Tx[], rawCount: number, l: XtbLedger, r = reconcileXtb(l)): XtbReplaceRisk {
  const reasons: string[] = []
  const trade = (t: Tx) => t.type === 'BUY' || t.type === 'SELL'
  /** Suma ilości (kupno/sprzedaż) albo kwot (pozostałe typy) na klucz dzień|typ|papier. */
  const sums = (tx: Tx[]) => {
    const m = new Map<string, number>()
    for (const t of tx) { const k = `${day(t.date)}|${t.type}|${t.symbol ?? ''}`; m.set(k, (m.get(k) ?? 0) + (trade(t) ? t.quantity : t.amount)) }
    return m
  }
  const have = sums(l.tx)
  const uncovered: XtbReplaceRisk['uncovered'] = []
  for (const [k, v] of sums(old)) {
    const [date, type, symbol] = k.split('|'), h = have.get(k) ?? 0
    const isTrade = type === 'BUY' || type === 'SELL'
    const missing = isTrade ? v - h : (Math.sign(h) === Math.sign(v) ? Math.sign(v) * Math.max(0, Math.abs(v) - Math.abs(h)) : v)
    if (Math.abs(missing) < (isTrade ? 1e-6 : 0.01)) continue
    uncovered.push(isTrade ? { date, type, symbol, quantity: +missing.toFixed(6) } : { date, type, symbol, amount: +missing.toFixed(2) })
  }
  const asOfDay = day(l.asOf)
  const after = old.filter(t => day(t.date) > asOfDay)
  if (old.length || rawCount) {
    if (!l.tx.length) reasons.push('plik nie zawiera żadnych operacji')
    if (r.cashDiff === null) reasons.push('brak salda kontrolnego (wiersz Total) – nie da się sprawdzić kompletności')
    else if (Math.abs(r.cashDiff) >= 0.01) reasons.push(`saldo gotówki z pliku różni się od raportu XTB o ${r.cashDiff}`)
    if (r.diffs.length) reasons.push(`liczba papierów nie zgadza się z raportem (${r.diffs.map(d => d.symbol).join(', ')})`)
    if (uncovered.length) reasons.push(`${uncovered.length} dotychczasowych wpisów (operacje lub przepływy gotówki) nie ma w pliku`)
    if (after.length) reasons.push(`${after.length} dotychczasowych wpisów jest późniejszych niż raport w pliku (${asOfDay})`)
    const o = range(old), f = range(l.tx)
    if (o && f && o[0] < f[0]) reasons.push(`plik zaczyna się ${f[0]}, a dotychczasowa historia ${o[0]}`)
  }
  return { oldCount: old.length, rawCount, oldRange: range(old), fileRange: range(l.tx), uncovered, reasons }
}
