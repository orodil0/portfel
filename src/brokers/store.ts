import { db, getMeta } from '../db'
import { hash } from './hash'
import type { Account, ImportIssue, ImportProblem, Snapshot, SnapshotPos } from '../core/types'
import { ledger, openingFor, type Reading } from '../core/ledger'
import { rowProposal } from '../core/issues'
import { JOURNAL_KEY, type ShadowRow } from '../core/importJournal'
import { resolvedByReimport, reimportClose, closedByReimport, isFallbackPrint, type Cover } from '../core/issueClose'

/** Zapis do bazy wspólny dla modułów domów maklerskich. */

/** Wszystkie tabele, których dotyka import: jeden import = jedno zatwierdzenie (#8, #72). Błąd w dowolnym kroku niczego nie zostawia. */
export const atomic = <T>(fn: () => Promise<T>) => db.transaction('rw', [db.tx, db.raw, db.accounts, db.snapshots, db.prices, db.issues, db.valuations, db.meta], fn)

export { hash }

export async function ensureAccount(broker: string, number: string, wrapper: Account['wrapper'] = 'Zwykły') {
  const key = `${broker}|${number}`
  const cur = await db.accounts.get(key)
  if (!cur) await db.accounts.put({ key, broker, number, label: `${broker} …${number.slice(-4)}`, wrapper })
  // plik może doprecyzować propozycję (np. „IKZE WPŁATA” w mBanku), ale nigdy nie zmienia wyboru użytkownika
  else if (!cur.wrapperSet && wrapper !== 'Zwykły' && cur.wrapper === 'Zwykły') await db.accounts.update(key, { wrapper })
  return key
}

/** #73: rachunek w archiwum nie przyjmuje nowych operacji – z pliku tak samo jak z formularza. Wywoływać w transakcji zapisu. */
export async function assertNotArchived(account: string, fresh: number) {
  if (!fresh) return
  const a = await db.accounts.get(account)
  if (a?.archived) throw new Error(`plik zawiera ${fresh} ${fresh === 1 ? 'nową operację' : 'nowych operacji'} na rachunku „${a.label}”, który jest w archiwum od ${a.archived}. Nic nie zapisano. Przywróć rachunek w Dane i ustawienia › Rachunki › Archiwum i zaimportuj plik ponownie`)
}

/** Zapisuje problemy do rejestru. Ten sam wiersz z ponownego importu nie tworzy duplikatu i zachowuje status.
 *  Niezgodności z raportem (`mismatch`) danego rachunku, których już nie ma, zamykamy automatycznie. */
/** Zakres uzgodnienia, które faktycznie się odbyło: tylko w nim wolno zamknąć różnicę, której już nie ma (#10, #53). */
export interface MismatchScope { account: string; positions: boolean; cash: boolean }
const AUTO_FIXED = 'uzgodnione z raportem'
/** Początek wpisu w historii sprawy zamkniętej przez „Cofnij import”; taka sprawa wykryta ponownie znów się otwiera. */
export const UNDONE_FIXED = 'nieaktualne:'

