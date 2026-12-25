import type { ImportProblem, Snapshot, Tx } from '../../core/types'
import { spinOffProposal } from '../../core/issues'
import { coverOf } from '../../core/issueClose'
import { issuesNote } from '../notes'
import type { BrokerModule, CheckResult, DeferredCheck, Draft } from '../types'
import { detectMbankCsv, fillDividendNames, manualTaxRemark, mbankPosition, parseMbankCsv } from './csv'
import { detectMbank, parseMbank } from './pdf'
import { mbankInfo } from './info'

export const mbank: BrokerModule = {
  info: mbankInfo,
  recognize(content) {
    if (content.kind === 'sheets') return null
    const { kind, text } = content
    if (kind === 'pdf') return detectMbank(text) ? { label: 'mBank – portfel', read: () => portfolio(text) } : null
    const k = detectMbankCsv(text)
    return k ? { label: `mBank eMakler – historia ${k === 'transakcje' ? 'transakcji' : 'finansowa'}`, read: () => history(text) } : null
  }
}

const POSITIONS = { positions: true, cash: false }
/** Ta sama reguła dla raportu wczytanego osobno i w paczce: zapisane transakcje sięgają daty raportu. */
const reportCheck = (snap: Snapshot, tx: Tx[]): CheckResult | undefined =>
  (tx.some(t => (t.type === 'BUY' || t.type === 'SELL') && t.date.slice(0, 10) >= snap.asOf.slice(0, 10)) ? { problems: mbankMismatches(snap, tx), scope: POSITIONS } : undefined)
const batchLine: DeferredCheck['line'] = (account, { snapshot }, res, n) => { const day = snapshot!.asOf.slice(0, 10); return `mBank …${account.slice(-4)}: ${res.problems.length ? `${res.problems.length} różnic z raportem z ${day}${issuesNote(n)}` : `historia zgodna z raportem z ${day}`}` }

/** #10: zapis raportu uruchamia tę samą kontrolę co import historii – gdy historia transakcji sięga daty raportu. */
function portfolio(text: string): Draft {
  const s = parseMbank(text)
  return {
    broker: 'mBank', routing: 'file', idsFrom: 'broker', rows: [], ids: () => [],
    accounts: [{ broker: s.broker, number: s.number, wrapper: s.positions.some(p => p.section?.includes('IKE')) ? 'IKE' : 'Zwykły' }],
    snapshot: s,
    check: { needsTx: true,
      // w paczce kontrolę robimy po zapisaniu wszystkich plików – historia z tej samej paczki może jeszcze nie być w bazie
      run: ({ snapshot: cur, tx, batch }) => (!batch && cur && cur.asOf === s.asOf ? reportCheck(cur, tx) : undefined),
      // sam raport wystarcza, gdy zapisana historia sięga jego daty; pierwszeństwo ma kontrola z pliku historii
      deferred: { name: 'mBank', order: 1, when: ({ snapshot: cur }) => cur?.asOf === s.asOf, run: ({ snapshot: cur, tx }) => (cur ? reportCheck(cur, tx) : undefined), line: batchLine } },
    message: o => `${s.broker}: raport portfela z ${s.asOf.slice(0, 10)}, ${s.positions.length} pozycji${o.check ? (o.check.problems.length ? `; ${o.check.problems.length} różnic z historią transakcji` : '; zgodne z historią transakcji') + issuesNote(o.issues) : ''}`,
  }
}

function history(text: string): Draft {
  const f = parseMbankCsv(text)
  const whole = f.kind === 'transakcje'
  // Porównanie tylko dla pełnego zakresu – brak kontroli to nie jest zgodność (#10 B).
  const reaches = (snap: Snapshot | undefined): snap is Snapshot => !!snap && f.to >= snap.asOf.slice(0, 10)
  const compare = (snap: Snapshot | undefined, tx: Tx[]): CheckResult | undefined => (reaches(snap) ? { problems: mbankMismatches(snap, tx), scope: POSITIONS } : undefined)
  return {
    broker: 'mBank', routing: 'file', idsFrom: 'broker',
    accounts: [{ broker: 'mBank', number: f.number, wrapper: f.ikze ? 'IKZE' : 'Zwykły' }],
    // podatek u źródła z opisu dywidendy: uwaga, gdy przy pierwszym dopisaniu jest już na rachunku inny podatek od tej wypłaty
    rows: f.tx.map(t => ({ account: t.account, tx: t, ...(t.type === 'WHT' ? { whenAdded: (stored: Tx[]) => manualTaxRemark(t, stored) } : {}) })), ids: () => f.tx.map(t => ({ extId: t.extId! })),
    // Stare dywidendy mają tylko ISIN: nazwę bierzemy z nowszych wpisów tego samego papieru.
    after: all => { const before = new Map(all.map(t => [t.id, t.symbol])); return fillDividendNames(all).filter(t => before.get(t.id) !== t.symbol).map(t => ({ id: t.id!, changes: { symbol: t.symbol } })) },
    // #230: historia transakcji i historia finansowa mają tę samą nazwę eksportu – błąd wiersza niesie rodzaj i zamyka go tylko plik tego samego rodzaju
    problems: { rows: f.unknown.map(p => ({ ...p, kind: f.kind })), cover: coverOf([...f.tx.map(t => t.date), ...f.unknown.map(p => p.date)]), kind: f.kind },
    check: { needsTx: true,
      // w paczce plików kontrolę robimy raz, po wszystkich: w trakcie raport byłby porównany z niepełną historią
      run: ({ snapshot, tx, batch }) => (!batch && whole ? compare(snapshot, tx) : undefined),
      ...(whole ? { deferred: { name: 'mBank', order: 0, until: f.to, run: ({ snapshot, tx }) => compare(snapshot, tx), line: batchLine } } : {}) },
    message: o => {
      const snap = o.state.snapshot, mism = o.check?.problems ?? []
      const label = whole ? 'historia transakcji' : 'historia finansowa'
      const check = !snap || (o.state.batch && whole) ? '' : o.check ? (mism.length ? `; ${mism.length} różnic z raportem z ${snap.asOf.slice(0, 10)}` : `; zgodne z raportem z ${snap.asOf.slice(0, 10)}`)
        : whole ? `; zgodności z raportem z ${snap.asOf.slice(0, 10)} nie sprawdzono – historia kończy się ${f.to}` : ''
      return `mBank ${f.ikze ? 'IKZE ' : ''}(${label} ${f.from}–${f.to}): ${o.added} nowych operacji (z ${f.tx.length}), pominięto ${f.skipped} blokad/rozliczeń${check}${issuesNote(o.issues)}`
    },
  }
}

/** Liczba papierów z historii NA CHWILĘ RAPORTU vs raport mBanku – ten sam moment odcięcia co uzgodnienie na pulpicie (#10). */
function mbankMismatches(snap: Snapshot, all: Tx[]): ImportProblem[] {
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
