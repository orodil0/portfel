/**
 * #68 wariant B: zapis i cofnięcie decyzji o rozdziale walorów spod jednego symbolu, z podglądem skutku.
 *
 * Decyzja leży w ustawieniu `symbolSplits` i jest nakładana przy odczycie (src/core/ledger.ts). Operacje i raporty z plików się
 * nie zmieniają. Jedyny zapis poza decyzją to bilans otwarcia – wpisy wyliczane przez aplikację z raportu: w tej samej transakcji
 * są uzgadniane z raportem osobno dla każdego waloru (jak po każdej zmianie danych robi to `syncOpenings`).
 *
 * Zatwierdzany jest konkretny skutek: podgląd zwraca odcisk, a zapis liczy wszystko od nowa w transakcji i przy różnicy
 * (inna karta zmieniła dane) niczego nie zapisuje.
 */
import { db, getMeta } from './db'
import { buildModel, readModelData, type Model, type ModelData } from './model'
import { ledger, openingFor, type Reading } from './core/ledger'
import { needsAutoOpening, openingId, type OpeningChanges } from './core/opening'
import { SPLITS_KEY, repriceOpenings, unassigned, validSplits, type SymbolSplit, type SymbolSplits, type Unassigned } from './core/symbolSplit'
import type { Snapshot, Tx } from './core/types'
import { hash } from './brokers/hash'
import { stable } from './brokers/journal'

export type { SymbolSplit, SymbolSplits }

/** Dane zmieniły się od wyświetlenia podglądu: nic nie zapisano. */
export class SplitChanged extends Error {
  constructor() { super('Dane zmieniły się od wyświetlenia podglądu. Nic nie zmieniono – sprawdź nowy podgląd i zdecyduj jeszcze raz.'); this.name = 'SplitChanged' }
}

export const readSplits = () => getMeta<SymbolSplits>(SPLITS_KEY, {})

/** Decyzje po zmianie dla jednego symbolu: `next` = nowa albo poprawiona decyzja, null = cofnięcie rozdziału. */
function withSplit(all: SymbolSplits, symbol: string, next: SymbolSplit | null): SymbolSplits {
  const { [symbol]: _old, ...rest } = all
  const out = next ? { ...rest, [symbol]: next } : rest
  if (next && next.symbol !== symbol) throw new Error('Decyzja dotyczy innego symbolu.')
  if (!validSplits(out)) throw new Error('Rozdział ma zły format: sprawdź identyfikatory walorów, numery ISIN i przypisania.')
  return out
}

interface Change { tx: Tx[]; update: { id: number; changes: Partial<Tx> }[]; add: Tx[]; remove: number[]
  /** Decyzje do zapisania – z zapamiętanymi cenami wspólnych wpisów bilansu. */ after: SymbolSplits
  /** Wspólne wpisy bilansu, których kosztu nie dało się rozdzielić. */ kept: number }
/**
 * Zmiany w zapisanych wpisach BILANSU OTWARCIA, które wynikają ze zmiany decyzji: koszt wpisu z raportu (średnia obu walorów albo
 * koszt jednego) i uzgodnienie ilości z raportem osobno dla każdego waloru. `tx` w wyniku – operacje z bazy po tych zmianach.
 */
