/**
 * #71 (T02): uzgodnienie rachunku dodanego ręcznie z historią z innej instytucji.
 *
 * 1. Porównanie PRZED zapisem: wartość portfela dla każdego wyboru z karty (osobny rachunek, dopisanie z bilansem otwarcia,
 *    dopisanie bez bilansu) liczona tym samym modelem co pulpit, na danych tymczasowych – baza nie jest zmieniana.
 * 2. Powiązanie „rachunek z pliku → rachunek docelowy” jest zapisywane (meta 'importLinks'), a dopisane operacje niosą `origin`.
 * 3. Cofnięcie samego powiązania: usuwa tylko operacje dopisane z tego rachunku z pliku oraz bilans utworzony przy dopisaniu;
 *    ręczny stan (z opisami) nie był zmieniany, a późniejsze niezależne operacje i korekty zostają.
 */
import { db, getMeta, setMeta } from './db'
import { applyOpening, buildModel, createOpening, editTx, readModelData, type ModelData } from './model'
import { performance } from './core/performance'
import { openingChanges, type OpeningChanges } from './core/opening'
import type { Account, Snapshot, Tx } from './core/types'

/** Zapisane powiązanie rachunku z pliku z rachunkiem docelowym. `opening` – bilans otwarcia rachunku docelowego powstał przy tym dopisaniu. */
export interface ImportLink { from: string; to: string; at: string; batches: string[]; opening?: boolean }
export const LINKS_KEY = 'importLinks'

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
    const reconciled = snap ? await valueOf({ ...data, tx: withOpening(tx, openingChanges(snap, editTx(tx, data), true)) }, today) : joined
    targets.push({ key: t.key, label: t.label, reconciled, joined, excluded: reconciled - joined })
  }
  return { now, separate, targets }
}

/** Bilans otwarcia utworzony razem z dopisaniem pliku: zapamiętujemy, że powstał przy tym powiązaniu (cofnięcie go usunie). */
export async function createLinkOpening(pairs: { from: string; to: string }[]): Promise<number> {
  let n = 0
  for (const to of [...new Set(pairs.map(p => p.to))]) {
    const had = (await db.tx.where('account').equals(to).toArray()).some(t => t.source === 'opening')
    const made = await createOpening([to])
    n += made
    if (!had && made) {
      await db.transaction('rw', db.meta, async () => {
        const links = await getMeta<ImportLink[]>(LINKS_KEY, [])
        if (links.some(l => l.to === to && pairs.some(p => p.from === l.from && p.to === to) && !l.opening))
          await setMeta(LINKS_KEY, links.map(l => (l.to === to && pairs.some(p => p.from === l.from) ? { ...l, opening: true } : l)))
      })
    }
  }
  return n
}

export interface UndoPlan { remove: number[]; /** Bilans utworzony przy dopisaniu, usuwany w całości. */ openingRemoved: number[]; /** Bilans, który zostaje i jest uzgadniany z raportem. */ opening: OpeningChanges | null; kept: number }
/** Co zmieni cofnięcie powiązania: operacje dopisane z rachunku z pliku i los bilansu otwarcia rachunku docelowego. */
export function undoPlan(link: ImportLink, tx: Tx[], snap: Snapshot | undefined, links: ImportLink[]): UndoPlan {
  const mine = tx.filter(t => t.account === link.to)
  const remove = mine.filter(t => t.origin === link.from && t.source === 'csv').map(t => t.id!)
  const gone = new Set(remove)
  const left = mine.filter(t => !gone.has(t.id!))
  const others = left.filter(t => t.source !== 'opening')
  // bilans powstał przy dopisaniu i poza nim nic na rachunku nie zostaje: rachunek wraca do liczenia wprost z ręcznego stanu
  const made = links.some(l => l.to === link.to && l.opening)
  if (made && others.length === 0) return { remove, openingRemoved: left.map(t => t.id!), opening: null, kept: 0 }
  // zostają inne operacje (późniejsze korekty, inne pliki): istniejący bilans uzgadniamy z raportem, żeby suma nie zależała od usuniętych wierszy
  const rest = tx.filter(t => !gone.has(t.id!))
  return { remove, openingRemoved: [], opening: snap ? openingChanges(snap, rest, false) : null, kept: others.length }
}

