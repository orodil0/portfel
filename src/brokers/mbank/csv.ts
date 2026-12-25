import { qtyAfter, sortTx } from '../../core/lots'
import type { ImportProblem, Tx } from '../../core/types'
import { warsawIso } from '../../core/warsaw'
export { warsawIso }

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
        const symbol = name ? mbankSymbol(name) : isin
        tx.push({ ...base, type: 'DIVIDEND', symbol, name, isin, note: desc.replace(/\s+/g, ' ').slice(0, 120) })
        // P4-1: podatek pobrany u źródła. Wiersz dywidendy zostaje bez zmian (kwota wpływu, ten sam klucz), a obok powstaje para
        // o zerowej sumie: uzupełnienie dywidendy do brutto i podatek u źródła – tylko gdy wpływ zgadza się co do grosza z brutto × (1 − stawka).
        const w = withheld(desc, amount)
        if (w?.tax) {
          const day = ymd(d), pct = `${String(w.rate).replace('.', ',')}%`
          tx.push({ ...base, amount: w.tax, extId: `${base.extId}:brutto`, type: 'DIVIDEND', symbol, name, isin, note: `uzupełnienie do kwoty brutto ${w.gross.toFixed(2).replace('.', ',')} zł (podatek u źródła ${pct}, dywidenda z ${day})` })
          tx.push({ ...base, amount: -w.tax, extId: `${base.extId}:wht`, type: 'WHT', symbol, name, isin, note: `podatek u źródła ${pct} pobrany przed wypłatą (dywidenda z ${day})` })
        } else if (w && w.rate > 0) unknown.push(prob(line, l, `dywidenda ze stawką podatku ${String(w.rate).replace('.', ',')}%: kwota wpływu nie zgadza się z kwotą brutto pomniejszoną o podatek (oczekiwano ${w.net.toFixed(2).replace('.', ',')} zł) – podatek u źródła nie został zapisany, sprawdź i dopisz go ręcznie`, { date: ymd(d), amount, currency: 'PLN', level: 'warning' }))
        continue
      }
      unknown.push(prob(line, l, `nieznany rodzaj operacji: „${desc.slice(0, 60)}” – kwota nie została ujęta`, { date: ymd(d), amount, currency: 'PLN' }))
    }
  }
  return { kind, number, from, to, tx, cashDelta: Math.round(cashDelta * 100) / 100, ikze, skipped, unknown }
}

/**
 * P4-1: stawka podatku u źródła z opisu dywidendy („stawka podatku: 15%”, od 2026 r. „stawka pod.: 15%”).
 * Brutto = liczba papierów × stawka brutto w walucie × kurs przewalutowania. Zwraca podatek (`tax` > 0) tylko wtedy, gdy kwota wpływu
 * zgadza się co do grosza z brutto pomniejszonym o podatek; `null`, gdy opis nie ma kompletu danych.
 * Uwaga: zapisu ze stawką powyżej 0 nie potwierdzono na prawdziwym wierszu – stąd kontrola arytmetyczna zamiast założenia.
 */
export function withheld(desc: string, amount: number): { rate: number; gross: number; net: number; tax: number } | null {
  const num = (re: RegExp) => { const m = re.exec(desc); return m ? Number(m[1].replace(',', '.')) : NaN }
  const qty = num(/Dywidenda z ([\d.,]+) PW/), per = num(/stawka brutto w wal\.: ([\d.,]+)/), rate = num(/stawka pod(?:atku|\.): ([\d.,]+)\s*%/), fx = num(/kurs przewalutowania: ([\d.,]+)/)
  if (![qty, per, rate, fx].every(Number.isFinite) || rate < 0 || rate >= 100) return null
  const r2 = (x: number) => Math.round(x * 100 + 1e-7) / 100
  const gross = r2(qty * per * fx), net = r2(gross * (1 - rate / 100))
  const ok = rate > 0 && Math.abs(net - amount) <= 0.011
  return { rate, gross, net, tax: ok ? r2(gross - amount) : 0 }
}

