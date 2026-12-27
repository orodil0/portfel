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
import { needsAutoOpening, type OpeningChanges } from './core/opening'
import { SPLITS_KEY, addedInApp, fileSymbols, entryKey, openingPlan, partId, uncertainEntries, unassigned, validSplits, type SymbolSplit, type SymbolSplits, type Unassigned, type Uncertain } from './core/symbolSplit'
import type { Price, Snapshot, Tx } from './core/types'
import { ACCOUNT_KEYED, SYMBOL_KEYED } from './core/assetId'
import { hash } from './brokers/hash'
import { stable } from './brokers/journal'

export type { SymbolSplit, SymbolSplits }
/** Odpowiedzi o wpisach, o których nie wiadomo, czy należą do cofanego waloru: `part` – należy, `own` – osobny papier. */
export type Choices = Record<string, 'part' | 'own'>

/** Ustawienia z kluczem „symbol”, których wydzielony walor nie dziedziczy po symbolu z pliku (ma własne, pod swoim identyfikatorem). */
const PAPER_SETTINGS = [...SYMBOL_KEYED, 'dividendSource'] as const
const SETTING_LABEL: Record<(typeof PAPER_SETTINGS)[number], string> = { classOverrides: 'klasyfikacja', okiOverrides: 'kwalifikacja do OKI', dividendSource: 'źródło dywidendy' }
const CLEANED = [...PAPER_SETTINGS, ...ACCOUNT_KEYED] as const
const CLEANED_LABEL: Record<(typeof CLEANED)[number], string> = { ...SETTING_LABEL, reportCosts: 'ręczny koszt', reportDates: 'data zakupu', accountPrices: 'cena dla rachunku' }

/** Ustawienie znikającego waloru: `to` – klucz, pod który wraca (null = jest usuwane); `kept` – wartość, która tam już jest i zostaje. */
export interface SettingChange { setting: (typeof CLEANED)[number]; label: string; key: string; value: unknown; to: string | null; kept?: unknown }
/** Wszystko, co cofnięcie usuwa albo przenosi poza operacjami: liczone tak samo dla podglądu i w transakcji zapisu. */
interface Cleanup { prices: Price[]; settings: SettingChange[] }
async function cleanupPlan(drop: string[], symbol: string): Promise<Cleanup> {
  if (!drop.length) return { prices: [], settings: [] }
  const prices = (await db.prices.bulkGet(drop)).filter((p): p is Price => !!p)
  const settings: SettingChange[] = []
  for (const k of CLEANED) {
    const v = (await db.meta.get(k))?.value as Record<string, unknown> | undefined
    if (!v || typeof v !== 'object') continue
    const taken = new Set(Object.keys(v))
    for (const [key, value] of Object.entries(v)) {
      const id = drop.find(g => key === g || key.endsWith(`§${g}`))
      if (!id) continue
      // ustawienie rachunku (koszt, data, cena) wraca pod symbol z pliku, jeśli ten nie ma własnego
      const back = key === id ? null : `${key.slice(0, -id.length)}${symbol}`
      const to = back && !taken.has(back) ? back : null
      if (to) taken.add(to)
      settings.push({ setting: k, label: CLEANED_LABEL[k], key, value, to, ...(back && !to ? { kept: v[back] ?? null } : {}) })
    }
  }
  return { prices, settings }
}
/** Znacznik `free` nadaje tylko zapis nowego waloru; przy poprawce decyzji zostaje taki, jaki był. */
function marked(before: SymbolSplits, next: SymbolSplit | null): SymbolSplit | null {
  if (!next) return null
  const old = before[next.symbol]?.parts ?? []
  return { ...next, parts: next.parts.map(p => { const { free: _free, ...rest } = p, was = old.find(x => x.id === p.id); return !was || was.free ? { ...rest, free: true } : rest }) }
}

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

