import { db } from '../../db'
import type { Tx } from '../../core/types'
import { coverOf } from '../../core/issueClose'
import { atomic, hash, ensureAccount, assertNotArchived, recordIssues, issuesNote, saveSnapshot, openingInTx } from '../store'
import { ImportNeedsAccount, type AccountAliases, type ManualTarget } from '../account'
import type { BrokerModule } from '../types'
import { detectPkoRaport, detectPkoWycena, parsePkoRaport, parsePkoWycena } from './reports'
import { detectPkoOrders, parsePkoOrders } from './orders'
import { detectPko, parsePko } from './pdf'
import { pkoInfo } from './info'

export const pko: BrokerModule = {
  info: pkoInfo,
  recognize(content) {
    if (content.kind === 'sheets') return null
    const { kind, text } = content
    if (kind === 'text') return detectPkoOrders(text) ? { label: 'PKO – historia zleceń (przy imporcie zapytam o rachunek)', run: c => importOrders(text, c.file, c.accounts, c.opening) } : null
    if (detectPkoWycena(text)) return { label: 'PKO – wycena na dzień', run: c => importValuationDay(text, c.file.name) }
    if (detectPkoRaport(text)) return { label: 'PKO – raport wyceny portfela', run: c => importValuationReport(text, c.file.name) }
    return detectPko(text) ? { label: 'PKO – raport instrumentów', run: () => importInstruments(text) } : null
  }
}

async function importValuationDay(text: string, fileName: string): Promise<string> {
  const w = parsePkoWycena(text), s = w.snapshot
  const n = await atomic(async () => {
    const account = await ensureAccount('PKO', s.number)
    await saveSnapshot(s)
    return recordIssues(fileName, 'PKO', account, w.problems)
  })
  return `PKO: wycena na ${s.asOf.slice(0, 10)}, ${s.positions.length} pozycji${s.cash !== undefined ? `, środki ${s.cash.toFixed(2)} PLN` : ''}${issuesNote(n)}`
}

async function importValuationReport(text: string, fileName: string): Promise<string> {
  const r = parsePkoRaport(text)
  const n = await atomic(async () => {
    const account = await ensureAccount('PKO', r.number)
    if (r.days.length) await db.valuations.bulkPut(r.days.map(d => ({ ...d, account })))
    return recordIssues(fileName, 'PKO', account, r.problems)
  })
  return r.days.length
    ? `PKO: dzienna wycena ${r.from}–${r.to}, ${r.days.length} dni (bez operacji – wpłaty i zakupy są w historii operacji)${issuesNote(n)}`
    : `PKO: raport wyceny ${r.from}–${r.to} jest pusty (brak danych w tym okresie – rachunek mógł jeszcze nie istnieć)`
}

async function importInstruments(text: string): Promise<string> {
  const s = parsePko(text)
  await atomic(async () => {
    await ensureAccount(s.broker, s.number, s.positions.some(p => p.section?.includes('IKE')) ? 'IKE' : 'Zwykły')
    await saveSnapshot(s)
  })
  return `${s.broker}: raport portfela z ${s.asOf.slice(0, 10)}, ${s.positions.length} pozycji`
}

/** PKO „Historia zleceń”: plik nie ma numeru rachunku, więc rachunek wskazuje użytkownik (chyba że te zlecenia już są w aplikacji). */
async function importOrders(text: string, file: File, decided: AccountAliases = {}, opening: string[] = []): Promise<string> {
  const f = parsePkoOrders(text)
  if (!f.tx.length && !f.problems.length) return `PKO (historia zleceń): brak wykonanych zleceń – pominięto ${f.skipped} niewykonanych, nic nie zapisano`
  const ids = f.tx.map(t => t.extId!)
  const fileKey = `PKO|zlecenia-${hash(ids.join(',')).slice(0, 6)}`
  const had = await db.tx.where('extId').anyOf(ids).toArray()
  const owners = [...new Set(had.map(t => t.account))]
  if (owners.length > 1) throw new Error('zlecenia z tego pliku są już zapisane na więcej niż jednym rachunku – usuń błędnie dopisane operacje i zaimportuj plik ponownie')
  const accounts = (await db.accounts.toArray()).filter(a => a.broker === 'PKO' && !a.archived)
  let account = owners[0] ?? decided[fileKey]
  if (account && account !== fileKey && !accounts.some(a => a.key === account) && !owners.length) account = undefined as any
  if (!account) {
    if (!accounts.length) account = fileKey
    else {
      const snaps = new Map((await db.snapshots.toArray()).map(x => [x.account, x]))
      const targets: ManualTarget[] = []
      // plik pasuje do rachunku, gdy każdy walor, który po zleceniach powinien zostać, jest w ostatnim stanie w tej samej liczbie
      const left = Object.entries(f.net).filter(([, q]) => Math.abs(q) > 1e-9)
      const fits: string[] = []
      for (const a of accounts) {
        const sn = snaps.get(a.key)
        targets.push({ key: a.key, label: a.label, stateAsOf: sn?.asOf.slice(0, 10), positions: sn?.positions.length ?? 0, hasHistory: (await db.tx.where('account').equals(a.key).count()) > 0 })
        if (sn && left.length && left.every(([s, q]) => Math.abs(sn.positions.filter(p => p.symbol === s).reduce((x, p) => x + p.quantity, 0) - q) < 1e-6)) fits.push(a.key)
      }
      throw new ImportNeedsAccount(file, [{ key: fileKey, broker: 'PKO', number: 'bez numeru (historia zleceń)', rows: f.tx.length, symbols: Object.keys(f.net), noNumber: true, suggest: fits.length === 1 ? fits[0] : undefined }], targets)
    }
  }
  let added = 0, n = 0, opened = 0
  await atomic(async () => {
    const have = new Set(had.map(t => t.extId))
    const fresh = f.tx.filter(t => !have.has(t.extId)).map(t => ({ ...t, account, file: file.name }) as Tx)
    await assertNotArchived(account, fresh.length)
    if (account === fileKey) await ensureAccount('PKO', fileKey.slice(4))
    await db.tx.bulkAdd(fresh)
    added = fresh.length
    n = await recordIssues(file.name, 'PKO', account, f.problems, undefined, coverOf([...f.tx.map(t => t.date), ...f.problems.map(p => p.date)]))
    // #72: uzupełnienie reszty rachunku bilansem otwarcia – razem z operacjami albo wcale
    if (opening.includes(account)) opened = (await openingInTx([account])).changed
  })
  const label = (await db.accounts.get(account))?.label ?? account
  return `PKO (historia zleceń ${f.from}–${f.to}) → ${label}: ${added} nowych operacji (z ${f.tx.length}), pominięto ${f.skipped} zleceń bez wykonania${f.partial ? `, ${f.partial} wykonane częściowo` : ''}. Uwaga: plik nie ma cen wykonania, prowizji, wpłat ani obligacji – cena = limit zlecenia, dzień = ważność zlecenia${issuesNote(n)}${opened ? '; pozostałe pozycje i wolne środki uzupełniono bilansem otwarcia z raportu' : ''}`
}
