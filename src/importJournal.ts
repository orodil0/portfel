/**
 * Etap 4: lista importów i „Cofnij import”.
 *
 * Cofnięcie usuwa operacje, które dodał ten import i których nie potwierdza żaden inny import, oraz przywraca to, co import zmienił
 * poza operacjami (raport, ceny z raportu, wyceny dzienne, sprawy w „Do poprawy”, rachunek, przypisania, bilans otwarcia) – ale tylko
 * tam, gdzie stan nadal wygląda jak po tym imporcie. Późniejszy import, decyzja użytkownika i wpisy ręczne zostają.
 * Ręczne korekty cofniętych operacji (txEdits) zostają i wracają po ponownym imporcie pliku.
 *
 * Zatwierdzany jest konkretny plan: podgląd zwraca jego odcisk, a zapis liczy plan od nowa w transakcji i przy różnicy niczego nie
 * zmienia (jak „Cofnij dopisanie”, src/importLink.ts). „Cofnij dopisanie” to inna operacja: zostawia import, a zdejmuje samo
 * powiązanie rachunku z pliku z rachunkiem docelowym.
 */
import type { Table } from 'dexie'
import { db, getMeta, setMeta } from './db'
import { buildModel, readModelData, type ModelData } from './model'
import { ledger, openingFor, type Reading } from './core/ledger'
import { qtyAfter, sortTx } from './core/lots'
import { needsAutoOpening, type OpeningChanges } from './core/opening'
import { undoneAfter, type UndoneMap } from './core/undone'
import { UNDONE_KEY } from './importLink'
import { performance } from './core/performance'
import { accountState } from './core/accountState'
import { TX_PL, type Account, type ImportIssue, type Price, type Snapshot, type SnapshotPos, type Tx } from './core/types'
import { hash } from './brokers/hash'
import { confirmedBy, keepImports } from './core/instruments'
import { readRegistry, writeRegistry } from './brokers/instruments'
import { reportDay } from './core/staleState'
import { UNDONE_FIXED, ownIsin, pairCosts } from './brokers/store'
import { ECHO_TABLES } from './core/importJournal'
import { JOURNAL_KEY, beforeFits, readJournal, rowHash, stable, type JournalChange, type JournalEntry, type JournalTable } from './brokers/journal'

export type { JournalEntry }

/** Dane zmieniły się od wyświetlenia podglądu: nic nie zapisano, potrzebny jest nowy podgląd i nowa decyzja. */
export class ImportUndoChanged extends Error {
  constructor(public gone = false) {
    super(gone ? 'Tego importu nie ma już na liście albo został cofnięty w innej karcie. Nic nie zmieniono.' : 'Dane zmieniły się od wyświetlenia podglądu. Nic nie zmieniono – sprawdź nowy podgląd i zdecyduj jeszcze raz.')
    this.name = 'ImportUndoChanged'
  }
}

export interface JournalRow extends Omit<JournalEntry, 'changes'> { labels: string[]; canUndo: boolean }
/** Lista importów, najnowsze pierwsze. */
export async function importJournal(): Promise<JournalRow[]> {
  const j = await readJournal(), names = new Map((await db.accounts.toArray()).map(a => [a.key, a.label]))
  return j.entries.map(({ changes, ...e }) => ({ ...e, labels: e.accounts.map(a => names.get(a) ?? a), canUndo: !!changes && !e.undone })).reverse()
}