/** Wszystkie symbole i klucze, które są już zajęte: operacje, raporty (także poprzednie), ceny i ustawienia. */
async function usedIds(tx: Tx[], snapshots: Snapshot[]): Promise<(id: string) => boolean> {
  const taken = new Set<string>()
  for (const t of tx) if (t.symbol) taken.add(t.symbol)
  for (const top of snapshots) for (let s: Snapshot | undefined = top; s; s = s.previous) for (const p of s.positions) taken.add(p.symbol)
  for (const k of await db.prices.toCollection().primaryKeys()) taken.add(String(k))
  for (const k of [...PAPER_SETTINGS, ...ACCOUNT_KEYED]) for (const key of Object.keys(((await db.meta.get(k))?.value ?? {}) as object)) taken.add(key.slice(key.lastIndexOf('§') + 1))
  return id => taken.has(id)
}
/** Wolny identyfikator dla nowego waloru: `symbol~wyróżnik`, a gdy zajęty – z kolejnym numerem. */
export async function freePartId(symbol: string, mark: string): Promise<string> {
  const used = await usedIds(await db.tx.toArray(), await db.snapshots.toArray())
  let id = partId(symbol, mark)
  for (let n = 2; used(id); n++) id = partId(symbol, `${mark}-${n}`)
  return id
}
const TAKEN = (id: string) => new Error(`Oznaczenie ${id} jest już zajęte przez inne dane. Nic nie zapisano – otwórz rozdział jeszcze raz.`)
const manualKeys = (accounts: { key: string; manual?: boolean }[]) => new Set(accounts.filter(a => a.manual).map(a => a.key))

interface Change { tx: Tx[]; update: { id: number; changes: Partial<Tx> }[]; add: Tx[]; remove: number[]
  /** Raporty po zmianie (wszystkie) i te z nich, które trzeba zapisać. */ snapshots: Snapshot[]; put: Snapshot[]
  /** Identyfikatory walorów, które przestają istnieć. */ gone: string[]
  /** Te z nich, których nie używa niezależny papier z plików – ich ceny i ustawienia są usuwane. */ drop: string[]
  /** Decyzje do zapisania – z zapamiętanymi cenami wspólnych wpisów bilansu. */ after: SymbolSplits
  /** Wspólne wpisy bilansu, których kosztu nie dało się rozdzielić. */ kept: number
  /** Wpisy, o które trzeba zapytać przed cofnięciem. */ uncertain: Uncertain[] }
/**
 * Zmiany w zapisanych wpisach BILANSU OTWARCIA, które wynikają ze zmiany decyzji: koszt wpisu z raportu (średnia obu walorów albo
 * koszt jednego) i uzgodnienie ilości z raportem osobno dla każdego waloru. `tx` w wyniku – operacje z bazy po tych zmianach.
 */
