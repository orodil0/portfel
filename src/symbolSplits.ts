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
import { SPLITS_KEY, addedInApp, fileSymbols, entryKey, openingPlan, partId, positionPapers, uncertainEntries, unassigned, validSplits, type Grouped, type SymbolSplit, type SymbolSplits, type Unassigned, type Uncertain } from './core/symbolSplit'
import type { Price, Snapshot, Tx } from './core/types'
import { ACCOUNT_KEYED, SYMBOL_KEYED } from './core/assetId'
import { BOND_NOMINAL, bondInfo } from './core/bonds'
import { compositionOf, doubtable, sameBasis, type CostBasis } from './core/reports'
import { BASIS_KEY } from './costBasis'
import { PART_MARK } from './core/paperId'
import { hash } from './brokers/hash'
import { stable } from './brokers/journal'

export type { SymbolSplit, SymbolSplits }
/** Odpowiedzi o wpisach, o których nie wiadomo, czy należą do cofanego waloru: `part` – należy, `own` – osobny papier. */
export type Choices = Record<string, 'part' | 'own'>

/** Ustawienia z kluczem „symbol”, których wydzielony walor nie dziedziczy po symbolu z pliku (ma własne, pod swoim identyfikatorem). */
const PAPER_SETTINGS = [...SYMBOL_KEYED, 'dividendSource'] as const
const SETTING_LABEL: Record<(typeof PAPER_SETTINGS)[number], string> = { classOverrides: 'klasyfikacja', okiOverrides: 'kwalifikacja do OKI', dividendSource: 'źródło dywidendy' }
const CLEANED = [...PAPER_SETTINGS, ...ACCOUNT_KEYED] as const
type Patched = (typeof CLEANED)[number] | typeof BASIS_KEY
const CLEANED_LABEL: Record<(typeof CLEANED)[number], string> = { ...SETTING_LABEL, reportCosts: 'ręczny koszt', reportDates: 'data zakupu', accountPrices: 'cena dla rachunku' }

/**
 * Zmiana jednego ustawienia. `value` – dotychczasowa wartość (przy `note` 'sum' i 'restore' – nowa). `to` – klucz, pod który trafia
 * (null = przestaje obowiązywać). `note`: 'sum' suma kosztów (data: najwcześniejsza) obu walorów, 'stash' odłożone w decyzji do
 * cofnięcia, 'restore' przywrócone z decyzji, 'lost' odłożone, które już nie wróci, 'unknown' – koszt całej pozycji będzie nieznany.
 */
