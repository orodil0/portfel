import readXlsx from 'read-excel-file/universal-single-thread'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { db } from './db'
import { detectXtb, type Sheet } from './core/parsers/xtb'
import { parseXtbLedger, reconcileXtb } from './core/parsers/xtbLedger'
import { detectMbank, detectPko, linesFromItems, parseMbank, parsePko } from './core/parsers/pdf'
import { parseCsv } from './core/parsers/csv'
import { detectMbankCsv, fillDividendNames, mbankPosition, parseMbankCsv } from './core/parsers/mbankCsv'
import type { Account, Snapshot, Tx } from './core/types'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36) }

export async function ensureAccount(broker: string, number: string, wrapper: Account['wrapper'] = 'Zwykły') {
  const key = `${broker}|${number}`
  if (!(await db.accounts.get(key))) await db.accounts.put({ key, broker, number, label: `${broker} …${number.slice(-4)}`, wrapper })
  return key
}

async function saveSnapshot(s: Snapshot) {
  const old = await db.snapshots.get(s.account)
  if (old && old.asOf > s.asOf) return
  await db.snapshots.put(s)
  const agg = new Map<string, { v: number; q: number; c: string }>()
  for (const p of s.positions) {
    const a = agg.get(p.symbol) ?? { v: 0, q: 0, c: p.valueCurrency }
    a.v += p.value; a.q += p.quantity; agg.set(p.symbol, a)
  }
  for (const [symbol, a] of agg) if (a.q) await db.prices.put({ symbol, price: a.v / a.q, currency: a.c, asOf: s.asOf, source: s.broker })
}

async function pdfText(file: File) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
  const pages: string[] = []
  for (let i = 1; i <= doc.numPages; i++) pages.push(linesFromItems((await (await doc.getPage(i)).getTextContent()).items as any))
  return pages.join('\n')
}

export async function importFile(file: File): Promise<string> {
  const name = file.name.toLowerCase()
  if (name.endsWith('.xlsx')) {
    const sheets = (await readXlsx(file)) as unknown as Sheet[]
    if (!detectXtb(sheets)) throw new Error('Nieznany plik xlsx (obsługiwany: eksport historii konta XTB).')
    const l = parseXtbLedger(sheets, file.name)
    const account = await ensureAccount('XTB', l.number)
    const accRow = await db.accounts.get(account)
    if (accRow && accRow.label.startsWith('XTB …')) await db.accounts.update(account, { label: `XTB ${l.currency}` })
    const prefix = `xtb:${l.number}:`
    let added = 0
    await db.transaction('rw', db.tx, db.raw, async () => {
      // Dane z wersji 0.1 (odtwarzane z pozycji zamkniętych) zastępujemy księgą z operacji gotówkowych.
      const old = (await db.tx.where('account').equals(account).toArray()).filter(t => t.source === 'xtb' && !t.extId?.startsWith(prefix))
      await db.tx.bulkDelete(old.map(t => t.id!))
      await db.raw.where('account').equals(account).delete()
      const have = new Set((await db.tx.where('account').equals(account).toArray()).map(t => t.extId))
      const fresh = l.tx.filter(t => !have.has(t.extId))
      await db.tx.bulkAdd(fresh)
      added = fresh.length
    })
    const r = reconcileXtb(l)
    const check = r.diffs.length === 0 && (r.cashDiff === null || Math.abs(r.cashDiff) < 0.01)
      ? 'stan zgodny z raportem XTB'
      : `⚠ niezgodność z raportem XTB: ${r.diffs.map(d => `${d.symbol} ${d.ledger} vs ${d.reported}`).join(', ')}${r.cashDiff ? `; gotówka ${r.cashDiff}` : ''} (eksport musi obejmować całą historię)`
    return `XTB ${l.currency}: ${added} nowych operacji (z ${l.tx.length}), ${check}${l.unknown.length ? `; ${l.unknown.length} nierozpoznanych` : ''}`
  }
  if (name.endsWith('.pdf')) {
    const t = await pdfText(file)
    const s = detectPko(t) ? parsePko(t) : detectMbank(t) ? parseMbank(t) : null
    if (!s) throw new Error('Nieznany PDF (obsługiwane: raport portfela PKO Supermakler, mBank eMakler).')
    await ensureAccount(s.broker, s.number, s.positions.some(p => p.section?.includes('IKE')) ? 'IKE' : 'Zwykły')
    await saveSnapshot(s)
    return `${s.broker}: raport portfela z ${s.asOf.slice(0, 10)}, ${s.positions.length} pozycji`
  }
  if (name.endsWith('.csv') || name.endsWith('.txt')) {
    const buf = new Uint8Array(await file.arrayBuffer())
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { text = new TextDecoder('windows-1250').decode(buf) }
    if (detectMbankCsv(text)) return importMbank(text)
    const rows = parseCsv(text)
    let n = 0
    for (const r of rows) {
      const account = await ensureAccount(r.broker, r.number)
      const { broker, number, ...rest } = r
      const extId = 'csv:' + hash([account, r.date, r.type, r.symbol, r.quantity, r.price, r.amount].join('|'))
      if (await db.tx.where('extId').equals(extId).count()) continue
      await db.tx.add({ ...rest, account, source: 'csv', extId } as Tx)
      n++
    }
    return `CSV: ${n} nowych transakcji (z ${rows.length})`
  }
  throw new Error(`${file.name}: nieobsługiwany format`)
}