/** Ile dni przed dywidendą i po niej szukamy podatku dopisanego wcześniej ręcznie. */
const MANUAL_TAX_DAYS = { before: 3, after: 60 }

/**
 * Podatek u źródła z opisu dywidendy dopisywany pierwszy raz, gdy na rachunku jest już inny podatek od tego samego papieru
 * z okolic tej wypłaty (np. dopisany ręcznie, zanim import zaczął czytać stawkę): import nie wie, czy to ten sam podatek,
 * więc zapisuje swoją parę i zgłasza sprawę do sprawdzenia. Podatki zapisane z opisów innych dywidend mBanku nie liczą się.
 */
export function manualTaxRemark(wht: Omit<Tx, 'account' | 'id'>, stored: Tx[]): ImportProblem | undefined {
  const day = wht.date.slice(0, 10), at = Date.parse(day), same = (a?: string, b?: string) => !!a && !!b && a.toUpperCase() === b.toUpperCase()
  const near = (t: Tx) => { const d = (Date.parse(t.date.slice(0, 10)) - at) / 86_400_000; return d >= -MANUAL_TAX_DAYS.before && d <= MANUAL_TAX_DAYS.after }
  const other = stored.filter(t => t.type === 'WHT' && t.extId !== wht.extId && !(t.source === 'mbank' && t.extId?.endsWith(':wht'))
    && (same(t.symbol, wht.symbol) || same(t.isin, wht.isin) || same(t.symbol, wht.isin)) && near(t))
  if (!other.length) return undefined
  const pl = (x: number) => Math.abs(x).toFixed(2).replace('.', ',')
  const list = other.map(t => `${t.date.slice(0, 10)}: ${pl(t.amount)} ${t.currency}`).join('; ')
  return { where: `dywidenda z ${day}`, date: wht.date, symbol: wht.symbol, amount: wht.amount, currency: wht.currency, level: 'warning',
    raw: `${day} WHT ${wht.symbol ?? ''} ${wht.amount} ${wht.currency}`.replace(/\s+/g, ' '),
    reason: `import dopisał podatek u źródła ${pl(wht.amount)} zł i uzupełnienie dywidendy do kwoty brutto, a na rachunku jest już podatek od tego papieru z okolic tej wypłaty (${list}). Jeśli to ten sam podatek, dopisany wcześniej ręcznie, usuń ręczny wpis razem z ręcznym uzupełnieniem dywidendy – inaczej podatek i dywidenda brutto liczą się podwójnie` }
}

/** Dywidendy ze starego formatu mają tylko ISIN – uzupełnij nazwę papieru z innych dywidend o tym samym ISIN. */
export function fillDividendNames(tx: Tx[]) {
  const byIsin = new Map<string, string>()
  for (const t of tx) if (t.type === 'DIVIDEND' && t.isin && t.symbol && t.symbol !== t.isin) byIsin.set(t.isin, t.symbol)
  for (const t of tx) if ((t.type === 'DIVIDEND' || t.type === 'WHT') && t.isin && t.symbol === t.isin && byIsin.has(t.isin)) t.symbol = byIsin.get(t.isin)
  return tx
}

/** Stan z księgi: ilości papierów i gotówka. */
export function mbankPosition(tx: Tx[]) {
  const qty: Record<string, number> = {}
  let cash = 0
  for (const t of sortTx([...tx])) {
    if (t.type === 'SPLIT') { qty[t.symbol!] = qtyAfter(qty[t.symbol!] ?? 0, t); continue }
    if (t.type === 'BUY') { qty[t.symbol!] = (qty[t.symbol!] ?? 0) + t.quantity; cash -= t.quantity * t.price + t.fee }
    else if (t.type === 'SELL') { qty[t.symbol!] = (qty[t.symbol!] ?? 0) - t.quantity; cash += t.quantity * t.price - t.fee }
    else cash += t.amount
  }
  for (const k of Object.keys(qty)) if (Math.abs(qty[k]) < 1e-9) delete qty[k]
  return { qty, cash: Math.round(cash * 100) / 100 }
}
