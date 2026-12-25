/**
 * #71 (T02): uzgodnienie rachunku dodanego ręcznie z historią z innej instytucji.
 *
 * 1. Porównanie PRZED zapisem: wartość portfela dla każdego wyboru z karty (osobny rachunek, dopisanie z bilansem otwarcia,
 *    dopisanie bez bilansu) liczona tym samym modelem co pulpit, na danych tymczasowych – baza nie jest zmieniana.
 * 2. Powiązanie „rachunek z pliku → rachunek docelowy” jest zapisywane (meta 'importLinks'), a dopisane operacje niosą `origin`.
 * 3. Cofnięcie samego powiązania usuwa SAMO tylko operacje ze znacznikiem wyłącznego pochodzenia (`Tx.linked`, zapisywany razem
 *    z operacją) oraz bilans utworzony przy dopisaniu. Operacje bez znacznika (starsze dane, wpis rozpoznany też przez inny plik)
 *    są niepewne: zostają, chyba że użytkownik zaznaczy je na karcie. Rejestr powiązań jest tylko podpowiedzią, nie dowodem.
 * 4. Zatwierdzany jest konkretny plan: podgląd zwraca jego odcisk (identyfikatory i treść usuwanych wierszy, zmiany bilansu,
 *    korekty, zaznaczenia). Cofnięcie przelicza plan w transakcji i przy różnicy niczego nie zapisuje.
 */
import { db, getMeta, setMeta } from './db'
import { applyOpening, buildModel, readModelData, type ModelData, type TxEdit } from './model'
import { ledger, openingFor } from './core/ledger'
import type { SymbolSplits } from './core/symbolSplit'
import { performance } from './core/performance'
import type { OpeningChanges } from './core/opening'
import { undoneAfter, type UndoneMap } from './core/undone'
import type { Account, Snapshot, Tx } from './core/types'

/** Zapisane powiązanie rachunku z pliku z rachunkiem docelowym. `opening` – bilans otwarcia rachunku docelowego powstał przy tym dopisaniu. */
export interface ImportLink { from: string; to: string; at: string; batches: string[]; opening?: boolean }
export const LINKS_KEY = 'importLinks'
/** Rachunek z pliku → rachunki, z których cofnięto dopisanie (meta, w kopii, src/core/undone.ts): kolejny import pyta o zbieżne wpisy, które tam zostały. */
export const UNDONE_KEY = 'importUndone'

async function valueOf(data: ModelData, today: string): Promise<number> {
  const m = await buildModel(db, data)
  return performance(m.engine, m.tx, m.holdings, m.fx, () => true, today, m.reports, m.capital, m.capitalConfirmed).endValue
}
const withOpening = (tx: Tx[], c: OpeningChanges): Tx[] => {
  const gone = new Set(c.remove), ch = new Map(c.update.map(u => [u.id, u.changes]))
  return [...tx.filter(t => !gone.has(t.id!)).map(t => (ch.has(t.id!) ? { ...t, ...ch.get(t.id!) } : t)), ...c.add]
}

export interface ChoicePreview {
  /** Wartość portfela dziś, przed importem. */
  now: number
  /** Po zapisaniu pliku na nowym, osobnym rachunku (odrębne inwestycje). */
  separate: number
  /** Po dopisaniu do rachunku z ręcznym stanem: z bilansem otwarcia, bez niego i kwota, która bez bilansu wypada z sumy. */
  targets: { key: string; label: string; reconciled: number; joined: number; excluded: number }[]
}
export interface ChoiceInput { key: string; broker: string; number: string; draft: Tx[]; targets: { key: string; label: string }[] }

