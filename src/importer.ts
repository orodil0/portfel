import readXlsx from 'read-excel-file/universal-single-thread'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { db } from './db'
import { detectXtb, parseXtb, type Sheet } from './core/parsers/xtb'
import { detectMbank, detectPko, linesFromItems, parseMbank, parsePko } from './core/parsers/pdf'
import { parseCsv } from './core/parsers/csv'
import { keyed, closedKey, cashKey, rebuildXtb } from './core/xtbRebuild'
import type { Account, Snapshot, Tx, XtbCash, XtbClosed, XtbLot } from './core/types'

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

export async function rebuildXtbAccount(account: string) {
  const raw = await db.raw.where('account').equals(account).toArray()
  const acc = await db.accounts.get(account)
  const currency = (await db.meta.get(`ccy:${account}`))?.value ?? 'PLN'
  const rows = rebuildXtb(account, currency,
    raw.filter(r => r.kind === 'closed').map(r => r.data as XtbClosed),
    raw.filter(r => r.kind === 'lot').map(r => r.data as XtbLot),
    raw.filter(r => r.kind === 'cash').map(r => r.data as XtbCash))
  const keyedRows = keyed(rows, r => [r.type, r.date, r.symbol, r.quantity, r.price, r.amount, r.note].join('|'))
  await db.transaction('rw', db.tx, async () => {
    const ids = (await db.tx.where('account').equals(account).toArray()).filter(t => t.source === 'xtb').map(t => t.id!)
    await db.tx.bulkDelete(ids)
    await db.tx.bulkAdd(keyedRows.map(([k, r]) => ({ ...r, extId: `xtb:${account}:${hash(k)}:${k.split('#')[1]}` })))
  })
  return { account: acc?.label ?? account, n: rows.length }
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
    const x = parseXtb(sheets, file.name)
    const account = await ensureAccount('XTB', x.number)
    const accRow = await db.accounts.get(account)
    if (accRow && accRow.label.startsWith('XTB …')) await db.accounts.update(account, { label: `XTB ${x.currency}` })
    await db.meta.put({ key: `ccy:${account}`, value: x.currency })
    await db.raw.bulkPut([
      ...keyed(x.closed, closedKey).map(([k, d]) => ({ key: `${account}|${k}`, account, kind: 'closed' as const, asOf: x.asOf, data: d })),
      ...keyed(x.cash, cashKey).map(([k, d]) => ({ key: `${account}|${k}`, account, kind: 'cash' as const, asOf: x.asOf, data: d })),
    ])
    const lastLot = (await db.raw.where('account').equals(account).toArray()).filter(r => r.kind === 'lot').map(r => r.asOf).sort().pop()
    if (!lastLot || x.asOf >= lastLot) {
      const old = (await db.raw.where('account').equals(account).toArray()).filter(r => r.kind === 'lot').map(r => r.key)
      await db.raw.bulkDelete(old)
      await db.raw.bulkPut(x.lots.map((d, i) => ({ key: `${account}|l|${d.positionId}|${i}`, account, kind: 'lot' as const, asOf: x.asOf, data: d })))
    }
    await saveSnapshot(x.snapshot)
    await rebuildXtbAccount(account)
    return `XTB ${x.currency}: ${x.closed.length} zamknięć, ${x.lots.length} otwartych lotów, ${x.cash.length} operacji gotówkowych`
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
