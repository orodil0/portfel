import { qtyAfter, txOrder } from '../lots'
import type { ImportProblem, Tx } from '../types'

/** mBank eMakler: eksporty CSV „Historia transakcji” i „Historia finansowa” (cp1250, separator „;”).
 *  Transakcje dają kupna i sprzedaże. Historia finansowa daje wpłaty, wypłaty i dywidendy;
 *  blokady, odblokowania i rozliczenia zleceń („WYC: … PW:”) to te same transakcje widziane od strony gotówki, więc są pomijane.
 *  Eksport nie ma identyfikatorów operacji: klucz = pełna treść wiersza + numer wystąpienia w pliku
 *  (dwa identyczne wiersze to dwie operacje, ponowny import tego samego pliku nic nie dodaje). */

export type MbankKind = 'transakcje' | 'finanse'
export interface MbankFile {
  kind: MbankKind
  number: string
  from: string; to: string
  tx: Tx[]
  /** Suma wszystkich kwot historii finansowej = zmiana salda gotówki w okresie (do uzgodnienia). */
  cashDelta: number
  ikze: boolean
  skipped: number
  unknown: ImportProblem[]
}

const plNum = (s: string) => Number(s.replace(/\s| /g, '').replace(',', '.'))
const lines = (text: string) => text.replace(/\r/g, '').split('\n')
const after = (ls: string[], label: string) => { const i = ls.findIndex(l => l.trim() === label); return i >= 0 ? (ls[i + 1] ?? '').trim() : '' }
/** „IQQH GR ETF” w historii = „IQQH” w raporcie portfela: symbol bez sufiksu rynku, pełna nazwa zostaje w `name`. */
export const mbankSymbol = (paper: string) => paper.replace(/ [A-Z]{2} ETF$/, '').trim()
const ymd = (d: string) => { const [dd, mm, yy] = d.split('.'); return `${yy}-${mm}-${dd}` }

/** Czas lokalny Warszawy → ISO UTC (z uwzględnieniem czasu letniego). */
export function warsawIso(date: string, time = '12:00:00'): string {
  const guess = Date.parse(`${date}T${time}Z`)
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(guess))
  const g = (t: string) => parts.find(p => p.type === t)!.value
  const local = Date.parse(`${g('year')}-${g('month')}-${g('day')}T${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}:${g('second')}Z`)
  return new Date(guess - (local - guess)).toISOString()
}

export const detectMbankCsv = (text: string): MbankKind | null =>
  /eMAKLER - Historia transakcji/.test(text) ? 'transakcje' : /eMAKLER - Historia finansowa/.test(text) ? 'finanse' : null

/** Wiersze danych z numerem linii w pliku i kluczem „treść#wystąpienie”. */
function withCounter(rows: { line: number; text: string }[]): [string, string, number][] {
  const seen = new Map<string, number>()
  return rows.map(r => { const k = r.text.trim(); const n = (seen.get(k) ?? 0) + 1; seen.set(k, n); return [`${k}#${n}`, r.text, r.line] })
}