export interface SettingChange { setting: (typeof CLEANED)[number]; label: string; key: string; value: unknown; to: string | null; kept?: unknown; note?: 'sum' | 'stash' | 'restore' | 'lost' | 'unknown' | 'outdated'; /** Przywracana kwota dotyczy innego składu – trzeba ją będzie potwierdzić. */ stale?: true }
/** Wszystko, co zmiana rozdziału usuwa albo zapisuje poza operacjami: jeden plan dla podglądu, modelu „po” i zapisu. */
interface Cleanup { prices: Price[]; settings: SettingChange[]; patch: { setting: Patched; key: string; value?: unknown }[]; grouped: Record<string, Grouped> }
/** Koszt z raportu dla pozycji waloru (obligacje detaliczne bez kosztu: nominał); null = raport go nie zna. */
function reportCost(positions: Snapshot['positions']): { cost: number | null; nominal: boolean } {
  let cost: number | null = 0, nominal = false
  for (const p of positions) {
    const bond = p.cost === null && p.valueCurrency === 'PLN' ? bondInfo(p.symbol) : null
    if (bond) nominal = true
    const c = bond ? p.quantity * BOND_NOMINAL : p.cost
    cost = c === null || cost === null ? null : cost + c
  }
  return { cost, nominal }
}
async function cleanupPlan(symbol: string, before: SymbolSplits, change: Change, raw: Snapshot[], manual: Set<string>): Promise<Cleanup> {
  const { drop, after, own } = change
  // `raw` – stany sprzed zmiany (z pozycjami pod oznaczeniami walorów), `change.snapshots` – po niej
  const basis = (await getMeta<Record<string, CostBasis>>(BASIS_KEY, {}))
  /** Czy ręczny koszt pod `key` dotyczy tego składu (bez zapisanego składu: tak). */
  const fits = (key: string, positions: Snapshot['positions']) => !basis[key] || sameBasis(basis[key]!, compositionOf(positions))
  const carried = (positions: Snapshot['positions']) => positions.some(doubtable)
  const stored = (account: string) => (id: string) => manual.has(account) && !own.has(`stan:${account}§${id}`)
  const values = new Map<(typeof CLEANED)[number], Record<string, unknown>>()
  for (const k of CLEANED) { const v = (await db.meta.get(k))?.value; values.set(k, v && typeof v === 'object' ? v as Record<string, unknown> : {}) }
  const has = (k: (typeof CLEANED)[number], key: string) => Object.prototype.hasOwnProperty.call(values.get(k), key)
  const get = (k: (typeof CLEANED)[number], key: string) => (has(k, key) ? values.get(k)![key] : undefined)
  const settings: SettingChange[] = [], patch: Cleanup['patch'] = [], handled = new Set<string>()
  const grouped: Record<string, Grouped> = { ...before[symbol]?.grouped }
  const change_ = (setting: (typeof CLEANED)[number], key: string, value: unknown, to: string | null, note?: SettingChange['note']) => settings.push({ setting, label: CLEANED_LABEL[setting], key, value, to, ...(note ? { note } : {}) })
  const lost = (account: string, g: Grouped, fields: (keyof Grouped)[] = ['cost', 'date']) => { for (const f of fields) if (g[f] !== undefined) change_(f === 'cost' ? 'reportCosts' : 'reportDates', `${account}§${symbol}`, g[f], null, 'lost') }
  const remove = (k: (typeof CLEANED)[number], key: string) => { patch.push({ setting: k, key }); handled.add(`${k}|${key}`); if (k === 'reportCosts') patch.push({ setting: BASIS_KEY, key }) }
  const write = (k: (typeof CLEANED)[number], key: string, value: unknown, of?: CostBasis) => { patch.push({ setting: k, key, value }); handled.add(`${k}|${key}`); if (k === 'reportCosts') patch.push({ setting: BASIS_KEY, key, ...(of ? { value: of } : {}) }) }

  const later = new Map(change.snapshots.map(s => [s.account, s]))
  const content = (ps: Snapshot['positions'] | undefined) => (ps ?? []).map(p => stable([p.isin ?? '', p.quantity, p.value])).sort().join()
  for (const snap of raw) {
    const account = snap.account, at = (id: string) => `${account}§${id}`
    const papers = positionPapers(snap, symbol, before[symbol], stored(account)), then = positionPapers(later.get(account) ?? snap, symbol, after[symbol], stored(account))
    const was = [...papers.keys()], will = [...then.keys()]
    if (was.length === 1 && will.length > 1) {
      // pozycja dzieli się na walory: koszt całości nie należy do żadnego z nich
      for (const [k, field] of [['reportCosts', 'cost'], ['reportDates', 'date']] as const) {
        // kwota całości: wpisana dla tego waloru albo (gdy całość należy do wydzielonego) przy symbolu, skąd za nim szła
        const key = has(k, at(was[0]!)) ? at(was[0]!) : has(k, at(symbol)) ? at(symbol) : null
        if (!key) continue
        grouped[account] = { ...grouped[account], [field]: get(k, key), ...(field === 'cost' ? { of: basis[key] ?? compositionOf(papers.get(was[0]!)!) } : {}) }
        change_(k, key, get(k, key), null, 'stash'); remove(k, key)
      }
      continue
    }
    // walor, którego skład się zmienia, traci swój koszt i datę – dotyczyły innych pozycji
    if (was.length > 1 && will.length > 1) for (const id of was) if (will.includes(id) && content(papers.get(id)) !== content(then.get(id)))
      for (const k of ['reportCosts', 'reportDates'] as const) if (has(k, at(id))) { change_(k, at(id), get(k, at(id)), null); remove(k, at(id)) }
    if (was.length < 2 || will.length !== 1) continue
    // pozycja znów jest jedna: koszt i data liczone dla całości
    const target = will[0]!, stash = grouped[account]
    const parts = was.map(id => ({ id, key: at(id), ...reportCost(papers.get(id)!) }))
    for (const [k, field] of [['reportCosts', 'cost'], ['reportDates', 'date']] as const) {
      const entered = was.filter(id => has(k, at(id)))
      const known = parts.map(p => {
        const manual = get(k, p.key)
        // ta sama kwota, którą pokazuje model: wpisana w miejsce przejętej też ją zastępuje
        if (k === 'reportCosts') return manual !== undefined && (p.cost === null || p.nominal || (basis[p.key]?.over && carried(papers.get(p.id)!))) && fits(p.key, papers.get(p.id)!) ? manual as number : p.cost
        return (manual as string | undefined) ?? bondInfo(p.id.split(PART_MARK)[0]!)?.bought ?? null
      })
      // same dane z raportu (albo nic nie wpisano): nie ma czego zapisywać
      const restore = !entered.length && stash?.[field] !== undefined
      const result = restore ? stash![field]! : !entered.length ? undefined : known.some(v => v === null) ? null
        : k === 'reportCosts' ? Math.round((known as number[]).reduce((a, b) => a + b, 0) * 100) / 100 : (known as string[]).sort()[0]!
      if (!restore && stash?.[field] !== undefined) lost(account, stash, [field])
      for (const id of entered) { if (id !== target || result === null) { change_(k, at(id), get(k, at(id)), null); remove(k, at(id)) } }
      if (result === null) change_(k, at(target), null, null, 'unknown')
      else if (result !== undefined) {
        // suma jest sprawdzona tylko, gdy sprawdzona była każda wpisana kwota, z której powstała
        const over = entered.some(id => basis[at(id)]?.over && carried(papers.get(id)!))
        // przy zastępowaniu suma z częścią wziętą wprost z przejętego kosztu nie jest potwierdzona
        const checked = entered.every(id => basis[at(id)]?.checked) && !(over && was.some(id => carried(papers.get(id)!) && !(entered.includes(id) && basis[at(id)]?.over)))
        const of = k !== 'reportCosts' ? undefined : restore ? stash!.of : { ...compositionOf(then.get(target)!), ...(checked ? { checked: true } : {}), ...(over ? { over: true } : {}) }
        change_(k, at(target), result, at(target), restore ? 'restore' : 'sum'); write(k, at(target), result, of)
        if (restore && of && !sameBasis(of, compositionOf(then.get(target) ?? []))) settings[settings.length - 1]!.stale = true
      }
    }
    delete grouped[account]
    // cena jednego waloru nie wycenia pozycji z dwoma
    for (const id of was) if (id !== symbol && id !== target && has('accountPrices', at(id))) { change_('accountPrices', at(id), get('accountPrices', at(id)), null); remove('accountPrices', at(id)) }
  }
  // cofnięcie usuwa decyzję – odłożone kwoty, których nie ma już do czego przywrócić, przepadają i podgląd o tym mówi
  if (!after[symbol]) for (const [account, g] of Object.entries(grouped)) lost(account, g)

  const prices = drop.length ? (await db.prices.bulkGet(drop)).filter((p): p is Price => !!p) : []
  for (const k of CLEANED) {
    const taken = new Set(Object.keys(values.get(k)!))
    for (const [key, value] of Object.entries(values.get(k)!)) {
      const id = drop.find(g => key === g || key.endsWith(`§${g}`))
      if (!id || handled.has(`${k}|${key}`)) continue
      // ustawienie rachunku (koszt, data, cena) wraca pod symbol z pliku, jeśli ten nie ma własnego
      const back = key === id ? null : `${key.slice(0, -id.length)}${symbol}`
      // pod symbolem leży kwota dla innego składu, a przenoszona pasuje do obecnego: wygrywa aktualna, nieaktualną podgląd wymienia
      const account = back?.slice(0, back.lastIndexOf('§')) ?? ''
      const snap = k === 'reportCosts' && back ? later.get(account) ?? raw.find(s => s.account === account) : undefined
      const now = snap && compositionOf(positionPapers(snap, symbol, after[symbol], stored(account)).get(symbol) ?? [])
      const outdated = !!(back && now && taken.has(back) && !handled.has(`${k}|${back}`) && basis[back] && !sameBasis(basis[back]!, now) && basis[key] && sameBasis(basis[key]!, now))
      const to = back && !handled.has(`${k}|${back}`) && (outdated || !taken.has(back)) ? back : null
      if (to) taken.add(to)
      if (outdated) change_(k, back!, values.get(k)![back!], null, 'outdated')
      settings.push({ setting: k, label: CLEANED_LABEL[k], key, value, to, ...(back && !to ? { kept: values.get(k)![back] ?? null } : {}) })
      remove(k, key)
      if (to) write(k, to, value, basis[key])
    }
  }
  return { prices, settings, patch, grouped: after[symbol] ? grouped : {} }
}
/** Ustawienia po wykonaniu planu (tylko te, których plan dotyka). */
function patched(current: Record<string, unknown>, patch: Cleanup['patch']): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  for (const c of patch) {
    const v = out[c.setting] ??= { ...(current[c.setting] as Record<string, unknown> | undefined) }
    if (c.value === undefined) delete v[c.key]; else v[c.key] = c.value
  }
  return out
}
/** Odłożone kwoty należą do decyzji – zapisujemy je razem z nią. */
function withGrouped(after: SymbolSplits, symbol: string, grouped: Record<string, Grouped>): SymbolSplits {
  if (!after[symbol]) return after
  const { grouped: _old, ...rest } = after[symbol]!
  return { ...after, [symbol]: { ...rest, ...(Object.keys(grouped).length ? { grouped } : {}) } }
}
/** Znacznik `free` nadaje tylko zapis nowego waloru; przy poprawce decyzji zostaje taki, jaki był. */
function marked(before: SymbolSplits, next: SymbolSplit | null): SymbolSplit | null {
  if (!next) return null
  const prior = before[next.symbol], old = prior?.parts ?? []
  const { costsOk: _ok, grouped: _grouped, ...rest } = next
  return { ...rest, ...(!prior || prior.costsOk ? { costsOk: true as const } : {}), ...(prior?.grouped ? { grouped: prior.grouped } : {}), parts: next.parts.map(p => { const { free: _free, ...rest } = p, was = old.find(x => x.id === p.id); return !was || was.free ? { ...rest, free: true } : rest }) }
}