export async function recordIssues(file: string, broker: string, account: string | undefined, probs: ImportProblem[], mismatchScope?: MismatchScope, cover: Cover | null = null, kind?: string) {
  const at = new Date().toISOString()
  // #240: sprawa „cały plik” ma w kluczu odcisk zawartości – inny błędny plik o tej samej nazwie to osobna sprawa z własną decyzją
  const key = (p: ImportProblem) => p.level === 'mismatch' ? `m:${account}:${p.symbol ?? 'gotówka'}` : `r:${broker}:${account ?? file}:${hash(p.raw)}${p.print ? `:${p.print}` : ''}${p.opId ? `:${p.opId}` : ''}`
  const report = mismatchScope ? (await db.snapshots.get(mismatchScope.account))?.asOf : undefined
  // uwaga „to już jest zapisane” dotyczy innych plików – wcześniejszy import tego samego pliku się nie liczy
  if (probs.some(p => p.about)) {
    const files = new Map((await getMeta<{ entries: { id: string; file: string }[] }>(JOURNAL_KEY, { entries: [] })).entries.map(e => [e.id, e.file]))
    probs = probs.map(p => (p.about ? { ...p, about: p.about.filter(id => files.get(id) !== file) } : p))
  }
  await db.transaction('rw', db.issues, async () => {
    const keys = new Set<string>()
    for (const p of probs) {
      let k = key(p), maybe: string | undefined
      // #240 C: nieczytelny plik o tej samej nazwie, rozmiarze i dacie dostaje własną sprawę – czy to ta sama, rozstrzyga użytkownik
      if (isFallbackPrint(p.print)) {
        const twins = (await db.issues.where('key').startsWith(k).toArray()).filter(i => i.key === k || i.key.startsWith(`${k}:`))
        if (twins.length) {
          maybe = twins.filter(i => !i.maybe).sort((a, b) => a.id! - b.id!).at(-1)?.key
          let n = 2
          while (twins.some(i => i.key === `${k}:${n}`)) n++
          k = `${k}:${n}`
        }
      }
      keys.add(k)
      let old = await db.issues.where('key').equals(k).first()
      // #269: sprawa tej samej operacji zapisana przed dołączeniem identyfikatora do klucza – przejmujemy ją razem z decyzją
      if (!old && p.opId) old = (await db.issues.where('key').equals(key({ ...p, opId: undefined })).toArray()).find(i => i.proposal?.extId === p.opId)
      const changed = old && (old.raw !== p.raw || old.reason !== p.reason)
      // różnica zamknięta automatycznie, a wykryta ponownie, wraca do otwartych; decyzje użytkownika (poprawione/pominięte) zostają
      // #230: to samo dotyczy błędu wiersza albo całego pliku zamkniętego samoczynnie przez ponowny import
      const autoClosed = !!old && ((old.status === 'fixed' && p.level === 'mismatch' && !!old.history?.at(-1)?.why.startsWith(AUTO_FIXED)) || closedByReimport(old) || (old.status === 'fixed' && !!old.history?.at(-1)?.why.startsWith(UNDONE_FIXED) && p.about?.length !== 0))
      const status = old && !changed && !autoClosed ? old.status : 'open'
      const history = [...(old?.history ?? []), ...(!old || old.status !== status ? [{ at, status, why: old ? `ponownie wykryte w ${file}` : `wykryte w ${file}` }] : [])]
      const row: ImportIssue = { ...p, ...(p.level === 'mismatch' && report ? { report } : {}), proposal: rowProposal(p, file), key: k, file, broker, account, at, status, fixTxId: old?.fixTxId, ...(maybe ? { maybe } : {}), ...(old?.manual && status === 'fixed' ? { manual: true } : {}), history }
      if (old) await db.issues.put({ ...row, id: old.id }); else await db.issues.add(row)
    }
    // 05/#230: błąd wiersza, którego ponowny import pliku o tej nazwie na tym rachunku już nie zgłasza, zamyka się sam – o ile plik obejmuje datę wiersza
    if (account) for (const i of resolvedByReimport(await db.issues.where('account').equals(account).toArray(), file, keys, account, cover, kind)) await db.issues.update(i.id!, reimportClose(i, at))
    // Tylko gdy uzgodnienie z raportem faktycznie się odbyło: różnice, których już nie ma, zamykamy z wpisem w historii (#10 B).
    if (mismatchScope) {
      const inScope = (i: ImportIssue) => i.symbol ? mismatchScope.positions : mismatchScope.cash
      const stale = (await db.issues.where('account').equals(mismatchScope.account).toArray()).filter(i => i.level === 'mismatch' && i.status === 'open' && !keys.has(i.key) && inScope(i))
      for (const i of stale) await db.issues.update(i.id!, { status: 'fixed', history: [...(i.history ?? []), { at, status: 'fixed', why: `${AUTO_FIXED} przy imporcie ${file}` }] })
    }
  })
  return probs.length
}

export { issuesNote } from './notes'