export function parseMbankCsv(text: string): MbankFile {
  const kind = detectMbankCsv(text)
  if (!kind) throw new Error('To nie jest eksport mBank eMakler (historia transakcji lub finansowa).')
  const ls = lines(text)
  const number = after(ls, '#Nr rachunku mBM')
  const from = ymd(after(ls, '#Data od')), to = ymd(after(ls, '#Data do'))
  const account = `mBank|${number}`
  const h = ls.findIndex(l => l.startsWith(kind === 'transakcje' ? 'Czas transakcji;' : 'Data;Opis;Kwota'))
  const body = h >= 0 ? ls.map((text, i) => ({ line: i + 1, text })).slice(h + 1).filter(r => r.text.trim()) : []
  const tx: Tx[] = [], unknown: ImportProblem[] = []
  const prob = (line: number, raw: string, reason: string, extra: Partial<ImportProblem> = {}): ImportProblem =>
    ({ where: `linia ${line}`, raw: raw.trim(), reason, level: 'error', ...extra })
  let cashDelta = 0, skipped = 0, ikze = false

  if (kind === 'transakcje') {
    for (const [key, l, line] of withCounter(body)) {
      const c = l.split(';')
      if (c.length < 11) { unknown.push(prob(line, l, `za mało kolumn (${c.length} z 11)`)); continue }
      const [dt, paper, market, side, qty, price, ccy, fee, feeCcy, value, valueCcy] = c.map(s => s.trim())
      const [d, t] = dt.split(' ')
      const q = plNum(qty), v = plNum(value)
      const loc = { date: d && ymd(d), symbol: paper, amount: v, currency: valueCcy }
      if (!(side === 'K' || side === 'S') || !q) { unknown.push(prob(line, l, `nieznany kierunek „${side}” lub zerowa liczba papierów`, loc)); continue }
      const extId = `mbank:${number}:t:${key}`
      if (feeCcy !== 'PLN' || valueCcy !== 'PLN') unknown.push(prob(line, l, `rozliczenie w ${valueCcy}/${feeCcy} zamiast PLN – zaimportowano jako PLN, sprawdź kwoty`, { ...loc, level: 'warning', extId }))
      tx.push({ account, date: warsawIso(ymd(d), t), type: side === 'K' ? 'BUY' : 'SELL', symbol: mbankSymbol(paper), name: paper,
        quantity: q, price: v / q, currency: 'PLN', fee: plNum(fee), amount: 0, source: 'mbank', extId,
        note: `${market}${ccy !== 'PLN' ? ` · kurs ${price} ${ccy}` : ''}` })
    }
  } else {
    for (const [key, l, line] of withCounter(body)) {
      const i1 = l.indexOf(';'), i2 = l.lastIndexOf(';')
      const dt = l.slice(0, i1), desc = l.slice(i1 + 1, i2).replace(/;+$/, '').trim(), amount = plNum(l.slice(i2 + 1))
      if (!dt || Number.isNaN(amount)) { unknown.push(prob(line, l, 'brak daty lub kwoty')); continue }
      cashDelta += amount
      const [d, t] = dt.split(' ')
      const base = { account, date: warsawIso(ymd(d), t), currency: 'PLN', quantity: 0, price: 0, fee: 0, amount, source: 'mbank' as const, extId: `mbank:${number}:f:${key}` }
      if (/^(Blokada|Odblokowanie) środków pod zlecenie/.test(desc) || /^WYC: \d+ NOT:/.test(desc)) { skipped++; continue }
      if (/IKZE WPŁATA|WPŁATA IKZE/.test(desc)) { ikze = true; tx.push({ ...base, type: 'DEPOSIT', note: 'wpłata IKZE' }); continue }
      if (/WPŁATA|PRZELEW ŚRODKÓW/.test(desc)) { tx.push({ ...base, type: amount >= 0 ? 'DEPOSIT' : 'WITHDRAWAL', note: desc.replace(/\s+/g, ' ').slice(0, 80) }); continue }
      if (/WYPŁATA/.test(desc)) { tx.push({ ...base, type: 'WITHDRAWAL', note: desc.replace(/\s+/g, ' ').slice(0, 80) }); continue }
      if (/Dywid/.test(desc)) {
        const isin = /\b([A-Z]{2}[A-Z0-9]{9}\d)\b/.exec(desc)?.[1]
        const name = /\(([^)]+)\)/.exec(desc)?.[1]
        tx.push({ ...base, type: 'DIVIDEND', symbol: name ? mbankSymbol(name) : isin, name, isin, note: desc.replace(/\s+/g, ' ').slice(0, 120) })
        continue
      }
      unknown.push(prob(line, l, `nieznany rodzaj operacji: „${desc.slice(0, 60)}” – kwota nie została ujęta`, { date: ymd(d), amount, currency: 'PLN' }))
    }
  }
  return { kind, number, from, to, tx, cashDelta: Math.round(cashDelta * 100) / 100, ikze, skipped, unknown }
}

/** Dywidendy ze starego formatu mają tylko ISIN – uzupełnij nazwę papieru z innych dywidend o tym samym ISIN. */
export function fillDividendNames(tx: Tx[]) {
  const byIsin = new Map<string, string>()
  for (const t of tx) if (t.type === 'DIVIDEND' && t.isin && t.symbol && t.symbol !== t.isin) byIsin.set(t.isin, t.symbol)
  for (const t of tx) if (t.type === 'DIVIDEND' && t.isin && t.symbol === t.isin && byIsin.has(t.isin)) t.symbol = byIsin.get(t.isin)
  return tx
}

/** Stan z księgi: ilości papierów i gotówka. */
export function mbankPosition(tx: Tx[]) {
  const qty: Record<string, number> = {}
  let cash = 0
  for (const t of [...tx].sort(txOrder)) {
    if (t.type === 'SPLIT') { qty[t.symbol!] = qtyAfter(qty[t.symbol!] ?? 0, t); continue }
    if (t.type === 'BUY') { qty[t.symbol!] = (qty[t.symbol!] ?? 0) + t.quantity; cash -= t.quantity * t.price + t.fee }
    else if (t.type === 'SELL') { qty[t.symbol!] = (qty[t.symbol!] ?? 0) - t.quantity; cash += t.quantity * t.price - t.fee }
    else cash += t.amount
  }
  for (const k of Object.keys(qty)) if (Math.abs(qty[k]) < 1e-9) delete qty[k]
  return { qty, cash: Math.round(cash * 100) / 100 }
}