/** Dane zmieniły się od wyświetlenia podglądu: nic nie zapisano. */
export class SplitChanged extends Error {
  constructor() { super('Dane zmieniły się od wyświetlenia podglądu. Nic nie zmieniono – sprawdź nowy podgląd i zdecyduj jeszcze raz.'); this.name = 'SplitChanged' }
}

/** „Sprawdziłem”: koszt przy wspólnym symbolu dotyczy tylko waloru przy symbolu (rozdział sprzed #301). */
export async function confirmCosts(symbol: string): Promise<void> {
  await db.transaction('rw', db.meta, async () => {
    const all = ((await db.meta.get(SPLITS_KEY))?.value ?? {}) as SymbolSplits
    if (all[symbol]) await db.meta.put({ key: SPLITS_KEY, value: { ...all, [symbol]: { ...all[symbol]!, costsOk: true } } })
  })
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
  /** Wpisy, o które trzeba zapytać przed cofnięciem. */ uncertain: Uncertain[]
  /** Klucze wpisów uznanych za osobny papier. */ own: Set<string> }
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
    remove: [...new Set(remove)].filter(id => id > 0), after, kept: priced.kept, snapshots, put, gone, drop, uncertain, own }
}

export interface PaperRow { account: string; symbol: string; name?: string; quantity: number; /** Koszt nabycia w zł; null = nieznany. */ cost: number | null }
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