/** Porównanie wycen dla wyborów z karty importu. Niczego nie zapisuje (poza pamięcią kursów, jak każde przeliczenie). */
export async function previewAccountChoice(input: ChoiceInput): Promise<ChoicePreview> {
  const data = await readModelData(), today = new Date().toISOString()
  const own: Account = { key: input.key, broker: input.broker, number: input.number, label: `${input.broker} ${input.number}`, wrapper: 'Zwykły' }
  const now = await valueOf(data, today)
  const separate = await valueOf({ ...data, tx: [...data.tx, ...input.draft.map(t => ({ ...t, account: input.key }))], accounts: [...data.accounts.filter(a => a.key !== input.key), own] }, today)
  const targets: ChoicePreview['targets'] = []
  for (const t of input.targets) {
    const tx = [...data.tx, ...input.draft.map(x => ({ ...x, account: t.key }))]
    const joined = await valueOf({ ...data, tx }, today)
    const snap = data.snapshots.find(s => s.account === t.key)
    const reconciled = snap ? await valueOf({ ...data, tx: withOpening(tx, openingFor(snap, ledger(tx, { txEdits: data.settings.txEdits, symbolSplits: data.settings.symbolSplits }), true, { symbolSplits: data.settings.symbolSplits })) }, today) : joined
    targets.push({ key: t.key, label: t.label, reconciled, joined, excluded: reconciled - joined })
  }
  return { now, separate, targets }
}

type Edits = Record<string, TxEdit>
export interface UndoPlan {
  /** Operacje usuwane: ze znacznikiem wyłącznego pochodzenia oraz niepewne zaznaczone przez użytkownika. */
  remove: Tx[]
  /** Operacje o niepewnym pochodzeniu (bez znacznika), które wyglądają na dopisane z tego rachunku z pliku – usuwane tylko po zaznaczeniu. */
  uncertain: Tx[]
  /** Bilans utworzony przy dopisaniu, usuwany w całości. */
  openingRemoved: Tx[]
  /** Bilans, który zostaje i jest uzgadniany z raportem. */
  opening: OpeningChanges | null
  /** Bilans otwarcia rachunku docelowego, o którym nie wiadomo, czy powstał przy dopisaniu – zostaje. */
  openingStays: number
  /** Korekty (txEdits) usuwanych operacji – bez operacji nie miałyby celu. */
  edits: string[]
  kept: number
}
const sure = (t: Tx, link: ImportLink) => t.account === link.to && t.source === 'csv' && !!t.linked && t.origin === link.from
const maybe = (t: Tx, link: ImportLink) => t.account === link.to && t.source === 'csv' && !sure(t, link) && (t.origin === link.from || (!!t.batch && link.batches.includes(t.batch)))

/**
 * Co zmieni cofnięcie powiązania. `tx` – wiersze z bazy (bez korekt), `pick` – identyfikatory niepewnych operacji zaznaczonych do usunięcia.
 * Bilans liczony jest tak jak „Utwórz bilans”: z operacji po korektach wpisów.
 */
export function undoPlan(link: ImportLink, tx: Tx[], snap: Snapshot | undefined, links: ImportLink[], pick: number[] = [], edits: Edits = {}, symbolSplits: SymbolSplits = {}): UndoPlan {
  const mine = tx.filter(t => t.account === link.to)
  const uncertain = mine.filter(t => maybe(t, link))
  const chosen = new Set(pick)
  const remove = mine.filter(t => sure(t, link) || (chosen.has(t.id!) && maybe(t, link)))
  const gone = new Set(remove.map(t => t.id!))
  const left = mine.filter(t => !gone.has(t.id!))
  const others = left.filter(t => t.source !== 'opening'), openings = left.filter(t => t.source === 'opening')
  const rest = tx.filter(t => !gone.has(t.id!))
  const still = new Set(rest.map(t => t.extId))
  const orphan = [...new Set(remove.map(t => t.extId!).filter(id => id && edits[id] && !still.has(id)))].sort()
  // bilans powstał przy dopisaniu i poza nim nic na rachunku nie zostaje: rachunek wraca do liczenia wprost z ręcznego stanu
  const made = links.some(l => l.to === link.to && l.opening)
  if (made && others.length === 0) return { remove, uncertain, openingRemoved: openings, opening: null, openingStays: 0, edits: orphan, kept: 0 }
  // zostają inne operacje (późniejsze korekty, inne pliki, niezaznaczone niepewne) albo bilans o nieustalonym pochodzeniu:
  // istniejący bilans uzgadniamy z raportem, żeby suma nie zależała od usuniętych wierszy
  const keep = Object.fromEntries(Object.entries(edits).filter(([id]) => !orphan.includes(id)))
  return { remove, uncertain, openingRemoved: [], opening: snap ? openingFor(snap, ledger(rest, { txEdits: keep, symbolSplits }), false, { symbolSplits }) : null,
    openingStays: made ? 0 : openings.length, edits: orphan, kept: others.length }
}