function openingChange(raw: Tx[], snapshots: Snapshot[], txEdits: unknown, before: SymbolSplits, after: SymbolSplits, symbol: string, manual: Set<string>, choices: Choices): Change {
  const edits = (txEdits ?? {}) as Record<string, unknown>
  // Walor, który przestaje istnieć (cofnięcie rozdziału): wpisy i pozycje zapisane wprost pod jego identyfikatorem (dodane
  // w aplikacji po rozdziale) wracają pod symbol z pliku – w bazie nie zostaje identyfikator, którego nic już nie objaśnia.
  const gone = (before[symbol]?.parts ?? []).map(p => p.id).filter(id => !(after[symbol]?.parts ?? []).some(p => p.id === id))
  const back = <T extends { symbol?: string }>(x: T): T => (x.symbol && gone.includes(x.symbol) ? { ...x, symbol } : x)
  // wiersze z plików zachowują swój symbol, nawet gdy wygląda jak identyfikator waloru
  // wpisy uznane (albo jeszcze nieuznane) za osobny papier też zachowują symbol
  const uncertain = uncertainEntries(raw, snapshots, manual, before).filter(u => gone.includes(u.id))
  const own = new Set(uncertain.filter(u => choices[u.key] !== 'part').map(u => u.key))
  const moves = (t: Tx) => addedInApp(t) && !entryKey(t, own)
  const backTx = (t: Tx): Tx => (moves(t) ? back(t) : t)
  const independent = fileSymbols(raw, snapshots, manual)
  for (const u of uncertain) if (own.has(u.key)) independent.add(u.id)
  const drop = gone.filter(id => !independent.has(id))
  const put: Snapshot[] = []
  snapshots = snapshots.map(s => {
    const fix = (x: Snapshot): Snapshot => { const positions = x.positions.map(p => (own.has(`stan:${s.account}§${p.symbol}`) ? p : back(p))); return positions.some((p, i) => p !== x.positions[i]) ? { ...x, positions } : x }
    if (!manual.has(s.account)) return s
    const top = fix(s), previous = s.previous ? fix(s.previous) : undefined
    if (top === s && previous === s.previous) return s
    const next = { ...top, ...(previous ? { previous } : {}) }
    put.push(next)
    return next
  })
  const renamed = raw.filter(t => t.id !== undefined && t.symbol && gone.includes(t.symbol) && moves(t)).map(t => ({ id: t.id!, changes: { symbol } as Partial<Tx> }))
  raw = raw.map(backTx)
  const priced = openingPlan(raw, snapshots, before, after, symbol, t => !!t.handEdited || (!!t.extId && edits[t.extId] != null))
  // treść wspólnych wpisów sprzed rozdziału zostaje w decyzji – także przy jej późniejszej poprawie
  if (after[symbol]) { const { openings: _old, ...rest } = after[symbol]!; after = { ...after, [symbol]: { ...rest, ...(Object.keys(priced.openings).length ? { openings: priced.openings } : {}) } } }
  const update = [...renamed, ...priced.update], remove: number[] = [...priced.remove]
  const patch = new Map(update.map(u => [u.id, u.changes]))
  // nowe wpisy bilansu z planu dostają na czas uzgadniania tymczasowy numer (ujemny), żeby uzgodnienie z raportem mogło je poprawić albo usunąć
  const fresh = priced.add.map((t, i) => ({ ...t, id: -1 - i }))
  let tx = [...raw.filter(t => !remove.includes(t.id!)).map(t => (t.id !== undefined && patch.has(t.id) ? { ...t, ...patch.get(t.id)! } : t)), ...fresh]
  const add: Tx[] = []
  const reading: Reading = { txEdits, symbolSplits: after }
  // tylko rachunki, na których raport albo operacje znają ten symbol
  const family = new Set([symbol, ...(before[symbol]?.parts ?? []).map(p => p.id), ...(after[symbol]?.parts ?? []).map(p => p.id)])
  for (const snap of snapshots) {
    if (!snap.positions.some(p => family.has(p.symbol)) && !tx.some(t => t.account === snap.account && t.symbol && family.has(t.symbol))) continue
    const booked = ledger(tx, reading)
    const c: OpeningChanges = openingFor(snap, booked, needsAutoOpening(snap, booked), reading)
    if (!c.add.length && !c.update.length && !c.remove.length) continue
    const gone = new Set(c.remove), ch = new Map(c.update.map(u => [u.id, u.changes]))
    tx = [...tx.filter(t => !gone.has(t.id!)).map(t => (ch.has(t.id!) ? { ...t, ...ch.get(t.id!)! } : t)), ...c.add]
    remove.push(...c.remove); add.push(...c.add)
    for (const u of c.update) { const prev = update.find(x => x.id === u.id); if (prev) prev.changes = { ...prev.changes, ...u.changes }; else update.push(u) }
  }
  const kept = fresh.filter(t => !remove.includes(t.id)).map(t => { const { id, ...row } = { ...t, ...update.find(u => u.id === t.id)?.changes }; return row as Tx })
  return { tx: tx.map(t => (t.id !== undefined && t.id < 0 ? (({ id: _id, ...row }) => row as Tx)(t) : t)), update: update.filter(u => u.id > 0 && !remove.includes(u.id)), add: [...kept, ...add],
    remove: [...new Set(remove)].filter(id => id > 0), after, kept: priced.kept, snapshots, put, gone, drop, uncertain }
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
  /** Cofnięcie rozdziału usuwa to, co należało tylko do znikającego waloru: liczba jego zapisanych cen. */
  droppedPrices: number
  /** Ustawienia znikającego waloru: usuwane (`to` = null) albo przenoszone pod symbol z pliku. */
  settings: SettingChange[]
  /** Wpisy dodane w aplikacji, o których nie wiadomo, czy należą do cofanego waloru; bez `choice` nie można zapisać. */
  uncertain: (Uncertain & { choice?: 'part' | 'own' })[]
  /** Ustawienia symbolu z pliku, których nowo wydzielony walor nie przejmuje – trzeba je dla niego ustawić osobno. */
  notInherited: string[]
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
function inputsOf(tx: Tx[], snapshots: Snapshot[], txEdits: unknown, before: SymbolSplits, next: SymbolSplit | null, symbol: string, change: Change, cleanup: Cleanup): string {
  const edits = (txEdits ?? {}) as Record<string, unknown>
  const family = new Set([symbol, ...(before[symbol]?.parts ?? []).map(p => p.id), ...(next?.parts ?? []).map(p => p.id)])
  const mine = tx.filter(t => t.symbol && family.has(t.symbol)).map(t => [t, t.extId ? edits[t.extId] ?? null : null])
  const reported = snapshots.flatMap(s => s.positions.filter(p => family.has(p.symbol)).map(p => [s.account, s.asOf, p]))
  return stable({ before: before[symbol] ?? null, next, mine, reported, change: [change.update, change.add, change.remove, change.put, change.gone, change.drop], cleanup, uncertain: change.uncertain })
}

async function effectOf(data: ModelData, symbol: string, wanted: SymbolSplit | null, choices: Choices): Promise<{ effect: SplitEffect; inputs: string }> {
  const before = (data.settings.symbolSplits as SymbolSplits) ?? {}
  const next = marked(before, wanted)
  const fresh = (next?.parts ?? []).filter(p => !(before[symbol]?.parts ?? []).some(x => x.id === p.id))
  if (fresh.length) { const used = await usedIds(data.tx, data.snapshots); for (const p of fresh) if (used(p.id)) throw TAKEN(p.id) }
  const change = openingChange(data.tx, data.snapshots, data.settings.txEdits, before, withSplit(before, symbol, next), symbol, manualKeys(data.accounts), choices), after = change.after
  const cleanup = await cleanupPlan(change.drop, symbol)
  // najpierw stan po zmianie, na końcu obecny: budowa modelu ustawia nazwy i symbole notowań walorów, a podgląd nie może ich zmienić
  // (dlatego wszystko, co liczy się ze stanu po zmianie, powstaje przed budową obecnego)
  const ids = new Set([symbol, ...(before[symbol]?.parts ?? []).map(p => p.id), ...(next?.parts ?? []).map(p => p.id)])
  const now = new Date().getFullYear()
  const ma = await buildModel(db, { ...data, tx: change.tx, snapshots: change.snapshots, settings: { ...data.settings, symbolSplits: after } })
  const ya = yearsOf(ma, now), ra = rowsOf(ma, ids)
  const mb = await buildModel(db, data), yb = yearsOf(mb, now)
  const years = [...new Set([...yb.keys(), ...ya.keys()])].sort().map(year => ({ year, before: yb.get(year) ?? { year, income: 0, tax: 0 }, after: ya.get(year) ?? { year, income: 0, tax: 0 } }))
    .filter(y => cents(y.before.income) !== cents(y.after.income) || cents(y.before.tax) !== cents(y.after.tax))
  const notInherited: string[] = []
  if (fresh.length) for (const k of PAPER_SETTINGS) { const v = (await db.meta.get(k))?.value as Record<string, unknown> | undefined; if (v && Object.prototype.hasOwnProperty.call(v, symbol)) notInherited.push(SETTING_LABEL[k]) }
  const effect: Omit<SplitEffect, 'print'> = { symbol, holdings: { before: rowsOf(mb, ids), after: ra }, years, unassigned: unassigned(change.tx, change.snapshots, after).filter(u => u.symbol === symbol),
    openings: change.update.length + change.add.length + change.remove.length, openingsToCheck: change.kept, droppedPrices: cleanup.prices.length, settings: cleanup.settings,
    uncertain: change.uncertain.map(u => ({ ...u, ...(choices[u.key] ? { choice: choices[u.key]! } : {}) })), notInherited }
  const inputs = inputsOf(data.tx, data.snapshots, data.settings.txEdits, before, next, symbol, change, cleanup)
  // odcisk: dane wejściowe i wszystko, co podgląd pokazuje – zmiana któregokolwiek unieważnia zgodę
  return { effect: { ...effect, print: hash(stable([inputs, effect])) }, inputs }
}

/** Podgląd skutku: `next` = decyzja do zapisania, null = cofnięcie rozdziału symbolu. Niczego nie zapisuje (poza pamięcią kursów). */
export async function previewSymbolSplit(symbol: string, next: SymbolSplit | null, choices: Choices = {}): Promise<SplitEffect> {
  return (await effectOf(await readModelData(), symbol, next, choices)).effect
}

/**
 * Zapisuje decyzję (albo ją usuwa, gdy `next` = null) według zatwierdzonego podglądu. Skutek jest liczony od nowa i porównywany
 * z odciskiem, a w transakcji zapisu dane wejściowe czytane jeszcze raz; przy różnicy nic nie jest zapisywane – SplitChanged.
 */
export async function saveSymbolSplit(symbol: string, wanted: SymbolSplit | null, print: string, choices: Choices = {}): Promise<SplitEffect> {
  // przeliczenie modelu (kursy walut) poza transakcją
  const first = await effectOf(await readModelData(), symbol, wanted, choices)
  if (first.effect.print !== print) throw new SplitChanged()
  if (first.effect.uncertain.some(u => !u.choice)) throw new Error('Najpierw wskaż przy każdym wpisie, czy należy do wydzielonego waloru, czy to osobny papier. Nic nie zmieniono.')
  await db.transaction('rw', db.tx, db.meta, db.snapshots, db.prices, db.accounts, async () => {
    const [tx, snapshots, txEdits, splits] = await Promise.all([db.tx.toArray(), db.snapshots.toArray(), db.meta.get('txEdits'), db.meta.get(SPLITS_KEY)])
    const before = (splits?.value ?? {}) as SymbolSplits
    const next = marked(before, wanted)
    const change = openingChange(tx, snapshots, txEdits?.value, before, withSplit(before, symbol, next), symbol, manualKeys(await db.accounts.toArray()), choices), after = change.after
    for (const p of next?.parts ?? []) if (!(before[symbol]?.parts ?? []).some(x => x.id === p.id) && (await usedIds(tx, snapshots))(p.id)) throw TAKEN(p.id)
    const cleanup = await cleanupPlan(change.drop, symbol)
    if (inputsOf(tx, snapshots, txEdits?.value, before, next, symbol, change, cleanup) !== first.inputs) throw new SplitChanged()
    if (change.remove.length) await db.tx.bulkDelete(change.remove)
    for (const u of change.update) await db.tx.update(u.id, u.changes)
    if (change.add.length) await db.tx.bulkAdd(change.add)
    if (change.put.length) await db.snapshots.bulkPut(change.put)
    // cena i ustawienia znikającego waloru: bez decyzji nic ich nie używa, a zostałyby w kopii zapasowej
    if (cleanup.prices.length) await db.prices.bulkDelete(cleanup.prices.map(p => p.symbol))
    for (const k of CLEANED) {
      const mine = cleanup.settings.filter(c => c.setting === k)
      if (!mine.length) continue
      const value = { ...((await db.meta.get(k))!.value as Record<string, unknown>) }
      for (const c of mine) { delete value[c.key]; if (c.to) value[c.to] = c.value }
      await db.meta.put({ key: k, value })
    }
    if (Object.keys(after).length) await db.meta.put({ key: SPLITS_KEY, value: after }); else await db.meta.delete(SPLITS_KEY)
  })
  return first.effect
}

/** „Cofnij rozdział”: usuwa decyzję dla symbolu według zatwierdzonego podglądu (`previewSymbolSplit(symbol, null)`). */
export const undoSymbolSplit = (symbol: string, print: string, choices?: Choices) => saveSymbolSplit(symbol, null, print, choices)