/** Bieżąca cena z raportu brokera – nie nadpisuje nowszej (np. z dziennego pliku notowań). */
/** Zwraca wiersze pominięte, bo są już nowsze (dla dziennika importów: wracają po cofnięciu nowszych). */
export async function putPrice(symbol: string, price: number, currency: string, asOf: string, source: string): Promise<ShadowRow[]> {
  const old = await db.prices.get(symbol)
  // nowsza cena wygrywa; przy tej samej dacie wygrywa cena wpisana ręcznie (#9)
  if (old && (old.asOf > asOf || (old.asOf === asOf && old.source === 'ręcznie' && source !== 'ręcznie')))
    return old.asOf > asOf ? [{ table: 'prices', key: symbol, row: { symbol, price, currency, asOf, source } as ShadowRow['row'] }] : []
  await db.prices.put({ symbol, price, currency, asOf, source })
  return []
}

export async function saveSnapshot(s: Snapshot): Promise<ShadowRow[]> {
  const old = await db.snapshots.get(s.account)
  if (old && old.asOf > s.asOf) {
    // starszy raport może mieć koszt nabycia, którego brak w nowszym (PKO: „raport instrumentów” vs „wycena na dzień”)
    // zapis tylko, gdy coś doszło: pusty zapis udawałby w dzienniku, że ten plik podaje nowszy stan
    const was = JSON.stringify(old)
    fillCosts(old, s); if (JSON.stringify(old) !== was) await db.snapshots.put(old)
    return [{ table: 'snapshots', key: s.account, row: s }, ...pricesOf(s).map(p => ({ table: 'prices' as const, key: p.symbol, row: p }))]
  }
  if (old) fillCosts(s, old)
  await db.snapshots.put(s)
  const skipped: ShadowRow[] = []
  for (const p of pricesOf(s)) skipped.push(...await putPrice(p.symbol, p.price, p.currency, p.asOf, p.source))
  return skipped
}
/** Ceny, które wynikają z raportu rachunku. */
function pricesOf(s: Snapshot) {
  const agg = new Map<string, { v: number; q: number; c: string; unknown?: boolean }>()
  for (const p of s.positions) {
    const a = agg.get(p.symbol) ?? { v: 0, q: 0, c: p.valueCurrency }
    a.v += p.value; a.q += p.quantity; if (p.noPrice) a.unknown = true; agg.set(p.symbol, a)
  }
  // pozycja bez wyceny w raporcie nie tworzy ceny 0 i nie zastępuje ceny już znanej (#9)
  return [...agg].filter(([, a]) => a.q && !a.unknown).map(([symbol, a]) => ({ symbol, price: a.v / a.q, currency: a.c, asOf: s.asOf, source: s.broker }))
}
/** Dwa różne znane numery ISIN to dwa papiery; brak numeru (PKO „wycena na dzień”) niczego nie wyklucza. */
export const isinClash = (a: SnapshotPos, b: SnapshotPos) => !!a.isin && !!b.isin && a.isin.trim().toUpperCase() !== b.isin.trim().toUpperCase()
/** ISIN, który pozycja ma z własnego pliku (przeniesiony z innego raportu nim nie jest). */
export const ownIsin = (p: SnapshotPos) => (p.isinCarried ? '' : (p.isin ?? '').trim().toUpperCase())
/**
 * Przypisuje wierszom źródła kosztu jeden do jednego: najpierw przy zgodnym ISIN, potem tylko gdy dla symbolu i ilości
 * został łącznie jeden wiersz i jedno źródło (także bez kosztu) bez sprzecznych ISIN. Kolejność wierszy nie ma znaczenia (#308).
 */