async function importMbank(text: string): Promise<string> {
  const f = parseMbankCsv(text)
  const account = await ensureAccount('mBank', f.number, f.ikze ? 'IKZE' : 'Zwykły')
  if (f.ikze) await db.accounts.update(account, { wrapper: 'IKZE' })
  let added = 0
  await db.transaction('rw', db.tx, async () => {
    const have = new Set((await db.tx.where('account').equals(account).toArray()).map(t => t.extId))
    const fresh = f.tx.filter(t => !have.has(t.extId))
    await db.tx.bulkAdd(fresh)
    added = fresh.length
    // Stare dywidendy mają tylko ISIN: nazwę bierzemy z nowszych wpisów tego samego papieru.
    const all = await db.tx.where('account').equals(account).toArray()
    const before = new Map(all.map(t => [t.id, t.symbol]))
    for (const t of fillDividendNames(all)) if (before.get(t.id) !== t.symbol) await db.tx.update(t.id!, { symbol: t.symbol })
  })
  const label = f.kind === 'transakcje' ? 'historia transakcji' : 'historia finansowa'
  let check = ''
  const snap = await db.snapshots.get(account)
  const all = await db.tx.where('account').equals(account).toArray()
  if (snap && all.some(t => t.type === 'BUY')) {
    const { qty } = mbankPosition(all)
    const rep: Record<string, number> = {}
    for (const p of snap.positions) rep[p.symbol] = (rep[p.symbol] ?? 0) + p.quantity
    const diffs = [...new Set([...Object.keys(qty), ...Object.keys(rep)])].filter(s => Math.abs((qty[s] ?? 0) - (rep[s] ?? 0)) > 1e-6)
    check = diffs.length ? `; ⚠ różnice z raportem z ${snap.asOf.slice(0, 10)}: ${diffs.map(s => `${s} ${qty[s] ?? 0} vs ${rep[s] ?? 0}`).join(', ')} (np. podział spółki lub brak części historii)` : `; pozycje zgodne z raportem z ${snap.asOf.slice(0, 10)}`
  }
  return `mBank ${f.ikze ? 'IKZE ' : ''}(${label} ${f.from}–${f.to}): ${added} nowych operacji (z ${f.tx.length}), pominięto ${f.skipped} blokad/rozliczeń${f.unknown.length ? `; ${f.unknown.length} nierozpoznanych` : ''}${check}`
}