function openingChange(raw: Tx[], snapshots: Snapshot[], txEdits: unknown, before: SymbolSplits, after: SymbolSplits, symbol: string): Change {
  const edits = (txEdits ?? {}) as Record<string, unknown>
  const priced = repriceOpenings(raw, snapshots, before, after, symbol, t => !!t.handEdited || (!!t.extId && edits[t.extId] != null))
  // cena wspólnego wpisu sprzed rozdziału zostaje w decyzji – także przy jej późniejszej poprawie
  if (after[symbol]) after = { ...after, [symbol]: { ...after[symbol]!, ...(Object.keys(priced.stash).length ? { openings: priced.stash } : {}) } }
  const update = priced.update, remove: number[] = []
  // Walor, który przestaje istnieć: jego wpis bilansu wraca do wspólnego wpisu symbolu – od razu, bez czekania na raport
  // (raportu może już nie być, a dwa wpisy bilansu pod jednym symbolem dałyby inny koszt niż przed rozdziałem).
  const goneParts = (before[symbol]?.parts ?? []).map(p => p.id).filter(id => !(after[symbol]?.parts ?? []).some(p => p.id === id))
  for (const t of raw) {
    const id = t.source === 'opening' && t.type === 'BUY' && t.symbol === symbol && t.id !== undefined ? goneParts.find(g => t.extId === openingId(t.account, g)) : undefined
    if (!id) continue
    const main = raw.find(x => x.source === 'opening' && x.type === 'BUY' && x.id !== undefined && x.extId === openingId(t.account, symbol))
    if (!main) { update.push({ id: t.id!, changes: { extId: openingId(t.account, symbol) } }); continue }
    const prev = update.find(u => u.id === main.id), q = ((prev?.changes.quantity as number | undefined) ?? main.quantity) + t.quantity
    if (prev) prev.changes = { ...prev.changes, quantity: q }; else update.push({ id: main.id!, changes: { quantity: q } })
    remove.push(t.id!)
  }
  const patch = new Map(update.map(u => [u.id, u.changes]))
  let tx = raw.filter(t => !remove.includes(t.id!)).map(t => (t.id !== undefined && patch.has(t.id) ? { ...t, ...patch.get(t.id)! } : t))
  const add: Tx[] = []
  const reading: Reading = { txEdits, symbolSplits: after }
  // tylko rachunki, na których raport albo operacje znają ten symbol
  for (const snap of snapshots) {
    if (!snap.positions.some(p => p.symbol === symbol) && !tx.some(t => t.account === snap.account && t.symbol === symbol)) continue
    const booked = ledger(tx, reading)
    const c: OpeningChanges = openingFor(snap, booked, needsAutoOpening(snap, booked), reading)
    if (!c.add.length && !c.update.length && !c.remove.length) continue
    const gone = new Set(c.remove), ch = new Map(c.update.map(u => [u.id, u.changes]))
    tx = [...tx.filter(t => !gone.has(t.id!)).map(t => (ch.has(t.id!) ? { ...t, ...ch.get(t.id!)! } : t)), ...c.add]
    remove.push(...c.remove); add.push(...c.add)
    for (const u of c.update) { const prev = update.find(x => x.id === u.id); if (prev) prev.changes = { ...prev.changes, ...u.changes }; else update.push(u) }
  }
  return { tx, update: update.filter(u => !remove.includes(u.id)), add, remove: [...new Set(remove)], after, kept: priced.kept }
}

export interface PaperRow { account: string; symbol: string; name?: string; quantity: number; /** Koszt nabycia w zł. */ cost: number }
export interface YearRow { year: number; income: number; tax: number }
export interface SplitEffect {
  symbol: string
  /** Pozycje symbolu i wydzielonych walorów: dziś i po zmianie. */
  holdings: { before: PaperRow[]; after: PaperRow[] }
  /** Dochód ze sprzedaży i podatek w latach, w których zmiana cokolwiek rusza. */
  years: { year: number; before: YearRow; after: YearRow }[]
  /** Dane, które po zmianie nadal czekają na przypisanie (bez ISIN i bez reguły). */
  unassigned: Unassigned[]
  /** Wpisy bilansu otwarcia, które zostaną uzgodnione z raportem (zmienione, dodane, usunięte). */
  openings: number
  /**
   * Wspólne wpisy bilansu otwarcia, których kosztu nie da się rozdzielić między walory (cena zmieniona ręcznie albo brak raportu
   * rachunku): koszt waloru przy symbolu zostaje jak dotąd i wymaga sprawdzenia przez użytkownika.
   */
  openingsToCheck: number
  print: string
}

const rowsOf = (m: Model, ids: Set<string>): PaperRow[] => m.holdings.filter(h => ids.has(h.symbol)).map(h => ({ account: h.account, symbol: h.symbol, ...(h.name ? { name: h.name } : {}), quantity: h.quantity, cost: h.cost }))
  .sort((a, b) => a.account.localeCompare(b.account) || a.symbol.localeCompare(b.symbol))
const yearsOf = (m: Model, now: number) => new Map(m.engine.taxYears(now).map(y => { const p = m.engine.pit38(y); return [y, { year: y, income: p.income, tax: p.taxTotal }] as const }))
const cents = (v: number) => Math.round(v * 100) / 100

/** Wszystko, od czego zależy zapis: obie decyzje, operacje i pozycje raportów symbolu z korektami oraz zmiany bilansu otwarcia. */
function inputsOf(tx: Tx[], snapshots: Snapshot[], txEdits: unknown, before: SymbolSplits, next: SymbolSplit | null, symbol: string, change: Change): string {
  const edits = (txEdits ?? {}) as Record<string, unknown>
  const mine = tx.filter(t => t.symbol === symbol).map(t => [t, t.extId ? edits[t.extId] ?? null : null])
  const reported = snapshots.flatMap(s => s.positions.filter(p => p.symbol === symbol).map(p => [s.account, s.asOf, p]))
  return stable({ before: before[symbol] ?? null, next, mine, reported, change: [change.update, change.add, change.remove] })
}