export function pairCosts(into: SnapshotPos[], from: SnapshotPos[], take: (p: SnapshotPos, q: SnapshotPos) => void) {
  const same = (a: SnapshotPos, b: SnapshotPos) => a.symbol === b.symbol && Math.abs(a.quantity - b.quantity) < 1e-9
  const rows = new Set(into), sources = new Set(from)
  for (const p of into) {
    const isin = ownIsin(p)
    if (!isin || !rows.has(p)) continue
    const mine = [...rows].filter(x => same(x, p) && ownIsin(x) === isin), theirs = [...sources].filter(x => same(x, p) && ownIsin(x) === isin)
    // mniej źródeł niż wierszy: nie wiadomo, który je dostaje – wszystko zostaje w porównaniu i blokuje eliminację
    if (theirs.length < mine.length) continue
    const equal = theirs.every(x => x.cost === theirs[0]!.cost)
    // różne kwoty: tylko gdy źródeł jest tyle co wierszy, żaden wiersz nie ma kosztu, a każde źródło ma – suma jest wtedy pewna
    if (!equal && !(theirs.length === mine.length && mine.every(x => x.cost === null) && theirs.every(x => x.cost !== null))) continue
    const doubt = theirs.find(x => x.costUncertain)
    const sorted = [...theirs].sort((a, b) => a.cost! - b.cost!)
    // niepewność jednego ze źródeł dotyczy całej grupy – inaczej o tym, który wiersz ją dostanie, decydowałaby kolejność
    mine.forEach((x, i) => { take(x, doubt ? { ...sorted[i]!, costCarried: true, costUncertain: true, costIsin: undefined } : sorted[i]!); rows.delete(x); sources.delete(sorted[i]!) })
  }
  for (const p of rows) {
    const left = [...sources].filter(x => same(x, p))
    if (left.length === 1 && [...rows].filter(x => same(x, p)).length === 1 && !isinClash(p, left[0]!)) take(p, left[0]!)
  }
}
/**
 * Uzupełnia z innego raportu tego rachunku brakujący ISIN (gdy dla symbolu jest jeden) i koszt nabycia; przy
 * niejednoznaczności koszt zostaje nieznany.
 */
function fillCosts(into: Snapshot, from: Snapshot) {
  for (const p of into.positions) if (!p.isin) {
    const isins = new Set(from.positions.filter(x => x.symbol === p.symbol && x.isin).map(x => x.isin))
    if (isins.size === 1) { p.isin = [...isins][0]; p.isinCarried = true }
  }
  pairCosts(into.positions, from.positions, (p, q) => {
    // ponowne wczytanie raportu z kosztem tego samego papieru rozstrzyga niepewność po cofnięciu importu
    if (p.costUncertain && q.cost === p.cost && !q.costCarried && ownIsin(q) && ownIsin(q) === ownIsin(p)) { p.costIsin = ownIsin(q); delete p.costUncertain }
    if (p.cost !== null || q.cost === null) return
    p.cost = q.cost; p.costCarried = true
    // niepewny koszt zostaje niepewny, dopóki nie potwierdzi go raport z własnym kosztem tego papieru
    if (q.costCarried && q.costUncertain) { p.costUncertain = true; return }
    const isin = q.costCarried ? q.costIsin : ownIsin(q)
    if (isin) p.costIsin = isin
  })
}

/**
 * #72: bilans otwarcia rachunków `targets` liczony i zapisywany wewnątrz transakcji importu (te same reguły co „Utwórz bilans”:
 * operacje po korektach wpisów, uzgodnienie na chwilę raportu). `made` – rachunki, na których bilans powstał dopiero teraz.
 */
export async function openingInTx(targets: string[]): Promise<{ changed: number; made: string[] }> {
  let changed = 0
  const made: string[] = []
  if (!targets.length) return { changed, made }
  const reading: Reading = { txEdits: await getMeta<unknown>('txEdits', {}), symbolSplits: await getMeta<unknown>('symbolSplits', {}) }
  for (const to of [...new Set(targets)]) {
    const snap = await db.snapshots.get(to)
    if (!snap) continue
    // odczyt w pętli: bilans poprzedniego rachunku jest już zapisany
    const raw = await db.tx.toArray()
    const tx = ledger(raw, reading)
    const had = raw.some(t => t.account === to && t.source === 'opening')
    const c = openingFor(snap, tx, true, reading)
    const n = c.add.length + c.update.length + c.remove.length
    if (!n) continue
    if (c.remove.length) await db.tx.bulkDelete(c.remove)
    for (const u of c.update) await db.tx.update(u.id, u.changes)
    for (const t of c.add) if (!(await db.tx.where('extId').equals(t.extId!).count())) await db.tx.add(t)
    changed += n
    if (!had) made.push(to)
  }
  return { changed, made }
}
