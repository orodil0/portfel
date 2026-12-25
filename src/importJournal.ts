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
import { buildModel, editTx, readModelData, type ModelData } from './model'
import { qtyAfter, txOrder } from './core/lots'
import { performance } from './core/performance'
import { accountState } from './core/accountState'
import { TX_PL, type Account, type Price, type Snapshot, type Tx } from './core/types'
import { hash } from './brokers/hash'
import { confirmedBy, keepImports } from './core/instruments'
import { readRegistry, writeRegistry } from './brokers/instruments'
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

interface Plan {
  /** Operacje usuwane: dodane przez ten import i niepotwierdzone przez żaden inny. */
  remove: Tx[]
  /** Operacje, które zostają, bo jest także w innym imporcie – tracą tylko znacznik tego importu. */
  unlink: Tx[]
  /** #267: zmienione ręcznie – zostają. */
  edited: Tx[]
  /** Rachunki, których dotyczy plan: z chwili importu i te, na których operacje są dziś. */
  accounts: string[]
  /** Wiersze przywracane do stanu sprzed importu. */
  revert: JournalChange[]
  /** Zmiany, których nie da się cofnąć teraz, bo wiersz zmienił potem inny import: przechodzą na niego – cofnięcie tamtego importu przywróci stan sprzed obu. */
  pass: { to: string; change: JournalChange }[]
  restore: string[]
  stays: string[]
  /** Papiery, których ilość po cofnięciu byłaby ujemna (liczone z operacji po korektach, z podziałami i scaleniami). */
  negative: { key: string; symbol: string; quantity: number }[]
  print: string
}

/** Pozostałe importy, które nadal da się cofnąć (zmianę przejmuje ten, który zapisał wiersz po cofanym imporcie). */
const laterOf = (j: { entries: JournalEntry[] }, e: JournalEntry) => j.entries.filter(l => l !== e && l.changes && !l.undone)