/** Zapis wiersza niezależny od kolejności pól. */
const stable = (v: unknown): string => v && typeof v === 'object' && !Array.isArray(v)
  ? `{${Object.keys(v).sort().map(k => `${k}:${stable((v as any)[k])}`).join(',')}}` : Array.isArray(v) ? `[${v.map(stable).join(',')}]` : JSON.stringify(v) ?? 'undefined'
const byId = (a: Tx, b: Tx) => a.id! - b.id!
/**
 * Odcisk planu: dokładnie to, co widzi i zatwierdza użytkownik – treść usuwanych operacji i wpisów bilansu, zmiany bilansu,
 * usuwane korekty, lista niepewnych (z treścią) i zaznaczenia. Edycja kwoty pod tym samym identyfikatorem też go zmienia.
 */
export function planPrint(link: ImportLink, p: UndoPlan, pick: number[], edits: Edits): string {
  return stable({ link: [link.from, link.to, !!link.opening], remove: [...p.remove].sort(byId), uncertain: [...p.uncertain].sort(byId), pick: [...new Set(pick)].sort((a, b) => a - b),
    openingRemoved: [...p.openingRemoved].sort(byId), opening: p.opening, openingStays: p.openingStays, edits: p.edits.map(id => [id, edits[id]]), kept: p.kept })
}

export interface LinkRow extends ImportLink { fromLabel: string; toLabel: string; /** Operacje usuwane bez pytania (pewne pochodzenie). */ ops: number; /** Operacje niepewne – do ręcznego zaznaczenia. */ unsure: number }
/** Zapisane powiązania z liczbą operacji, które cofnięcie usunie samo, i liczbą niepewnych. */
export async function importLinks(): Promise<LinkRow[]> {
  const [links, tx, accounts] = await Promise.all([getMeta<ImportLink[]>(LINKS_KEY, []), db.tx.toArray(), db.accounts.toArray()])
  const label = (k: string) => accounts.find(a => a.key === k)?.label ?? k.replace('|', ' ')
  return links.map(l => ({ ...l, fromLabel: l.from.replace('|', ' '), toLabel: label(l.to), ops: tx.filter(t => sure(t, l)).length, unsure: tx.filter(t => maybe(t, l)).length }))
}