const table = (t: JournalTable) => (db as any)[t] as Table<any, any>
const current = async (c: JournalChange) => { const row = await table(c.table).where(':id').equals(c.key as any).first(); return c.table === 'meta' ? row?.value : row }
const META_LABEL: Record<string, string> = { accountAliases: 'zapamiętane przypisania rachunków', importLinks: 'powiązania plików dopisanych do innych rachunków', importChoices: 'decyzje z kart importu', columnAliases: 'zapamiętany układ kolumn' }
const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many}`

interface Balance {
  account: string
  /** Wpisy bilansu dodane przez ten import, które zostają. */
  kept: Tx[]
  changes: OpeningChanges
  /** Importy, do których bilans teraz należy (cofnięcie ostatniego z nich go zabierze). */
  imports: string[]
}

interface Plan {
  /** Operacje usuwane: dodane przez ten import i niepotwierdzone przez żaden inny. */
  remove: Tx[]
  /** Operacje, które zostają, bo jest także w innym imporcie – tracą tylko znacznik tego importu. */
  unlink: Tx[]
  /** #267: zmienione ręcznie – zostają. */
  edited: Tx[]
  /** #267: import sprzed oznaczania edycji – operacje, o których użytkownik decyduje (`keep` = zostaje), i te zostawione. */
  check?: { tx: Tx; keep: boolean; suspect: boolean }[]
  spared: Tx[]
  /** Starszy raport wraca w miejsce cofanego: import, który go podał, przejmuje zmianę. */
  take: { from: string; change: JournalChange }[]
  /** Rachunki, których dotyczy plan: z chwili importu i te, na których operacje są dziś. */
  accounts: string[]
  /** Wiersze przywracane do stanu sprzed importu. */
  revert: JournalChange[]
  /** Zmiany, których nie da się cofnąć teraz, bo wiersz zmienił potem inny import: przechodzą na niego – cofnięcie tamtego importu przywróci stan sprzed obu. */
  pass: { to: string; change: JournalChange }[]
  /** Bilans otwarcia rachunku, na którym zostają inne operacje: nie znika, tylko jest uzgadniany z raportem. */
  balances: Balance[]
  restore: string[]
  stays: string[]
  /** Papiery, których ilość po cofnięciu byłaby ujemna (liczone z operacji po korektach, z podziałami i scaleniami). */
  negative: { key: string; symbol: string; quantity: number }[]
  /** Otwarte sprawy w „Do poprawy”, które tracą sens. */
  stale: ImportIssue[]
  /** Raporty z kosztem przejętym z tego importu – już bez niego. */
  costs: Snapshot[]
  print: string
}

/** Pozostałe importy, które nadal da się cofnąć (zmianę przejmuje ten, który zapisał wiersz po cofanym imporcie). */
const liveOf = (j: { entries: JournalEntry[] }, e: JournalEntry) => j.entries.filter(l => l !== e && !l.undone)
/** Importy już cofnięte. */
const undoneIn = (j: { entries: JournalEntry[] }) => new Set(j.entries.filter(l => l.undone).map(l => l.id))
const newerOf = (j: { entries: JournalEntry[] }, e: JournalEntry) => new Set(j.entries.slice(j.entries.indexOf(e) + 1))
/** CSV: identyfikator to skrót treści wiersza z rachunkiem – gdy nie pasuje do wpisu, wpis zmieniono po imporcie. */
const changedCsv = (t: Tx) => {
  const m = /^csv2:([^:]+):\d+$/.exec(t.extId ?? '')
  return !!m && hash([t.account, t.date, t.type, t.symbol, t.quantity, t.price, t.amount, t.currency, t.fee].join('|')) !== m[1]
}

/** Plan cofnięcia na bieżącym stanie bazy. */
type CostRow = NonNullable<JournalEntry['costs']>[number]
type Claim = { cost: number; isin: string }
const groupBy = <K, V>(items: Iterable<V>, key: (v: V) => K) => {
  const out = new Map<K, V[]>()
  for (const v of items) { const k = key(v), list = out.get(k); if (list) list.push(v); else out.set(k, [v]) }
  return out
}
const sameCost = (a: CostRow, p: SnapshotPos, cost = p.cost) => a[0] === p.symbol && Math.abs(a[1] - p.quantity) < 1e-9 && a[2] === cost

/**
 * Które przejęte koszty nadal ktoś podaje: tak (zgodny ISIN) albo nie wiadomo (brak numeru lub raport ma też drugą partię
 * tego papieru o innym koszcie); braku w wyniku – nikt. Jeden wiersz raportu pokrywa jeden wiersz pozycji, a wierszy
 * z różnych raportów nie sumujemy, bo mogą opisywać tę samą sztukę – liczy się raport, który pokrywa najwięcej (#309).
 */
function covered(positions: SnapshotPos[], claims: Map<SnapshotPos, Claim>, reports: { costs: CostRow[]; bare: JournalEntry['bare'] }[]) {
  const out = new Map<SnapshotPos, 'yes' | 'unsure'>()
  const take = <T,>(list: T[], fits: (x: T) => boolean) => { const i = list.findIndex(fits); if (i >= 0) list.splice(i, 1); return i >= 0 }
  const use = (left: CostRow[], p: SnapshotPos, cost: number, fits: (isin: string) => boolean) => take(left, a => sameCost(a, p, cost) && fits(a[3] ?? ''))
  for (const [symbol, all] of groupBy(claims, ([p]) => p.symbol)) {
    // z każdego raportu najpierw znikają wiersze, które mają już swoje pozycje: z własnym kosztem i bez kosztu
    const pools = reports.map(r => {
      let left = r.costs.filter(a => a[0] === symbol)
      const bare = (r.bare ?? []).filter(a => a[0] === symbol)
      for (const p of positions) if (p.symbol === symbol && !claims.has(p)) {
        if (p.cost === null) take(bare, a => Math.abs(a[1] - p.quantity) < 1e-9 && (!a[2] || !ownIsin(p) || a[2] === ownIsin(p)))
        else if (!p.costCarried && !use(left, p, p.cost, x => !!x && x === ownIsin(p))) use(left, p, p.cost, x => !x || !ownIsin(p))
      }
      // do szukania drugiej partii znikają tylko wiersze przypisane pewnie (po ISIN) – wiersz bez numeru nie wie, który jest jego
      const other = r.costs.filter(a => a[0] === symbol), empty = (r.bare ?? []).filter(a => a[0] === symbol)
      for (const p of positions) if (p.symbol === symbol && !claims.has(p) && ownIsin(p)) {
        if (p.cost === null) take(empty, a => Math.abs(a[1] - p.quantity) < 1e-9 && a[2] === ownIsin(p))
        else if (!p.costCarried) use(other, p, p.cost, x => x === ownIsin(p))
      }
      // wiersz bez numeru pasujący do dwóch różnych papierów nie podtrzymuje żadnego – chyba że starczy takich wierszy dla obu
      const rows = [...left]
      const open = all.filter(([p, c]) => !(c.isin && use(rows, p, c.cost, x => x === c.isin)))
      left = left.filter(a => {
        if (a[3]) return true
        const papers = new Set(open.filter(([p, c]) => c.isin && sameCost(a, p, c.cost)).map(([, c]) => c.isin))
        return papers.size <= left.filter(b => !b[3] && b[1] === a[1] && b[2] === a[2]).length
      })
      return { left, bare, other, empty, complete: r.bare !== undefined }
    })
    // dwa znane różne ISIN to na pewno różne sztuki; wiersz bez numeru łączy całą grupę
    const groups = all.every(([, c]) => c.isin) ? [...groupBy(all, ([, c]) => c.isin)].sort(([a], [b]) => a.localeCompare(b)).map(([, g]) => g) : [all]
    for (const group of groups) {
      let best = new Map<SnapshotPos, 'yes' | 'unsure'>(), score = 0, from = -1, rest: CostRow[] = []
      pools.forEach((pool, at) => {
        const left = [...pool.left], got = new Map<SnapshotPos, 'yes' | 'unsure'>()
        for (const [p, c] of group) if (c.isin && use(left, p, c.cost, x => x === c.isin)) got.set(p, 'yes')
        // wiersze bez numeru na końcu: tylko one mogą wziąć dowolne źródło
        for (const [p, c] of [...group].sort((a, b) => Number(!a[1].isin) - Number(!b[1].isin)))
          if (!got.has(p) && use(left, p, c.cost, x => !x || !c.isin)) got.set(p, 'unsure')
        // druga partia tego samego papieru o innym koszcie (albo bez kosztu): nie wiadomo, która została
        const other = [...pool.other]
        for (const [p, c] of group) if (got.get(p) === 'yes') use(other, p, c.cost, x => x === c.isin)
        for (const [p, c] of group) if (got.get(p) === 'yes') {
          const rival = (q: number, isin: string) => Math.abs(q - p.quantity) < 1e-9 && isin === c.isin
          if (other.some(a => rival(a[1], a[3] ?? '') && a[2] !== c.cost) || pool.empty.some(a => rival(a[1], a[2]))) got.set(p, 'unsure')
        }
        // niepełny wpis mógł mieć drugą partię bez kosztu, o której nie wiemy
        if (!pool.complete) for (const p of got.keys()) got.set(p, 'unsure')
        const value = got.size * (group.length + 1) + [...got.values()].filter(x => x === 'yes').length
        if (value > score) { best = got; score = value; from = at; rest = left }
      })
      // wykorzystanego wiersza nie dostanie już inny papier
      if (from >= 0) pools[from]!.left = rest
      for (const [p, how] of best) out.set(p, how)
    }
  }
  return out
}

async function planOf(e: JournalEntry, live: JournalEntry[], newer: Set<JournalEntry>, undone: Set<string>, keep?: number[]): Promise<Plan> {
  const pass: Plan['pass'] = [], take: Plan['take'] = []
  const later = live.filter(l => l.changes)
  const hashOf = (t: JournalTable, v: unknown) => (v === null || v === undefined ? '' : rowHash(t, v))
  const heir = (c: JournalChange, among = later) => among.find(l => l.changes?.some(x => x.table === c.table && stable(x.key) === stable(c.key) && hashOf(c.table, x.before) === c.after))
  const mine = await db.tx.filter(t => !!t.imports?.includes(e.id)).toArray()
  // #267: operacja zmieniona ręcznie zostaje – traci tylko znacznik tego importu
  const only = mine.filter(t => t.imports!.length === 1)
  let remove = only.filter(t => !t.handEdited)
  const edited = only.filter(t => t.handEdited), unlink = mine.filter(t => t.imports!.length > 1)
  let check: Plan['check'], spared: Tx[] = []
  if (!e.marked) {
    const chosen = keep && new Set(keep)
    check = remove.filter(t => t.source !== 'opening').map(tx => ({ tx, suspect: changedCsv(tx), keep: chosen ? chosen.has(tx.id!) : changedCsv(tx) }))
    const stay = new Set(check.filter(c => c.keep).map(c => c.tx.id!))
    spared = remove.filter(t => stay.has(t.id!))
    remove = remove.filter(t => !stay.has(t.id!))
  }
  const gone = new Set(remove.map(t => t.id!))
  const revert: JournalChange[] = [], created: JournalChange[] = []
  const count: Partial<Record<JournalTable, number>> = {}, kept: Partial<Record<JournalTable, number>> = {}
  const restore: string[] = [], stays: string[] = []
  let broken = 0
  const skippedAsOf = new Map<string, string>()
  for (const c of e.changes ?? []) {
    // wpis, którego wiersz „sprzed” nie należy do swojego klucza, nie jest wykonywany (zapisałby dane pod innym kluczem)
    if (!beforeFits(c.table, c.key, c.before)) { broken++; continue }
    const cur = await current(c)
    const same = cur === undefined ? c.after === '' : rowHash(c.table, cur) === c.after
    // zmienił to później tylko pominięty starszy raport (np. uzupełnił koszt) – nadal wraca on sam, bez danych cofanego
    // po uzupełnieniach mógł go zastąpić nowszy raport – wtedy bieżący stan jest jego i zostaje; idziemy łańcuchem do końca
    const fills = (l: JournalEntry) => !!l.shadow?.some(x => x.table === c.table && stable(x.key) === stable(c.key))
    let after = same ? undefined : heir(c)
    for (const seen = new Set<JournalEntry>(); after && fills(after) && !seen.has(after);) {
      seen.add(after)
      const own = after.changes!.find(x => x.table === c.table && stable(x.key) === stable(c.key))
      const next = own && heir(own, later.filter(l => !seen.has(l)))
      if (!next) break
      after = next
    }
    const filled = !!after && fills(after)
    // także gdy wiersz wygląda jak po tym imporcie, ale późniejszy zmienił go i kolejny przywrócił tę samą treść – dane należą dalej do nich
    // wiersz bez zmian: dane przejmuje tylko import PÓŹNIEJSZY; wcześniejszy, który przypadkiem zastał tę samą treść, nie jest spadkobiercą
    const to = same ? heir(c, later.filter(l => newer.has(l))) : after
    if ((!same || to) && !filled) { if (to) pass.push({ to: to.id, change: c })
      kept[c.table] = (kept[c.table] ?? 0) + 1; if (c.table === 'meta') stays.push(`${META_LABEL[c.key as string] ?? c.key}: zmienione po tym imporcie`); continue }
    // #314: stan cofanego importu zastąpił starszy (błąd dawnego cofania), a ten sam plik wczytano już wcześniej i tamten import
    // nadal obowiązuje – zostaje jego stan; cofnięcie tamtego importu przywróci to, co było przed oboma
    if (c.table === 'snapshots' && same && cur && (!c.before || (c.before as Snapshot).asOf < (cur as Snapshot).asOf)) {
      const first = live.find(l => !newer.has(l) && l.print === e.print && l.accounts.includes(c.key as string))
      if (first) {
        if (first.changes) pass.push({ to: first.id, change: c })
        stays.push('raport rachunku: ten sam plik wczytano już wcześniej i tamten import nadal obowiązuje')
        continue
      }
    }
    let back = c
    if (ECHO_TABLES.includes(c.table)) {
      const key = stable(c.key), at = (x: unknown) => stable(x) === key
      // te same dane podał też inny wczytany plik – zostają, a zmiana przechodzi na niego
      const holder = [...live].sort((a, b) => Number(!b.changes) - Number(!a.changes)).reverse().find(l => l.echo?.some(([t, k, h]) => t === c.table && at(k) && h === c.after))
      if (holder) { if (holder.changes) pass.push({ to: holder.id, change: c }); continue }
      // pominięty wcześniej starszy raport wraca, jeśli po cofnięciu nie ma nowszego; z kilku wygrywa najnowszy
      const skipped = live.flatMap(l => (l.shadow ?? []).filter(x => x.table === c.table && at(x.key)).map(x => ({ l, x })))
        .sort((a, b) => a.x.row.asOf.localeCompare(b.x.row.asOf)).at(-1)
      if (skipped && (c.before === null || (c.before as { asOf: string }).asOf < skipped.x.row.asOf)) {
        back = { ...c, before: skipped.x.row }
        if (c.table === 'snapshots') skippedAsOf.set(c.key as string, skipped.x.row.asOf)
        take.push({ from: skipped.l.id, change: { table: c.table, key: c.key, before: c.before, after: rowHash(c.table, skipped.x.row) } })
      }
    }
    // operacja zmieniona przez import (np. uzupełniona nazwa), ale dodana i usuwana przez niego – nie ma czego przywracać
    if (c.table === 'tx' && gone.has(c.key as number)) continue
    if (c.table === 'accounts' && c.before === null) { created.push(c); continue }
    revert.push(back); count[c.table] = (count[c.table] ?? 0) + 1
    if (c.table === 'meta') restore.push(META_LABEL[c.key as string] ?? String(c.key))
    if (c.table === 'snapshots') restore.push(back.before ? `raport rachunku z ${(back.before as Snapshot).asOf.slice(0, 10)} (${back === c ? 'poprzedni' : 'starszy, pominięty przy wczytaniu'})` : 'raport rachunku wczytany tym importem zostanie usunięty')
  }
  // wraca pominięty starszy raport – wracają też jego ceny papierów, których cofany import nie dotykał, o ile nie ma nowszych
  for (const { from, change } of take.filter(h => h.change.table === 'snapshots')) {
    for (const x of live.find(l => l.id === from)?.shadow ?? []) {
      if (x.table !== 'prices' || (e.changes ?? []).some(c => c.table === 'prices' && stable(c.key) === stable(x.key))) continue
      if (x.row.asOf !== skippedAsOf.get(change.key as string)) continue
      const cur = await db.prices.get(x.key as string)
      if (cur && cur.asOf >= x.row.asOf) continue
      revert.push({ table: 'prices', key: x.key, before: x.row, after: cur ? rowHash('prices', cur) : '' })
      take.push({ from, change: { table: 'prices', key: x.key, before: cur ?? null, after: rowHash('prices', x.row) } })
      count.prices = (count.prices ?? 0) + 1
    }
  }
  // rachunek utworzony przez import znika tylko, gdy po cofnięciu jest pusty: bez operacji, raportu i wycen
  for (const c of created) {
    const key = c.key as string, label = ((await db.accounts.get(key)) as Account | undefined)?.label ?? key
    const left = (await db.tx.where('account').equals(key).toArray()).filter(t => !gone.has(t.id!)).length
    const snap = await db.snapshots.get(key), snapGoes = revert.some(r => r.table === 'snapshots' && r.key === key && r.before === null)
    const days = await db.valuations.where('account').equals(key).count(), daysGo = revert.filter(r => r.table === 'valuations' && (r.key as string[])[0] === key && r.before === null).length
    if (left || (snap && !snapGoes) || days > daysGo) {
      stays.push(`rachunek „${label}”: zostaje, bo ma inne dane`)
      // rachunek zniknie przy cofnięciu ostatniego importu, który coś na nim zapisał
      const to = [...later].reverse().find(l => l.changes && l.accounts.includes(key) && !l.changes.some(x => x.table === 'accounts' && x.key === key))
      if (to) pass.push({ to: to.id, change: c })
      continue
    }
    revert.push(c); restore.push(`rachunek „${label}” utworzony tym importem zostanie usunięty`)
  }
  if (broken) stays.push(`niespójne wpisy dziennika pominięte: ${broken}`)
  if (count.prices) restore.push(`ceny z raportu: ${count.prices}`)
  if (count.valuations) restore.push(`wyceny dzienne: ${plural(count.valuations, 'dzień', 'dni', 'dni')}`)
  if (count.issues) restore.push(`sprawy w „Do poprawy” bez Twojej decyzji: ${count.issues}`)
  if (count.tx) restore.push(`wpisy zmienione przez import (np. uzupełniona nazwa): ${count.tx}`)
  if (kept.snapshots) stays.push('raport rachunku: obecny pochodzi z późniejszego importu')
  if (kept.prices) stays.push(`ceny zmienione później: ${kept.prices}`)
  if (kept.valuations) stays.push(`wyceny dzienne zmienione później: ${kept.valuations}`)
  if (kept.issues) stays.push(`sprawy w „Do poprawy” z Twoją decyzją albo zmienione później: ${kept.issues}`)
  if (kept.accounts) stays.push('rachunek: zmieniony po tym imporcie')
  if (kept.tx) stays.push(`wpisy zmienione później: ${kept.tx}`)
  const shared = unlink.filter(t => t.source !== 'opening').length
  if (shared) stays.push(`${plural(shared, 'operacja zostaje', 'operacje zostają', 'operacji zostaje')}, bo jest także w innym imporcie`)
  if (edited.length) {
    const names = new Map((await db.accounts.toArray()).map(a => [a.key, a.label]))
    for (const t of edited) stays.push(`zmieniona ręcznie, zostaje: ${t.date.slice(0, 10)} ${TX_PL[t.type]}${t.symbol ? ` ${t.symbol}` : ''}${t.quantity ? ` ${t.quantity} szt.` : t.amount ? ` ${t.amount} ${t.currency}` : ''} · „${names.get(t.account) ?? t.account}”`)
  }
  // bilans otwarcia: po każdej zmianie aplikacja uzgadnia go z raportem (syncOpenings), więc plan liczy to samo na każdym rachunku,
  // z którego coś usuwa albo przywraca – bez względu na to, do kogo bilans należy. Bilans dodany tylko przez ten import znika, gdy
  // na rachunku nie zostaje nic innego; przy innych operacjach zostaje.
  const balances: Balance[] = []
  const txBefore = new Map(revert.filter(c => c.table === 'tx' && c.before).map(c => [c.key as number, c.before as Tx]))
  const touchedAccounts = new Set([...remove.map(t => t.account), ...[...txBefore.values()].map(t => t.account)])
  for (const account of touchedAccounts) {
    const snapBack = revert.find(c => c.table === 'snapshots' && c.key === account)
    const snap = snapBack ? snapBack.before as Snapshot | null : await db.snapshots.get(account)
    if (!snap) continue
    const all = await db.tx.where('account').equals(account).toArray()
    const others = all.filter(t => !gone.has(t.id!) && t.source !== 'opening')
    const kept = others.length ? remove.filter(t => t.account === account && t.source === 'opening') : []
    remove = remove.filter(t => !kept.includes(t))
    for (const t of kept) gone.delete(t.id!)
    const rest = all.filter(t => !gone.has(t.id!)).map(t => txBefore.get(t.id!) ?? t)
    if (!rest.some(t => t.source === 'opening')) continue
    const reading: Reading = { txEdits: await getMeta<unknown>('txEdits', {}), symbolSplits: await getMeta<unknown>('symbolSplits', {}) }
    const booked = ledger(rest, reading)
    const changes = openingFor(snap, booked, needsAutoOpening(snap, booked), reading)
    if (!kept.length && !changes.add.length && !changes.update.length && !changes.remove.length) continue
    balances.push({ account, kept, changes, imports: kept.length ? [...new Set(others.flatMap(t => t.imports ?? []))].filter(x => x !== e.id).sort() : [] })
    restore.push('bilans otwarcia zostanie uzgodniony z raportem')
  }
  if (spared.length) stays.push(`${plural(spared.length, 'operacja zostaje', 'operacje zostają', 'operacji zostaje')}, bo mogła zostać zmieniona ręcznie (wybór poniżej)`)
  // skutek dla ilości: wszystkie papiery, których dotyczy usuwana albo przywracana operacja (także sam podział), liczone na operacjach,
  // które zostaną – po korektach, w kolejności księgowania. Wynik wchodzi do odcisku: operacja dopisana po podglądzie unieważnia zgodę.
  const txBack = new Map(revert.filter(c => c.table === 'tx' && c.before).map(c => [c.key as number, c.before as Tx]))
  const pairs = new Set([...remove, ...txBack.values()].filter(t => t.symbol).map(t => `${t.account}\n${t.symbol}`))
  for (const c of revert) if (c.table === 'tx') { const cur = await db.tx.get(c.key as number); if (cur?.symbol) pairs.add(`${cur.account}\n${cur.symbol}`) }
  const negative: Plan['negative'] = []
  if (pairs.size) {
    const reading: Reading = { txEdits: await getMeta<unknown>('txEdits', {}), symbolSplits: await getMeta<unknown>('symbolSplits', {}) }
    const accounts = [...new Set([...pairs].map(k => k.split('\n')[0]!))]
    const left = (await db.tx.where('account').anyOf(accounts).toArray()).filter(t => !gone.has(t.id!)).map(t => txBack.get(t.id!) ?? t)
    const read = ledger(left, reading)
    // #68: symbol z pliku może oznaczać dwa walory – ilość sprawdzamy dla każdego waloru, na który rozchodzą się operacje symbolu
    const papers = new Set<string>()
    left.forEach((t, i) => { if (t.symbol && pairs.has(`${t.account}\n${t.symbol}`)) papers.add(`${t.account}\n${read[i]!.symbol}`) })
    const booked = sortTx([...read])
    for (const k of [...papers].sort()) {
      const [key, symbol] = k.split('\n') as [string, string]
      const q = booked.filter(t => t.account === key && t.symbol === symbol).reduce((s, t) => qtyAfter(s, t), 0)
      if (q < -1e-9) negative.push({ key, symbol, quantity: Math.round(q * 1e8) / 1e8 })
    }
  }
  // koszt nabycia przejęty z raportu z tego pliku znika, chyba że inny wczytany plik podaje ten sam
  const costs: Snapshot[] = []
  // #309: ta sama kwota innego papieru niczego nie potwierdza; starsze wpisy dziennika nie mają ISIN, więc ani nie potwierdzają, ani nie wykluczają
  for (const account of e.accounts) {
    const back = revert.find(c => c.table === 'snapshots' && c.key === account)
    const cur = await db.snapshots.get(account)
    const snap = back ? back.before as Snapshot | null : cur
    if (!snap) continue
    const claims = new Map<SnapshotPos, Claim>()
    for (const p of snap.positions) {
      const mine = p.costCarried ? e.costs?.find(a => sameCost(a, p)) : undefined
      if (mine) claims.set(p, { cost: p.cost!, isin: ownIsin(p) || p.costIsin || mine[3] || '' })
    }
    // cofnięcie przywraca stan sprzed uzupełnienia, ale ten sam koszt może podawać inny wczytany raport – znów jeden do jednego
    if (back && cur) pairCosts(snap.positions, cur.positions, (p, q) => {
      if (p.cost === null && q.cost !== null && q.costCarried) claims.set(p, { cost: q.cost, isin: ownIsin(p) || q.costIsin || '' })
    })
    const stated = covered(snap.positions, claims, live.filter(l => l.accounts.includes(account)).map(l => ({ costs: l.costs ?? [], bare: l.bare })))
    const gone: string[] = [], unsure: string[] = []
    const positions = snap.positions.map(p => {
      const claim = claims.get(p)
      if (!claim) return p
      const { costCarried: _c, costIsin: _i, costUncertain: _u, ...rest } = p
      const how = stated.get(p)
      if (!how) { gone.push(p.symbol); return { ...rest, cost: null } }
      if (how === 'unsure') unsure.push(p.symbol)
      return { ...rest, cost: claim.cost, costCarried: true, ...(how === 'yes' ? { costIsin: claim.isin } : { costUncertain: true }) }
    })
    if (claims.size) costs.push({ ...snap, positions })
    if (gone.length) restore.push(`koszt nabycia przejęty z tego raportu zostanie usunięty: ${gone.join(', ')}`)
    if (unsure.length) restore.push(`koszt nabycia zostaje, ale nie wiadomo, czy dotyczy tego papieru (trafi do „Kosztów do sprawdzenia”): ${unsure.join(', ')}`)
  }
  // #314: gdy nie da się zachować takiego stanu, ostrzegamy przed zatwierdzeniem
  const registry = await readRegistry()
  for (const c of revert) if (c.table === 'snapshots') {
    const day = reportDay(c.key as string, live, registry), after = (c.before as Snapshot | null)?.asOf.slice(0, 10) ?? ''
    if (day && after < day) restore.push(`⚠ po cofnięciu stan rachunku będzie starszy niż raport z ${day} z nadal obowiązującego importu – wczytaj potem ten raport ponownie`)
  }
  // „Do poprawy”: otwarte sprawy, które po cofnięciu nie mają już podstawy. Decyzji użytkownika nie ruszamy.
  const dropped = new Set(revert.filter(c => c.table === 'issues').map(c => c.key as number))
  const reportAfter = async (account: string) => { const back = revert.find(c => c.table === 'snapshots' && c.key === account); return back ? (back.before as Snapshot | null)?.asOf : (await db.snapshots.get(account))?.asOf }
  const stale: ImportIssue[] = []
  // także sprawy, które cofnięcie dopiero przywraca (stan sprzed importu) – przywrócona uwaga o cofniętym pliku też jest nieaktualna
  const restored = revert.filter(c => c.table === 'issues' && c.before).map(c => c.before as ImportIssue).filter(i => i.status === 'open')
  const open = (await db.issues.where('status').equals('open').toArray()).filter(i => !dropped.has(i.id!))
  for (const i of [...open, ...restored].sort((a, b) => a.id! - b.id!)) {
    if (i.level === 'mismatch') { if (!restored.includes(i) && i.report && i.account && (e.accounts.includes(i.account) || mine.some(t => t.account === i.account)) && (await reportAfter(i.account)) !== i.report) stale.push(i) }
    else if (i.by === e.id || (!!i.about?.length && i.about.every(x => x === e.id || undone.has(x)))) stale.push(i)
  }
  if (stale.length) restore.push(`sprawy w „Do poprawy” zamknięte jako nieaktualne: ${stale.length}`)
  // spis walorów: cofnięcie zdejmuje potwierdzenia tego importu (po identyfikatorze, niezależnie od `revert`)
  const facts = confirmedBy(await readRegistry(), e.id)
  if (facts.gone) restore.push(`ISIN, rynek i waluta zapamiętane z tego pliku: ${facts.gone}`)
  // bieżące rachunki operacji planu – wpis mógł zostać przeniesiony po imporcie
  const accounts = [...new Set([...e.accounts, ...mine.map(t => t.account)])]
  // #270: korekty (txEdits) operacji objętych planem należą do tego, co użytkownik zatwierdza
  const corrections = await getMeta<Record<string, unknown>>('txEdits', {})
  const touched = [...mine, ...await db.tx.bulkGet(revert.filter(c => c.table === 'tx').map(c => c.key as number))]
  const fixes = touched.flatMap(t => (t?.extId && corrections[t.extId] ? [[t.id, corrections[t.extId]]] : []))
  const was = (c: JournalChange) => (c.before === null ? '' : rowHash(c.table, c.before))
  const print = hash(stable({ id: e.id, facts, remove: remove.map(t => [t.id, rowHash('tx', t)]), unlink: unlink.map(t => [t.id, t.imports]), revert: revert.map(c => [c.table, c.key, c.after, was(c)]),
    pass: pass.map(x => [x.to, x.change.table, x.change.key, was(x.change)]), stays, negative,
    edited: edited.map(t => [t.id, rowHash('tx', t)]), fixes, spared: spared.map(t => [t.id, rowHash('tx', t)]), stale: stale.map(x => [x.id, x.reason]), costs, take: take.map(x => [x.from, x.change.table, x.change.key, x.change.after]), balances: balances.map(b => [b.account, b.kept.map(t => [t.id, rowHash('tx', t)]), b.changes, b.imports]) }))
  return { stale, costs, remove, unlink, edited, check, spared, take, accounts, revert, pass, balances, restore, stays, negative, print }
}

export interface UndoPreview {
  entry: JournalRow
  /** Operacje, które znikną, i ile z nich ma ręczną korektę (korekta zostaje i wróci po ponownym imporcie pliku). */
  remove: number
  edited: number
  kept: number
  restore: string[]
  stays: string[]
  /** Papiery, których ilość po cofnięciu spadłaby poniżej zera (zostają sprzedaże z innych źródeł). */
  negative: { account: string; symbol: string; quantity: number }[]
  /** Wartość portfela oraz stan rachunków przed i po cofnięciu. */
  value: { before: number; after: number }
  accounts: { key: string; label: string; before: string; after: string }[]
  /** #267: import sprzed oznaczania ręcznych edycji – operacje do usunięcia z możliwością zostawienia (`keep`). */
  check?: { id: number; text: string; keep: boolean; suspect: boolean }[]
  print: string
}

const valueOf = (m: Awaited<ReturnType<typeof buildModel>>, today: string) => performance(m.engine, m.tx, m.holdings, m.fx, () => true, today, m.reports, m.capital, m.capitalConfirmed).endValue
const stateText = (m: Awaited<ReturnType<typeof buildModel>>, key: string) => {
  if (!m.accounts.has(key)) return 'rachunku nie będzie'
  const s = accountState(m, key)
  const cash = s.cashUnknown ? 'gotówka nieznana' : s.cash.length ? `gotówka ${s.cash.map(c => `${c.amount.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${c.currency}`).join(', ')}` : 'bez gotówki'
  return `${plural(s.positions.length, 'pozycja', 'pozycje', 'pozycji')}, ${cash}`
}

/** Podgląd skutku cofnięcia importu. Niczego nie zapisuje (poza pamięcią kursów, jak każde przeliczenie). */
export async function previewImportUndo(id: string, keep?: number[]): Promise<UndoPreview | null> {
  const j = await readJournal(), e = j.entries.find(x => x.id === id)
  if (!e || !e.changes || e.undone) return null
  const p = await planOf(e, liveOf(j, e), newerOf(j, e), undoneIn(j), keep)
  const edits = await getMeta<Record<string, unknown>>('txEdits', {})
  const data = await readModelData(), today = new Date().toISOString()
  const gone = new Set(p.remove.map(t => t.id!))
  const back = (t: JournalTable) => p.revert.filter(c => c.table === t)
  const snaps = new Map(back('snapshots').map(c => [c.key as string, c.before as Snapshot | null]))
  const prices = new Map(back('prices').map(c => [c.key as string, c.before as Price | null]))
  const dropped = new Set(back('accounts').filter(c => c.before === null).map(c => c.key as string))
  const txBack = new Map(back('tx').map(c => [c.key as number, c.before as Tx]))
  const bal = p.balances.map(b => b.changes), balGone = new Set(bal.flatMap(c => c.remove)), balNew = new Map(bal.flatMap(c => c.update.map(u => [u.id, u.changes] as const)))
  const after: ModelData = { ...data,
    tx: [...data.tx.filter(t => !gone.has(t.id!) && !balGone.has(t.id!)).map(t => txBack.get(t.id!) ?? t).map(t => (balNew.has(t.id!) ? { ...t, ...balNew.get(t.id!) } : t)), ...bal.flatMap(c => c.add)],
    accounts: data.accounts.filter(a => !dropped.has(a.key)),
    snapshots: [...data.snapshots.filter(s => !snaps.has(s.account)), ...[...snaps.values()].filter((s): s is Snapshot => !!s)].map(s => p.costs.find(c => c.account === s.account) ?? s),
    prices: [...data.prices.filter(x => !prices.has(x.symbol)), ...[...prices.values()].filter((x): x is Price => !!x)] }
  const mb = await buildModel(db, data), ma = await buildModel(db, after)
  const names = new Map(data.accounts.map(a => [a.key, a.label]))
  const negative: UndoPreview['negative'] = p.negative.map(n => ({ account: names.get(n.key) ?? n.key, symbol: n.symbol, quantity: n.quantity }))
  const row = (await importJournal()).find(x => x.id === id)!
  return { entry: row, remove: p.remove.length, edited: p.remove.filter(t => t.extId && edits[t.extId]).length, kept: p.unlink.filter(t => t.source !== 'opening').length, restore: p.restore, stays: p.stays, negative,
    value: { before: valueOf(mb, today), after: valueOf(ma, today) },
    accounts: p.accounts.map(key => ({ key, label: names.get(key) ?? key, before: stateText(mb, key), after: stateText(ma, key) })), print: p.print,
    ...(p.check?.length ? { check: p.check.map(({ tx: t, keep: k, suspect }) => ({ id: t.id!, keep: k, suspect,
      text: `${t.date.slice(0, 10)} ${TX_PL[t.type]}${t.symbol ? ` ${t.symbol}` : ''}${t.quantity ? ` ${t.quantity} szt.` : t.amount ? ` ${t.amount} ${t.currency}` : ''} · „${names.get(t.account) ?? t.account}”` })) } : {}) }
}

/**
 * Cofa import według ZATWIERDZONEGO planu: w transakcji plan jest liczony od nowa i porównywany z odciskiem z podglądu. Przy różnicy
 * (inna karta zmieniła dane) nic nie jest zapisywane – ImportUndoChanged.
 */
export async function undoImport(id: string, print: string, keep?: number[]): Promise<{ removed: number; kept: number }> {
  let out = { removed: 0, kept: 0 }
  await db.transaction('rw', [db.tx, db.accounts, db.snapshots, db.prices, db.valuations, db.issues, db.meta], async () => {
    const j = await readJournal(), e = j.entries.find(x => x.id === id)
    if (!e || !e.changes || e.undone) throw new ImportUndoChanged(true)
    const p = await planOf(e, liveOf(j, e), newerOf(j, e), undoneIn(j), keep)
    if (p.print !== print) throw new ImportUndoChanged()
    await db.tx.bulkDelete(p.remove.map(t => t.id!))
    const stay = [...p.unlink, ...p.edited, ...p.spared]
    if (stay.length) await db.tx.bulkPut(stay.map(t => ({ ...t, imports: t.imports!.filter(x => x !== id) })))
    for (const c of p.revert) {
      const t = table(c.table)
      if (c.table === 'meta') { if (c.before === null) await t.delete(c.key as string); else await setMeta(c.key as string, c.before); continue }
      if (c.before === null) { await t.delete(c.key as any); continue }
      // przywrócona operacja zachowuje pochodzenie nadane przez inne importy
      if (c.table === 'tx') { const cur = await db.tx.get(c.key as number); await db.tx.put({ ...(c.before as Tx), ...(cur?.imports ? { imports: cur.imports } : {}) }); continue }
      await t.put(c.before)
    }
    for (const b of p.balances) {
      const owner = b.imports.length ? { imports: b.imports } : {}
      await db.tx.bulkPut(b.kept.map(({ imports: _i, ...t }) => ({ ...t, ...owner } as Tx)))
      for (const u of b.changes.update) await db.tx.update(u.id, u.changes)
      if (b.changes.remove.length) await db.tx.bulkDelete(b.changes.remove)
      for (const t of b.changes.add) await db.tx.add({ ...t, ...owner } as Tx)
    }
    // #71: operacja dopisana z innego rachunku z pliku została – kolejny import tego pliku zapyta o nią, zanim zapisze ją gdzie indziej
    const left = stay.filter(t => t.origin && t.origin !== t.account)
    if (left.length) {
      let undone = await getMeta<UndoneMap>(UNDONE_KEY, {})
      for (const t of left) undone = { ...undone, [t.origin!]: undoneAfter(undone[t.origin!], t.account) }
      await setMeta(UNDONE_KEY, undone)
    }
    // wiersze poprawione przez cofnięcie: późniejsze importy, które je zapisały, mają je nadal uznawać za swoje
    const rewritten: { table: JournalTable; key: unknown; was: string; now: string }[] = []
    for (const s of p.costs) { const cur = await db.snapshots.get(s.account); if (!cur) continue
      await db.snapshots.put(s); rewritten.push({ table: 'snapshots', key: s.account, was: rowHash('snapshots', cur), now: rowHash('snapshots', s) }) }
    const at = new Date().toISOString()
    for (const i of p.stale) { const cur = await db.issues.get(i.id!); if (!cur || cur.status !== 'open') continue
      const next: ImportIssue = { ...cur, status: 'fixed', history: [...(cur.history ?? []), { at, status: 'fixed', why: `${UNDONE_FIXED} import ${e.file} cofnięto` }] }
      await db.issues.put(next); rewritten.push({ table: 'issues', key: i.id, was: rowHash('issues', cur), now: rowHash('issues', next) }) }
    await writeRegistry(keepImports(await readRegistry(), x => x !== id))
    const entries = j.entries.map(x => {
      if (x.id === id) { const { changes: _c, echo: _e, shadow: _s, ...rest } = x; return { ...rest, undone: new Date().toISOString() } }
      const got = p.pass.filter(h => h.to === x.id)
      const taken = p.take.filter(h => h.from === x.id)
      // bilans należy teraz do tego importu: zapisany wcześniej „stan sprzed” wpisu bilansu przestaje obowiązywać
      const own = new Set(p.balances.filter(b => b.imports.includes(x.id)).flatMap(b => [...b.kept.map(t => t.id!), ...b.changes.remove]))
      if (!x.changes) return taken.length ? { ...x, shadow: x.shadow?.filter(s => !taken.some(h => h.change.table === s.table && h.change.key === s.key)) } : x
      if (!got.length && !own.size && !taken.length) return x
      let changes = [...x.changes.filter(c => !(c.table === 'tx' && own.has(c.key as number)) && !taken.some(h => h.change.table === c.table && stable(h.change.key) === stable(c.key))), ...taken.map(h => h.change)]
      for (const { change: c } of got) {
        const at = changes.findIndex(y => y.table === c.table && stable(y.key) === stable(c.key))
        changes = at >= 0 ? changes.map((y, i) => (i === at ? { ...y, before: c.before } : y)) : [...changes, c]
      }
      const moved = (t: JournalTable, k: unknown, list: { change: JournalChange }[]) => list.some(h => h.change.table === t && stable(h.change.key) === stable(k))
      return { ...x, changes, ...(x.echo ? { echo: x.echo.filter(([t, k]) => !moved(t, k, got)) } : {}), ...(x.shadow ? { shadow: x.shadow.filter(s => !moved(s.table, s.key, taken)) } : {}) }
    })
    for (const r of rewritten) for (const x of entries as JournalEntry[]) {
      const mine = (t: JournalTable, k: unknown) => t === r.table && stable(k) === stable(r.key)
      if (x.changes) x.changes = x.changes.map(c => (mine(c.table, c.key) && c.after === r.was ? { ...c, after: r.now } : c))
      if (x.echo) x.echo = x.echo.map(c => (mine(c[0], c[1]) && c[2] === r.was ? [c[0], c[1], r.now] : c))
    }
    await setMeta(JOURNAL_KEY, { seq: j.seq, entries })
    out = { removed: p.remove.length, kept: p.unlink.filter(t => t.source !== 'opening').length }
  })
  return out
}
