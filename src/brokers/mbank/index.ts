import { db } from '../../db'
import type { ImportProblem, Snapshot } from '../../core/types'
import { spinOffProposal } from '../../core/issues'
import { coverOf } from '../../core/issueClose'
import { atomic, ensureAccount, assertNotArchived, recordIssues, issuesNote, saveSnapshot } from '../store'
import type { BatchCheck, BrokerModule, ImportBatch } from '../types'
import { detectMbankCsv, fillDividendNames, mbankPosition, parseMbankCsv } from './csv'
import { detectMbank, parseMbank } from './pdf'
import { mbankInfo } from './info'

export const mbank: BrokerModule = {
  info: mbankInfo,
  recognize(content) {
    if (content.kind === 'sheets') return null
    const { kind, text } = content
    if (kind === 'pdf') return detectMbank(text) ? { label: 'mBank – portfel', run: c => importPortfolio(text, c.file.name, c.batch) } : null
    const k = detectMbankCsv(text)
    return k ? { label: `mBank eMakler – historia ${k === 'transakcje' ? 'transakcji' : 'finansowa'}`, run: c => importHistory(text, c.file.name, c.batch) } : null
  }
}

/** #10: zapis raportu uruchamia tę samą kontrolę co import historii – gdy historia transakcji sięga daty raportu. */
async function importPortfolio(text: string, fileName: string, batch?: ImportBatch): Promise<string> {
  const s = parseMbank(text)
  let note = '', later = false
  await atomic(async () => {
    await ensureAccount(s.broker, s.number, s.positions.some(p => p.section?.includes('IKE')) ? 'IKE' : 'Zwykły')
    await saveSnapshot(s)
    const cur = await db.snapshots.get(s.account)
    const txs = await db.tx.where('account').equals(s.account).toArray()
    // w paczce kontrolę robimy po zapisaniu wszystkich plików – historia z tej samej paczki może jeszcze nie być w bazie
    if (cur && cur.asOf === s.asOf && batch) later = true
    else if (cur && cur.asOf === s.asOf && txs.some(t => (t.type === 'BUY' || t.type === 'SELL') && t.date.slice(0, 10) >= s.asOf.slice(0, 10))) {
      const mism = await mbankMismatches(s.account)
      const n = await recordIssues(fileName, 'mBank', s.account, mism, { account: s.account, positions: true, cash: false })
      note = (mism.length ? `; ${mism.length} różnic z historią transakcji` : '; zgodne z historią transakcji') + issuesNote(n)
    }
  })
  if (later) batch!.check(mbankInfo, () => new MbankCheck()).noteReport(s.account, fileName)
  return `${s.broker}: raport portfela z ${s.asOf.slice(0, 10)}, ${s.positions.length} pozycji${note}`
}

/**
 * Historie mBanku z jednej paczki plików. Kontrola w trakcie paczki porównywałaby raport z niepełną historią (kolejność lat),
 * więc zbieramy rachunki z historią transakcji albo raportem i sprawdzamy każdy raz na końcu – także gdy paczka została przerwana.
 */
class MbankCheck implements BatchCheck {
  /** Rachunek → plik historii transakcji o najpóźniejszym końcu zakresu. */
  private read = new Map<string, { file: string; to: string }>()
  /** Rachunek → raport PDF z paczki (sam raport wystarcza, gdy zapisana historia sięga jego daty). */
  private reports = new Map<string, string>()
  noteReport(account: string, file: string) { this.reports.set(account, file) }
  note(account: string, file: string, to: string) { const cur = this.read.get(account); if (!cur || to > cur.to) this.read.set(account, { file, to }) }
  async finish(): Promise<string[]> {
    const out: string[] = []
    for (const account of new Set([...this.read.keys(), ...this.reports.keys()])) {
      const history = this.read.get(account), report = this.reports.get(account)
      let day = '', mism: ImportProblem[] = [], n = 0
      await atomic(async () => {
        const snap = await db.snapshots.get(account)
        // tylko pełny zakres: historia musi sięgać daty raportu, inaczej to nie kontrola (#10 B)
        if (!snap) return
        const asOf = snap.asOf.slice(0, 10)
        let file = history && history.to >= asOf ? history.file : undefined
        // ta sama reguła co dla pojedynczego raportu: zapisane transakcje sięgają daty raportu
        if (!file && report && (await db.tx.where('account').equals(account).toArray()).some(t => (t.type === 'BUY' || t.type === 'SELL') && t.date.slice(0, 10) >= asOf)) file = report
        if (!file) return
        day = snap.asOf.slice(0, 10)
        mism = await mbankMismatches(account)
        n = await recordIssues(file, 'mBank', account, mism, { account, positions: true, cash: false })
      })
      if (day) out.push(`mBank …${account.slice(-4)}: ${mism.length ? `${mism.length} różnic z raportem z ${day}${issuesNote(n)}` : `historia zgodna z raportem z ${day}`}`)
    }
    this.read.clear(); this.reports.clear()
    return out
  }
}