/** Plan cofnięcia na bieżącym stanie bazy. */
async function planOf(e: JournalEntry, later: JournalEntry[]): Promise<Plan> {
  const pass: Plan['pass'] = []
  const hashOf = (t: JournalTable, v: unknown) => (v === null || v === undefined ? '' : rowHash(t, v))
  const heir = (c: JournalChange) => later.find(l => l.changes?.some(x => x.table === c.table && stable(x.key) === stable(c.key) && hashOf(c.table, x.before) === c.after))
  const mine = await db.tx.filter(t => !!t.imports?.includes(e.id)).toArray()
  // #267: operacja zmieniona ręcznie zostaje – traci tylko znacznik tego importu
  const only = mine.filter(t => t.imports!.length === 1)
  const remove = only.filter(t => !t.handEdited), edited = only.filter(t => t.handEdited), unlink = mine.filter(t => t.imports!.length > 1)
  const gone = new Set(remove.map(t => t.id!))
  const revert: JournalChange[] = [], created: JournalChange[] = []
  const count: Partial<Record<JournalTable, number>> = {}, kept: Partial<Record<JournalTable, number>> = {}
  const restore: string[] = [], stays: string[] = []
  let broken = 0
  for (const c of e.changes ?? []) {
    // wpis, którego wiersz „sprzed” nie należy do swojego klucza, nie jest wykonywany (zapisałby dane pod innym kluczem)
    if (!beforeFits(c.table, c.key, c.before)) { broken++; continue }
    const cur = await current(c)
    const same = cur === undefined ? c.after === '' : rowHash(c.table, cur) === c.after
    if (!same) { const to = heir(c); if (to) pass.push({ to: to.id, change: c })
      kept[c.table] = (kept[c.table] ?? 0) + 1; if (c.table === 'meta') stays.push(`${META_LABEL[c.key as string] ?? c.key}: zmienione po tym imporcie`); continue }
    // operacja zmieniona przez import (np. uzupełniona nazwa), ale dodana i usuwana przez niego – nie ma czego przywracać
    if (c.table === 'tx' && gone.has(c.key as number)) continue
    if (c.table === 'accounts' && c.before === null) { created.push(c); continue }
    revert.push(c); count[c.table] = (count[c.table] ?? 0) + 1
    if (c.table === 'meta') restore.push(META_LABEL[c.key as string] ?? String(c.key))
    if (c.table === 'snapshots') restore.push(c.before ? `raport rachunku z ${(c.before as Snapshot).asOf.slice(0, 10)} (poprzedni)` : 'raport rachunku wczytany tym importem zostanie usunięty')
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
  if (unlink.length) stays.push(`${plural(unlink.length, 'operacja zostaje', 'operacje zostają', 'operacji zostaje')}, bo jest także w innym imporcie`)
  if (edited.length) {
    const names = new Map((await db.accounts.toArray()).map(a => [a.key, a.label]))
    for (const t of edited) stays.push(`zmieniona ręcznie, zostaje: ${t.date.slice(0, 10)} ${TX_PL[t.type]}${t.symbol ? ` ${t.symbol}` : ''}${t.quantity ? ` ${t.quantity} szt.` : t.amount ? ` ${t.amount} ${t.currency}` : ''} · „${names.get(t.account) ?? t.account}”`)
  }
  // skutek dla ilości: wszystkie papiery, których dotyczy usuwana albo przywracana operacja (także sam podział), liczone na operacjach,
  // które zostaną – po korektach, w kolejności księgowania. Wynik wchodzi do odcisku: operacja dopisana po podglądzie unieważnia zgodę.
  const txBack = new Map(revert.filter(c => c.table === 'tx' && c.before).map(c => [c.key as number, c.before as Tx]))
  const pairs = new Set([...remove, ...txBack.values()].filter(t => t.symbol).map(t => `${t.account}\n${t.symbol}`))
  for (const c of revert) if (c.table === 'tx') { const cur = await db.tx.get(c.key as number); if (cur?.symbol) pairs.add(`${cur.account}\n${cur.symbol}`) }
  const negative: Plan['negative'] = []
  if (pairs.size) {
    const edits = await getMeta<Record<string, unknown>>('txEdits', {})
    const accounts = [...new Set([...pairs].map(k => k.split('\n')[0]!))]
    const left = (await db.tx.where('account').anyOf(accounts).toArray()).filter(t => !gone.has(t.id!)).map(t => txBack.get(t.id!) ?? t)
    const booked = editTx(left, { settings: { txEdits: edits } }).sort(txOrder)
    for (const k of [...pairs].sort()) {
      const [key, symbol] = k.split('\n') as [string, string]
      const q = booked.filter(t => t.account === key && t.symbol === symbol).reduce((s, t) => qtyAfter(s, t), 0)
      if (q < -1e-9) negative.push({ key, symbol, quantity: Math.round(q * 1e8) / 1e8 })
    }
  }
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
    edited: edited.map(t => [t.id, rowHash('tx', t)]), fixes }))
  return { remove, unlink, edited, accounts, revert, pass, restore, stays, negative, print }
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
export async function previewImportUndo(id: string): Promise<UndoPreview | null> {
  const j = await readJournal(), e = j.entries.find(x => x.id === id)
  if (!e || !e.changes || e.undone) return null
  const p = await planOf(e, laterOf(j, e))
  const edits = await getMeta<Record<string, unknown>>('txEdits', {})
  const data = await readModelData(), today = new Date().toISOString()
  const gone = new Set(p.remove.map(t => t.id!))
  const back = (t: JournalTable) => p.revert.filter(c => c.table === t)
  const snaps = new Map(back('snapshots').map(c => [c.key as string, c.before as Snapshot | null]))
  const prices = new Map(back('prices').map(c => [c.key as string, c.before as Price | null]))
  const dropped = new Set(back('accounts').filter(c => c.before === null).map(c => c.key as string))
  const txBack = new Map(back('tx').map(c => [c.key as number, c.before as Tx]))
  const after: ModelData = { ...data,
    tx: data.tx.filter(t => !gone.has(t.id!)).map(t => txBack.get(t.id!) ?? t),
    accounts: data.accounts.filter(a => !dropped.has(a.key)),
    snapshots: [...data.snapshots.filter(s => !snaps.has(s.account)), ...[...snaps.values()].filter((s): s is Snapshot => !!s)],
    prices: [...data.prices.filter(x => !prices.has(x.symbol)), ...[...prices.values()].filter((x): x is Price => !!x)] }
  const mb = await buildModel(db, data), ma = await buildModel(db, after)
  const names = new Map(data.accounts.map(a => [a.key, a.label]))
  const negative: UndoPreview['negative'] = p.negative.map(n => ({ account: names.get(n.key) ?? n.key, symbol: n.symbol, quantity: n.quantity }))
  const row = (await importJournal()).find(x => x.id === id)!
  return { entry: row, remove: p.remove.length, edited: p.remove.filter(t => t.extId && edits[t.extId]).length, kept: p.unlink.length, restore: p.restore, stays: p.stays, negative,
    value: { before: valueOf(mb, today), after: valueOf(ma, today) },
    accounts: p.accounts.map(key => ({ key, label: names.get(key) ?? key, before: stateText(mb, key), after: stateText(ma, key) })), print: p.print }
}