const rowsOf = (m: Model, ids: Set<string>): PaperRow[] => m.holdings.filter(h => ids.has(h.symbol)).map(h => ({ account: h.account, symbol: h.symbol, ...(h.name ? { name: h.name } : {}), quantity: h.quantity, cost: h.costUnknown ? null : h.cost }))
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
  const cleanup = await cleanupPlan(symbol, before, change, data.snapshots, manualKeys(data.accounts))
  const saved = withGrouped(after, symbol, cleanup.grouped)
  // najpierw stan po zmianie, na końcu obecny: budowa modelu ustawia nazwy i symbole notowań walorów, a podgląd nie może ich zmienić
  // (dlatego wszystko, co liczy się ze stanu po zmianie, powstaje przed budową obecnego)
  const ids = new Set([symbol, ...(before[symbol]?.parts ?? []).map(p => p.id), ...(next?.parts ?? []).map(p => p.id)])
  const now = new Date().getFullYear()
  const ma = await buildModel(db, { ...data, tx: change.tx, snapshots: change.snapshots, settings: { ...data.settings, ...patched(data.settings, cleanup.patch), symbolSplits: saved } })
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
    const cleanup = await cleanupPlan(symbol, before, change, snapshots, manualKeys(await db.accounts.toArray()))
    if (inputsOf(tx, snapshots, txEdits?.value, before, next, symbol, change, cleanup) !== first.inputs) throw new SplitChanged()
    if (change.remove.length) await db.tx.bulkDelete(change.remove)
    for (const u of change.update) await db.tx.update(u.id, u.changes)
    if (change.add.length) await db.tx.bulkAdd(change.add)
    if (change.put.length) await db.snapshots.bulkPut(change.put)
    // cena i ustawienia znikającego waloru: bez decyzji nic ich nie używa, a zostałyby w kopii zapasowej
    if (cleanup.prices.length) await db.prices.bulkDelete(cleanup.prices.map(p => p.symbol))
    const current: Record<string, unknown> = {}
    for (const k of [...CLEANED, BASIS_KEY]) current[k] = (await db.meta.get(k))?.value
    for (const [k, value] of Object.entries(patched(current, cleanup.patch))) await db.meta.put({ key: k, value })
    const saved = withGrouped(after, symbol, cleanup.grouped)
    if (Object.keys(saved).length) await db.meta.put({ key: SPLITS_KEY, value: saved }); else await db.meta.delete(SPLITS_KEY)
  })
  return first.effect
}

/** „Cofnij rozdział”: usuwa decyzję dla symbolu według zatwierdzonego podglądu (`previewSymbolSplit(symbol, null)`). */
export const undoSymbolSplit = (symbol: string, print: string, choices?: Choices) => saveSymbolSplit(symbol, null, print, choices)