async function importHistory(text: string, fileName: string, batch?: ImportBatch): Promise<string> {
  const f = parseMbankCsv(text)
  const account = `mBank|${f.number}`
  let added = 0, n = 0, mism: ImportProblem[] = [], ran = false
  let snap: Snapshot | undefined
  await atomic(async () => {
    const have = new Set((await db.tx.where('account').equals(account).toArray()).map(t => t.extId))
    const fresh = f.tx.filter(t => !have.has(t.extId))
    await assertNotArchived(account, fresh.length)
    await ensureAccount('mBank', f.number, f.ikze ? 'IKZE' : 'Zwykły')
    await db.tx.bulkAdd(fresh)
    added = fresh.length
    // Stare dywidendy mają tylko ISIN: nazwę bierzemy z nowszych wpisów tego samego papieru.
    const all = await db.tx.where('account').equals(account).toArray()
    const before = new Map(all.map(t => [t.id, t.symbol]))
    for (const t of fillDividendNames(all)) if (before.get(t.id) !== t.symbol) await db.tx.update(t.id!, { symbol: t.symbol })
  snap = await db.snapshots.get(account)
  // Porównanie tylko dla pełnego zakresu – brak kontroli to nie jest zgodność (#10 B).
  ran = !batch && !!snap && f.kind === 'transakcje' && f.to >= snap.asOf.slice(0, 10)
  mism = ran ? await mbankMismatches(account) : []
  // #230: historia transakcji i historia finansowa mają tę samą nazwę eksportu – błąd wiersza niesie rodzaj i zamyka go tylko plik tego samego rodzaju
  n = await recordIssues(fileName, 'mBank', account, [...f.unknown.map(p => ({ ...p, kind: f.kind })), ...mism], ran ? { account, positions: true, cash: false } : undefined, coverOf([...f.tx.map(t => t.date), ...f.unknown.map(p => p.date)]), f.kind)
  })
  if (f.kind === 'transakcje') batch?.check(mbankInfo, () => new MbankCheck()).note(account, fileName, f.to)
  const label = f.kind === 'transakcje' ? 'historia transakcji' : 'historia finansowa'
  const check = !snap || (batch && f.kind === 'transakcje') ? '' : ran ? (mism.length ? `; ${mism.length} różnic z raportem z ${snap.asOf.slice(0, 10)}` : `; zgodne z raportem z ${snap.asOf.slice(0, 10)}`)
    : f.kind === 'transakcje' ? `; zgodności z raportem z ${snap.asOf.slice(0, 10)} nie sprawdzono – historia kończy się ${f.to}` : ''
  return `mBank ${f.ikze ? 'IKZE ' : ''}(${label} ${f.from}–${f.to}): ${added} nowych operacji (z ${f.tx.length}), pominięto ${f.skipped} blokad/rozliczeń${check}${issuesNote(n)}`
}

/** Liczba papierów z historii NA CHWILĘ RAPORTU vs raport mBanku – ten sam moment odcięcia co uzgodnienie na pulpicie (#10). */
async function mbankMismatches(account: string): Promise<ImportProblem[]> {
  const snap = await db.snapshots.get(account)
  if (!snap) return []
  const all = await db.tx.where('account').equals(account).toArray()
  const { qty } = mbankPosition(all.filter(t => t.date <= snap.asOf))
  const rep: Record<string, number> = {}
  for (const p of snap.positions) rep[p.symbol] = (rep[p.symbol] ?? 0) + p.quantity
  const diffs = [...new Set([...Object.keys(qty), ...Object.keys(rep)])].filter(s => Math.abs((qty[s] ?? 0) - (rep[s] ?? 0)) > 1e-6)
  const known = new Set(all.map(t => t.symbol))
  return diffs.map(s => {
    const base = { where: `raport portfela PDF z ${snap.asOf.slice(0, 10)}`, symbol: s, raw: `${s}: z historii ${qty[s] ?? 0}, w raporcie ${rep[s] ?? 0}`, level: 'mismatch' as const }
    return !known.has(s) && (rep[s] ?? 0) > 0
      ? { ...base, reason: 'papier jest w raporcie, ale historia nie ma żadnej operacji na nim – prawdopodobnie wydzielenie lub przydział', proposal: spinOffProposal(s, rep[s], snap.asOf, 'PLN') }
      : { ...base, reason: 'ilość z historii transakcji różni się od raportu – np. podział spółki, przeniesienie papierów albo brak części historii' }
  })
}