/**
 * Cofa import według ZATWIERDZONEGO planu: w transakcji plan jest liczony od nowa i porównywany z odciskiem z podglądu. Przy różnicy
 * (inna karta zmieniła dane) nic nie jest zapisywane – ImportUndoChanged.
 */
export async function undoImport(id: string, print: string): Promise<{ removed: number; kept: number }> {
  let out = { removed: 0, kept: 0 }
  await db.transaction('rw', [db.tx, db.accounts, db.snapshots, db.prices, db.valuations, db.issues, db.meta], async () => {
    const j = await readJournal(), e = j.entries.find(x => x.id === id)
    if (!e || !e.changes || e.undone) throw new ImportUndoChanged(true)
    const p = await planOf(e, laterOf(j, e))
    if (p.print !== print) throw new ImportUndoChanged()
    await db.tx.bulkDelete(p.remove.map(t => t.id!))
    const stay = [...p.unlink, ...p.edited]
    if (stay.length) await db.tx.bulkPut(stay.map(t => ({ ...t, imports: t.imports!.filter(x => x !== id) })))
    for (const c of p.revert) {
      const t = table(c.table)
      if (c.table === 'meta') { if (c.before === null) await t.delete(c.key as string); else await setMeta(c.key as string, c.before); continue }
      if (c.before === null) { await t.delete(c.key as any); continue }
      // przywrócona operacja zachowuje pochodzenie nadane przez inne importy
      if (c.table === 'tx') { const cur = await db.tx.get(c.key as number); await db.tx.put({ ...(c.before as Tx), ...(cur?.imports ? { imports: cur.imports } : {}) }); continue }
      await t.put(c.before)
    }
    await writeRegistry(keepImports(await readRegistry(), x => x !== id))
    const entries = j.entries.map(x => {
      if (x.id === id) { const { changes: _c, ...rest } = x; return { ...rest, undone: new Date().toISOString() } }
      const got = p.pass.filter(h => h.to === x.id)
      if (!got.length || !x.changes) return x
      let changes = x.changes
      for (const { change: c } of got) {
        const at = changes.findIndex(y => y.table === c.table && stable(y.key) === stable(c.key))
        changes = at >= 0 ? changes.map((y, i) => (i === at ? { ...y, before: c.before } : y)) : [...changes, c]
      }
      return { ...x, changes }
    })
    await setMeta(JOURNAL_KEY, { seq: j.seq, entries })
    out = { removed: p.remove.length, kept: p.unlink.length }
  })
  return out
}