async function effectOf(data: ModelData, symbol: string, next: SymbolSplit | null): Promise<{ effect: SplitEffect; inputs: string }> {
  const before = (data.settings.symbolSplits as SymbolSplits) ?? {}
  const change = openingChange(data.tx, data.snapshots, data.settings.txEdits, before, withSplit(before, symbol, next), symbol), after = change.after
  const mb = await buildModel(db, data), ma = await buildModel(db, { ...data, tx: change.tx, settings: { ...data.settings, symbolSplits: after } })
  const ids = new Set([symbol, ...(before[symbol]?.parts ?? []).map(p => p.id), ...(next?.parts ?? []).map(p => p.id)])
  const now = new Date().getFullYear(), yb = yearsOf(mb, now), ya = yearsOf(ma, now)
  const years = [...new Set([...yb.keys(), ...ya.keys()])].sort().map(year => ({ year, before: yb.get(year) ?? { year, income: 0, tax: 0 }, after: ya.get(year) ?? { year, income: 0, tax: 0 } }))
    .filter(y => cents(y.before.income) !== cents(y.after.income) || cents(y.before.tax) !== cents(y.after.tax))
  const effect: Omit<SplitEffect, 'print'> = { symbol, holdings: { before: rowsOf(mb, ids), after: rowsOf(ma, ids) }, years, unassigned: unassigned(change.tx, data.snapshots, after).filter(u => u.symbol === symbol),
    openings: change.update.length + change.add.length + change.remove.length, openingsToCheck: change.kept }
  const inputs = inputsOf(data.tx, data.snapshots, data.settings.txEdits, before, next, symbol, change)
  // odcisk: dane wejściowe i pokazany wynik – zmiana któregokolwiek unieważnia zgodę
  return { effect: { ...effect, print: hash(stable([inputs, effect.holdings, years])) }, inputs }
}

/** Podgląd skutku: `next` = decyzja do zapisania, null = cofnięcie rozdziału symbolu. Niczego nie zapisuje (poza pamięcią kursów). */
export async function previewSymbolSplit(symbol: string, next: SymbolSplit | null): Promise<SplitEffect> {
  return (await effectOf(await readModelData(), symbol, next)).effect
}

/**
 * Zapisuje decyzję (albo ją usuwa, gdy `next` = null) według zatwierdzonego podglądu. Skutek jest liczony od nowa i porównywany
 * z odciskiem, a w transakcji zapisu dane wejściowe czytane jeszcze raz; przy różnicy nic nie jest zapisywane – SplitChanged.
 */
export async function saveSymbolSplit(symbol: string, next: SymbolSplit | null, print: string): Promise<SplitEffect> {
  // przeliczenie modelu (kursy walut) poza transakcją
  const first = await effectOf(await readModelData(), symbol, next)
  if (first.effect.print !== print) throw new SplitChanged()
  await db.transaction('rw', db.tx, db.meta, db.snapshots, async () => {
    const [tx, snapshots, txEdits, splits] = await Promise.all([db.tx.toArray(), db.snapshots.toArray(), db.meta.get('txEdits'), db.meta.get(SPLITS_KEY)])
    const before = (splits?.value ?? {}) as SymbolSplits
    const change = openingChange(tx, snapshots, txEdits?.value, before, withSplit(before, symbol, next), symbol), after = change.after
    if (inputsOf(tx, snapshots, txEdits?.value, before, next, symbol, change) !== first.inputs) throw new SplitChanged()
    if (change.remove.length) await db.tx.bulkDelete(change.remove)
    for (const u of change.update) await db.tx.update(u.id, u.changes)
    if (change.add.length) await db.tx.bulkAdd(change.add)
    if (Object.keys(after).length) await db.meta.put({ key: SPLITS_KEY, value: after }); else await db.meta.delete(SPLITS_KEY)
  })
  return first.effect
}

/** „Cofnij rozdział”: usuwa decyzję dla symbolu według zatwierdzonego podglądu (`previewSymbolSplit(symbol, null)`). */
export const undoSymbolSplit = (symbol: string, print: string) => saveSymbolSplit(symbol, null, print)