const opText = (t: Tx) => `${t.date.slice(0, 10)} ${t.type} ${t.symbol ?? ''} ${t.quantity ? `${t.quantity} × ${t.price}` : ''} ${t.amount || ''} ${t.currency}${t.fee ? ` (prowizja ${t.fee})` : ''}`.replace(/\s+/g, ' ').trim()
export interface UndoItem { id: number; text: string; file?: string }
export interface UndoPreview {
  now: number; after: number
  /** Operacje, które zostaną usunięte bez zaznaczania. */
  sure: UndoItem[]
  /** Operacje niepewne; `pick` – zaznaczone do usunięcia. */
  uncertain: UndoItem[]; pick: number[]
  openingOps: number; openingStays: number; openingAdjusted: boolean; edits: number; kept: number
  /** Odcisk planu – odsyłany przy zatwierdzeniu. */
  print: string
  /**
   * #72: rachunek docelowy ma ręczny stan i operacje, ale nie ma bilansu otwarcia (dopisanie bez bilansu albo zapis przerwany
   * w starszej wersji) – pozycje stanu spoza historii nie wchodzą do sumy, a cofnięcie bez zaznaczania tego nie zmienia.
   * Wycenę przywraca „Utwórz bilans”: `items` – wpisy, które doda (różnice między stanem a historią na dzień stanu, po korektach),
   * `after` – wartość portfela po jego utworzeniu. Sam podgląd niczego nie zapisuje.
   * `print` – odcisk tych wpisów: `createBalance` zapisuje tylko to, co pokazał podgląd.
   */
  balance?: { asOf: string; after: number; items: BalanceItem[]; print: string }
}
export interface BalanceItem { name: string; /** Liczba sztuk; brak dla wolnych środków. */ quantity?: number; value: number; currency: string }
/** Wpisy, które dodałby „Utwórz bilans” na rachunku z ręcznym stanem i operacjami bez bilansu; null – nie dotyczy albo nic do dodania. */
export function missingOpening(account: string, tx: Tx[], snap: Snapshot | undefined, edits: Edits = {}, symbolSplits: SymbolSplits = {}): { changes: OpeningChanges; items: BalanceItem[] } | null {
  const mine = tx.filter(t => t.account === account)
  if (!snap || !mine.length || mine.some(t => t.source === 'opening')) return null
  const changes = openingFor(snap, ledger(tx, { txEdits: edits, symbolSplits }), true, { symbolSplits })
  if (!changes.add.length) return null
  const name = (symbol?: string) => snap.positions.find(p => p.symbol === symbol)?.name ?? symbol ?? ''
  return { changes, items: changes.add.map(t => (t.type === 'BUY' ? { name: name(t.symbol), quantity: t.quantity, value: t.quantity * t.price, currency: t.currency }
    : { name: 'wolne środki', value: t.amount, currency: t.currency })) }
}
/** #72: „Utwórz bilans” z karty cofnięcia – w transakcji przelicza wpisy i przy różnicy względem podglądu (np. zmiana w drugiej karcie) niczego nie zapisuje. */
export async function createBalance(account: string, print: string): Promise<number> {
  return db.transaction('rw', db.tx, db.snapshots, db.meta, async () => {
    const [tx, snaps, edits, splits] = await Promise.all([db.tx.toArray(), db.snapshots.toArray(), getMeta<Edits>('txEdits', {}), getMeta<SymbolSplits>('symbolSplits', {})])
    const miss = missingOpening(account, tx, snaps.find(s => s.account === account), edits, splits)
    if (!miss || JSON.stringify(miss.changes) !== print) throw new BalanceChanged()
    return applyOpening(miss.changes)
  })
}
export class BalanceChanged extends Error { constructor() { super('Dane zmieniły się od wyświetlenia podglądu bilansu.') } }
const view = (link: ImportLink, p: UndoPlan, pick: number[], edits: Edits) => {
  const item = (t: Tx): UndoItem => ({ id: t.id!, text: opText(t), file: t.file })
  const unsure = new Set(p.uncertain.map(t => t.id!))
  return { sure: p.remove.filter(t => !unsure.has(t.id!)).map(item), uncertain: p.uncertain.map(item), pick: pick.filter(id => unsure.has(id)),
    openingOps: p.openingRemoved.length, openingStays: p.openingStays, openingAdjusted: !!p.opening && p.opening.add.length + p.opening.update.length + p.opening.remove.length > 0,
    edits: p.edits.length, kept: p.kept, print: planPrint(link, p, pick, edits) }
}

/** Plan cofnięcia z wartością portfela dziś i po cofnięciu – do pokazania przed potwierdzeniem. Niczego nie zapisuje. */
export async function previewUndo(from: string, to: string, pick: number[] = []): Promise<UndoPreview | null> {
  const data = await readModelData(), today = new Date().toISOString()
  const links = await getMeta<ImportLink[]>(LINKS_KEY, []), link = links.find(l => l.from === from && l.to === to)
  if (!link) return null
  const edits = (data.settings.txEdits as Edits) ?? {}
  const splits = (data.settings.symbolSplits as SymbolSplits) ?? {}
  const p = undoPlan(link, data.tx, data.snapshots.find(s => s.account === to), links, pick, edits, splits)
  const gone = new Set([...p.remove, ...p.openingRemoved].map(t => t.id!))
  const tx = data.tx.filter(t => !gone.has(t.id!))
  const settings = { ...data.settings, txEdits: Object.fromEntries(Object.entries(edits).filter(([id]) => !p.edits.includes(id))) }
  const snap = data.snapshots.find(x => x.account === to), miss = missingOpening(to, data.tx, snap, edits, splits)
  return { now: await valueOf(data, today), after: await valueOf({ ...data, settings, tx: p.opening ? withOpening(tx, p.opening) : tx }, today), ...view(link, p, pick, edits),
    ...(miss ? { balance: { asOf: snap!.asOf, after: await valueOf({ ...data, tx: withOpening(data.tx, miss.changes) }, today), items: miss.items, print: JSON.stringify(miss.changes) } } : {}) }
}