export interface LinkRow extends ImportLink { fromLabel: string; toLabel: string; ops: number; openingOps: number; kept: number }
/** Zapisane powiązania z liczbą operacji, które cofnięcie usunie. */
export async function importLinks(): Promise<LinkRow[]> {
  const [links, tx, accounts, snaps] = await Promise.all([getMeta<ImportLink[]>(LINKS_KEY, []), db.tx.toArray(), db.accounts.toArray(), db.snapshots.toArray()])
  const label = (k: string) => accounts.find(a => a.key === k)?.label ?? k.replace('|', ' ')
  return links.map(l => { const p = undoPlan(l, tx, snaps.find(s => s.account === l.to), links)
    return { ...l, fromLabel: l.from.replace('|', ' '), toLabel: label(l.to), ops: p.remove.length, openingOps: p.openingRemoved.length, kept: p.kept } })
}

/** Wartość portfela dziś i po cofnięciu powiązania – do pokazania przed potwierdzeniem. Niczego nie zapisuje. */
export async function previewUndo(from: string, to: string): Promise<{ now: number; after: number } | null> {
  const data = await readModelData(), today = new Date().toISOString()
  const links = await getMeta<ImportLink[]>(LINKS_KEY, []), link = links.find(l => l.from === from && l.to === to)
  if (!link) return null
  const p = undoPlan(link, data.tx, data.snapshots.find(s => s.account === to), links)
  const gone = new Set([...p.remove, ...p.openingRemoved])
  const tx = data.tx.filter(t => !gone.has(t.id!))
  return { now: await valueOf(data, today), after: await valueOf({ ...data, tx: p.opening ? withOpening(tx, p.opening) : tx }, today) }
}

/**
 * Cofa samo powiązanie: usuwa operacje dopisane z rachunku z pliku, bilans utworzony przy dopisaniu (gdy nic innego na rachunku nie zostaje)
 * i zapamiętane przypisanie. Ręczny stan, inne operacje, korekty wpisów i pozostałe rachunki zostają. Jedna transakcja.
 */
export async function undoImportLink(from: string, to: string): Promise<{ removed: number; opening: number }> {
  let out = { removed: 0, opening: 0 }
  await db.transaction('rw', db.tx, db.meta, db.snapshots, async () => {
    const links = await getMeta<ImportLink[]>(LINKS_KEY, []), link = links.find(l => l.from === from && l.to === to)
    if (!link) throw new Error('Tego powiązania już nie ma – odśwież widok.')
    const all = await db.tx.toArray(), p = undoPlan(link, all, await db.snapshots.get(to), links)
    await db.tx.bulkDelete([...p.remove, ...p.openingRemoved])
    if (p.opening) await applyOpening(p.opening)
    const rest = links.filter(l => l !== link)
    await setMeta(LINKS_KEY, p.openingRemoved.length ? rest.map(l => (l.to === to ? { ...l, opening: false } : l)) : rest)
    const aliases = await getMeta<Record<string, string>>('accountAliases', {})
    if (aliases[from] === to) { const { [from]: _gone, ...keep } = aliases; await setMeta('accountAliases', keep) }
    const ch = await getMeta<{ aliasKept?: string[]; skipped?: string[] }>('importChoices', {})
    if (ch.aliasKept?.includes(from)) await setMeta('importChoices', { aliasKept: ch.aliasKept.filter(k => k !== from), skipped: ch.skipped ?? [] })
    out = { removed: p.remove.length, opening: p.openingRemoved.length }
  })
  return out
}