/** Dane zmieniły się od wyświetlenia podglądu: nic nie zapisano, potrzebny jest nowy podgląd i nowa decyzja. */
export class UndoPlanChanged extends Error {
  constructor(public gone = false) {
    super(gone ? 'Tego powiązania już nie ma – zostało cofnięte w innej karcie. Nic nie zmieniono.' : 'Dane zmieniły się od wyświetlenia podglądu. Nic nie zmieniono – sprawdź nowy podgląd i zdecyduj jeszcze raz.')
    this.name = 'UndoPlanChanged'
  }
}

/**
 * Cofa samo powiązanie według ZATWIERDZONEGO planu: w transakcji plan jest liczony od nowa i porównywany z odciskiem z podglądu.
 * Przy różnicy (inna karta dodała, usunęła albo zmieniła operację, bilans, korektę) nic nie jest zapisywane – UndoPlanChanged.
 * Usuwa operacje z planu, ich korekty, bilans utworzony przy dopisaniu (gdy nic innego na rachunku nie zostaje) i zapamiętane
 * przypisanie. Ręczny stan, pozostałe operacje i rachunki zostają. Dopisuje dawny cel do listy, żeby kolejny import tego pliku
 * wskazał zbieżne wpisy pozostawione na każdym z rachunków, z których cofano dopisanie.
 */
export async function undoImportLink(from: string, to: string, pick: number[], print: string): Promise<{ removed: number; opening: number; left: number }> {
  let out = { removed: 0, opening: 0, left: 0 }
  await db.transaction('rw', db.tx, db.meta, db.snapshots, async () => {
    const links = await getMeta<ImportLink[]>(LINKS_KEY, []), link = links.find(l => l.from === from && l.to === to)
    if (!link) throw new UndoPlanChanged(true)
    const edits = await getMeta<Edits>('txEdits', {})
    const all = await db.tx.toArray(), p = undoPlan(link, all, await db.snapshots.get(to), links, pick, edits, await getMeta<SymbolSplits>('symbolSplits', {}))
    if (planPrint(link, p, pick, edits) !== print) throw new UndoPlanChanged()
    await db.tx.bulkDelete([...p.remove, ...p.openingRemoved].map(t => t.id!))
    if (p.opening) await applyOpening(p.opening)
    if (p.edits.length) await setMeta('txEdits', Object.fromEntries(Object.entries(edits).filter(([id]) => !p.edits.includes(id))))
    const rest = links.filter(l => l !== link)
    await setMeta(LINKS_KEY, p.openingRemoved.length ? rest.map(l => (l.to === to ? { ...l, opening: false } : l)) : rest)
    const aliases = await getMeta<Record<string, string>>('accountAliases', {})
    if (aliases[from] === to) { const { [from]: _gone, ...keep } = aliases; await setMeta('accountAliases', keep) }
    const ch = await getMeta<{ aliasKept?: string[]; skipped?: string[] }>('importChoices', {})
    if (ch.aliasKept?.includes(from)) await setMeta('importChoices', { ...ch, aliasKept: ch.aliasKept.filter(k => k !== from), skipped: ch.skipped ?? [] })
    const undone = await getMeta<UndoneMap>(UNDONE_KEY, {})
    await setMeta(UNDONE_KEY, { ...undone, [from]: undoneAfter(undone[from], to) }) // każdy dawny cel zostaje – kolejne cofnięcie nie nadpisuje poprzedniego
    const gone = new Set(p.remove.map(t => t.id!))
    out = { removed: p.remove.length, opening: p.openingRemoved.length, left: p.uncertain.filter(t => !gone.has(t.id!)).length }
  })
  return out
}
