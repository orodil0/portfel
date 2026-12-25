/** Do którego rachunku trafiają operacje z pliku: przypisania, decyzje użytkownika i ich zapis. Wspólne dla wszystkich domów. */
import { db, getMeta, setMeta } from '../db'
import type { Tx } from '../core/types'
import { undoneOf, type UndoneMap } from '../core/undone'
import { ImportNeedsAccount, ImportAliasConflict, type AccountAliases, type NewFileAccount, type ManualTarget } from './account'
import type { Draft, DraftRow, RowIds } from './types'
import { contentKey, zoneUnsure, zoneShift } from './match'

/**
 * #71 B: decyzje z karty sprzecznego przypisania (meta 'importChoices', w kopii).
 * `aliasKept` – rachunki z pliku, dla których użytkownik potwierdził dopisywanie do innego rachunku, mimo że rachunek z pliku istnieje.
 * `skipped` – identyfikatory wierszy pominiętych przy wyborze „osobno”, bo są już zapisane na dawnym celu: ponowny import ich nie dopisze.
 */
export interface ImportChoices { aliasKept: string[]; skipped: string[]
  /** Wiersze pliku domu pominięte jako zbieżne z operacją zapisaną wcześniej z pliku CSV (identyfikatory wierszy). Obowiązuje, dopóki zbieżny wpis istnieje. */
  passed?: string[] }
const noChoices = (): ImportChoices => ({ aliasKept: [], skipped: [] })

/**
 * Ustala rachunek docelowy dla każdego rachunku z pliku CSV (#71 C i B). Rzuca ImportNeedsAccount, gdy potrzebna jest decyzja.
 * Jawna decyzja z karty (`decided`) ma pierwszeństwo przed wszystkim, także przed istnieniem rachunku z pliku.
 * Zapamiętane przypisanie zmienia się tylko po jawnej decyzji.
 */
const first = (x: RowIds) => (x.k ?? 1) === 1
/** Opis wiersza na kartach pytań. */
const rowText = ({ tx: r }: DraftRow) => `${r.date.slice(0, 10)} ${r.type} ${r.symbol ?? ''} ${r.quantity || ''} ${r.quantity ? '× ' + r.price : ''} ${r.amount || ''} ${r.currency}`.replace(/\s+/g, ' ').trim()
const lineOf = (rows: DraftRow[], i: number) => rows[i].line ?? i + 1

export type Route = Awaited<ReturnType<typeof routeAccounts>>

export async function routeAccounts(file: File, draft: Draft, decided: AccountAliases = {}, distinct: string[] = [], seen: Record<string, string | null> = {}, existed?: string[]) {
  const rows = draft.rows, csvIds = (_rows: DraftRow[], target: (key: string) => string) => draft.ids(target)
  const fileAccounts = new Map(draft.accounts.map(a => [`${a.broker}|${a.number}`, a]))
  const accounts = await db.accounts.toArray(), have = new Map(accounts.map(a => [a.key, a]))
  const saved = await getMeta<AccountAliases>('accountAliases', {})
  const choices = { ...noChoices(), ...(await getMeta<Partial<ImportChoices>>('importChoices', {})) }
  const inFile = new Map<string, NewFileAccount>()
  for (const r of rows) {
    const key = r.account, fa = fileAccounts.get(key)!
    const e: NewFileAccount = inFile.get(key) ?? { key, broker: fa.broker, number: fa.number, rows: 0, symbols: [] }
    e.rows++; if (r.tx.symbol && !e.symbols.includes(r.tx.symbol)) e.symbols.push(r.tx.symbol)
    inFile.set(key, e)
  }
  // przekierowanie działa tylko na istniejący, niezarchiwizowany rachunek; inaczej wracamy do pytania
  const valid = (to: string | undefined) => !!to && !!have.get(to) && !have.get(to)!.archived
  /** Wiersze rachunku `key` z pliku, które są już zapisane na rachunku `other` (ten sam skrót treści liczony z tamtym rachunkiem). */
  const overlapWith = async (key: string, other: string) => {
    const mine = csvIds(rows, k => k), theirs = csvIds(rows, k => (k === key ? other : k))
    const idx = rows.map((_, i) => i).filter(i => rows[i].account === key)
    const found = new Set((await db.tx.where('extId').anyOf(idx.flatMap(i => [theirs[i].extId, theirs[i].legacy, mine[i].extId, mine[i].legacy]).filter((x): x is string => !!x)).toArray()).map(t => t.extId!))
    const exact = (i: number) => found.has(theirs[i].extId) || (first(theirs[i]) && !!theirs[i].legacy && found.has(theirs[i].legacy!))
    // #71/#52: starsze wpisy na tamtym rachunku mogły zostać zapisane w innej strefie czasowej (np. kopia z innego urządzenia) –
    // ta sama treść z godziną przesuniętą o strefę liczy się jako możliwe powtórzenie; każdy zapisany wpis najwyżej dla jednego wiersza
    const older = new Map<string, Tx[]>()
    if (draft.idsFrom === 'content') for (const t of await db.tx.where('account').equals(other).toArray()) if (zoneUnsure(t) && !found.has(t.extId!)) { const k = contentKey(t); older.set(k, [...(older.get(k) ?? []), t]) }
    const used = new Set<number>()
    const twin = (i: number) => { const t = (older.get(contentKey({ ...rows[i].tx, account: other })) ?? []).find(x => !used.has(x.id!) && zoneShift(x, rows[i].tx.date)); if (t) used.add(t.id!); return t }
    return idx.flatMap(i => { const hit = exact(i), tw = hit ? undefined : twin(i)
      if (!hit && !tw) return []
      return [{ row: lineOf(rows, i), id: mine[i].extId,
        text: rowText(rows[i])
          + (tw ? ` (zapisany z inną godziną: ${tw.date.slice(0, 16).replace('T', ' ')} UTC)` : ''),
        onBoth: found.has(mine[i].extId) || (first(mine[i]) && !!mine[i].legacy && found.has(mine[i].legacy!)), ...(tw ? { shifted: true } : {}) }] })
  }
  /** Wiersze rachunku `key` z pliku, które są już zapisane na nim samym; `as` – identyfikator, jaki wiersz dostałby na rachunku `to`. */
  const onOwn = async (key: string, to: string = key) => {
    const mine = csvIds(rows, k => k), theirs = to === key ? mine : csvIds(rows, k => (k === key ? to : k))
    const idx = rows.map((_, i) => i).filter(i => rows[i].account === key)
    const found = new Set((await db.tx.where('extId').anyOf(idx.flatMap(i => [mine[i].extId, mine[i].legacy]).filter((x): x is string => !!x)).toArray()).map(t => t.extId!))
    return idx.filter(i => found.has(mine[i].extId) || (first(mine[i]) && !!mine[i].legacy && found.has(mine[i].legacy!))).map(i => ({ row: lineOf(rows, i), id: mine[i].extId, as: theirs[i].extId, text: rowText(rows[i]) }))
  }
  /** #72: karta pytała o ten rachunek z pliku, gdy go jeszcze nie było w aplikacji. */
  const askedBefore = (key: string) => existed !== undefined && key in seen && !existed.includes(key)
  const lines = new Map(rows.map((_, i) => [lineOf(rows, i), i])), indexOf = (line: number) => lines.get(line)!
  const map = new Map<string, string>()
  const unknown: NewFileAccount[] = []
  const kept = new Set(choices.aliasKept), skipIds = new Map<string, string>() // identyfikator wiersza → nazwa rachunku, na którym już jest
  // #71: po cofnięciu dopisania część operacji mogła zostać na dawnym rachunku docelowym (pochodzenie niepewne) –
  // zanim te same wiersze trafią gdzie indziej, użytkownik decyduje, czy to odrębne operacje
  const undone = await getMeta<UndoneMap>('importUndone', {}), decidedBefore = new Set(choices.skipped)
  for (const [key, e] of inFile) {
    const was = saved[key], pick = decided[key]
    const back = undoneOf(undone[key])
    if (back) {
      // rachunek, na który wiersze trafią bez pytania: tam zapisane wpisy są rozpoznawane po identyfikatorze i nie dublują się
      const dest = pick ?? (valid(was) ? was : key)
      // nowy zapis: każdy rachunek, z którego cofnięto dopisanie; starszy zapis (jeden cel, mógł zostać nadpisany): wszystkie rachunki
      const backs = [...new Set([...back.to, ...(back.wide ? accounts.map(a => a.key) : [])])].filter(b => b !== key && b !== dest)
      const found: { key: string; label: string; ov: { row: number; id: string; text: string }[] }[] = []
      for (const b of backs) {
        const ov = (await overlapWith(key, b)).filter(o => !o.onBoth)
        if (ov.length) found.push({ key: b, label: have.get(b)?.label ?? b, ov })
      }
      // wcześniejsza decyzja obowiązuje tylko dla rachunku, na który plik trafia teraz (identyfikator wiersza na nim);
      // po zmianie celu pytamy jeszcze raz, bo pominięcie spod innego identyfikatora nie zadziałałoby i kwota liczyłaby się dwa razy
      const at = dest === key || !found.length ? undefined : csvIds(rows, k => (k === key ? dest : k))
      const settled = (o: { row: number; id: string }) => decidedBefore.has(at ? at[indexOf(o.row)].extId : o.id)
      const open = found.map(f => ({ key: f.key, label: f.label, overlap: f.ov.filter(o => !settled(o)).map(({ row, id, text }) => ({ row, id, text })) })).filter(f => f.overlap.length)
      if (open.length && pick === undefined) { e.left = open; unknown.push(e); continue }
      if (pick !== undefined && found.length) {
        // zapis na rachunku z pliku albo na innym rachunku: zbieżne wiersze tylko po jawnym potwierdzeniu
        const there = pick === key ? undefined : csvIds(rows, k => (k === key ? pick : k))
        for (const f of found) for (const o of f.ov) if (!distinct.includes(o.id)) skipIds.set(there ? there[indexOf(o.row)].extId : o.id, f.label)
      }
    }
    if (have.has(key)) {
      // #71 B: rachunek z pliku istnieje, a zapamiętane przypisanie wskazuje inny rachunek z operacjami
      const other = was && was !== key && (have.has(was) || (await db.tx.where('account').equals(was).count()) > 0) ? was : undefined
      if (!other) {
        // #72: jawny wybór innego rachunku z karty. Jeśli rachunek z pliku powstał dopiero po wyświetleniu pytania (inna karta),
        // wybór zapadł na nieaktualnym stanie: nie zapisujemy ani tu, ani tam – pytamy jeszcze raz, pokazując aktualne cele.
        if (existed !== undefined && key in seen && pick !== undefined && pick !== key) {
          if (!askedBefore(key) && valid(pick)) { // użytkownik widział, że rachunek z pliku istnieje, i mimo to wskazał inny
            map.set(key, pick); kept.add(key)
            for (const o of await onOwn(key, pick)) if (!distinct.includes(o.id)) skipIds.set(o.as, have.get(key)!.label)
            continue
          }
          e.appeared = { label: have.get(key)!.label, ops: await db.tx.where('account').equals(key).count(), overlap: (await onOwn(key)).map(({ row, id, text }) => ({ row, id, text })) }
          unknown.push(e); continue
        }
        map.set(key, key); continue
      }
      if (pick !== undefined && pick !== key && valid(pick)) { map.set(key, pick); if (pick === other) kept.add(key); continue } // jawnie: dalej na dawny cel
      if (pick === key) { // jawnie: osobno; wiersze zbieżne z dawnym celem tylko po potwierdzeniu
        map.set(key, key); kept.delete(key)
        for (const o of await overlapWith(key, other)) if (!distinct.includes(o.id)) skipIds.set(o.id, have.get(other)?.label ?? other)
        continue
      }
      if (kept.has(key) && valid(other)) { map.set(key, other); continue } // potwierdzone wcześniej na karcie
      const a = have.get(other)
      e.conflict = { key: other, label: a?.label ?? other, archived: a?.archived, ops: await db.tx.where('account').equals(other).count(),
        own: await db.tx.where('account').equals(key).count(), ownLabel: have.get(key)!.label, overlap: await overlapWith(key, other) }
      if (valid(other)) e.suggest = other
      unknown.push(e); continue
    }
    const d = pick ?? was
    if (d === key || valid(d)) { map.set(key, d!); continue }
    // utrata wcześniej przypisanego celu to nie pierwszy import: wymagamy decyzji także wtedy, gdy nie ma innych rachunków ręcznych
    if (was && was !== key && pick === undefined) {
      const a = have.get(was)
      e.lost = { key: was, label: a?.label ?? was, archived: a?.archived, ops: await db.tx.where('account').equals(was).count() }
    }
    unknown.push(e)
  }
  const manual = accounts.filter(a => a.manual && !a.archived)
  if (unknown.length && (manual.length || unknown.some(u => u.lost || u.conflict || u.appeared || u.left?.length))) {
    const snaps = new Map((await db.snapshots.toArray()).map(x => [x.account, x]))
    const targets: ManualTarget[] = []
    // dawny cel sprzecznego przypisania jest do wyboru także wtedy, gdy nie jest rachunkiem ręcznym
    const offer = [...manual, ...unknown.flatMap(u => { const ks = u.conflict ? [u.conflict.key] : (u.left ?? []).map(l => l.key); return ks.filter(k => valid(k) && !manual.some(m => m.key === k)).map(k => have.get(k)!) })]
    for (const a of offer) { const sn = snaps.get(a.key); targets.push({ key: a.key, label: a.label, stateAsOf: sn?.asOf.slice(0, 10), positions: sn?.positions.length ?? 0, hasHistory: (await db.tx.where('account').equals(a.key).count()) > 0 }) }
    const asked = new Set(unknown.map(u => u.key))
    const preview = rows.filter(r => asked.has(r.account)).map(r => ({ ...r.tx, account: r.account, ...(draft.stamp?.source ? { source: draft.stamp.source } : {}) }) as Tx)
    throw new ImportNeedsAccount(file, unknown, targets, Object.fromEntries(unknown.map(u => [u.key, saved[u.key] ?? null])), unknown.filter(u => have.has(u.key)).map(u => u.key), preview)
  }
  for (const e of unknown) {
    // wskazany na karcie rachunek zniknął przed zapisem: nie zapisujemy po cichu na inny
    const pick = decided[e.key]
    if (pick !== undefined && pick !== e.key) throw new Error(`rachunek wskazany dla „${e.broker} ${e.number}” został w międzyczasie usunięty albo zarchiwizowany. Nic nie zapisano – zaimportuj plik ponownie`)
    map.set(e.key, e.key) // nie ma rachunków ręcznych – jak dotąd: nowy rachunek bez pytania
  }
  const moved = [...map].filter(([from, to]) => from !== to)
  const before = new Set(choices.skipped)
  return {
    target: (key: string) => map.get(key) ?? key,
    /** Pary „rachunek z pliku → inny rachunek docelowy” tego importu. */
    moved,
    /** Czy wiersza nie zapisywać: nazwa rachunku, na którym już jest (decyzja z tej karty), 'again' = pominięty wcześniejszą decyzją. */
    skip: (extId: string): string | undefined => (distinct.includes(extId) ? undefined : skipIds.get(extId) ?? (before.has(extId) ? 'again' : undefined)),
    note: moved.length ? ` – dopisano do: ${moved.map(([, to]) => have.get(to)!.label).join(', ')}` : '',
    // jawny wybór „osobny rachunek” po utracie celu albo przy sprzecznym przypisaniu też zapamiętujemy – zastępuje stare przekierowanie
    /**
     * Zapis przypisań – wywoływany W TRANSAKCJI zapisu pliku. Mapa i decyzje są czytane ponownie w tej transakcji i scalane
     * ze zmianami tego importu (#72): niezależne przypisania z równoległych importów zostają oba, a sprzeczne dla tego samego
     * rachunku z pliku przerywają zapis (ImportAliasConflict) – operacje tego pliku nie są wtedy zapisywane.
     */
    remember: async (batch: string) => {
      const cur = await getMeta<AccountAliases>('accountAliases', {})
      const label = (k: string) => have.get(k)?.label ?? k
      const next = { ...cur }
      let changed = false
      for (const [from, to] of map) {
        // #72: rachunek z pliku powstał między podziałem wierszy a tym zapisem (inna karta), a ten import kieruje jego operacje gdzie indziej
        if (from !== to && askedBefore(from)) {
          const born = await db.accounts.get(from)
          if (born) throw new ImportAliasConflict(file, from, born.label, label(to))
        }
        // punkt odniesienia: przypisanie, które użytkownik widział, gdy karta zadała pytanie; bez karty – odczyt z początku tego importu.
        // Inna karta mogła w tym czasie przypisać ten sam rachunek z pliku gdzie indziej – wtedy decyzja zapadła na nieaktualnym stanie.
        const base = from in seen ? seen[from] ?? undefined : saved[from]
        if (cur[from] !== base) {
          // przypisanie tego rachunku zmieniło się po odczycie, na którym oparto podział wierszy
          if ((cur[from] ?? from) !== to) throw new ImportAliasConflict(file, from, label(cur[from] ?? from), label(to))
          continue
        }
        const write = from !== to ? saved[from] !== to : saved[from] !== undefined && saved[from] !== to
        if (write) { next[from] = to; changed = true }
      }
      if (changed) await setMeta('accountAliases', next)
      // #71: powiązanie rachunku z pliku z rachunkiem docelowym – podstawa cofnięcia samego dopisania (src/importLink.ts)
      const links = await getMeta<{ from: string; to: string; at: string; batches: string[]; opening?: boolean }[]>('importLinks', [])
      let linked = false
      for (const [from, to] of moved) {
        const l = links.find(x => x.from === from && x.to === to)
        if (!l) { links.push({ from, to, at: new Date().toISOString(), batches: [batch] }); linked = true }
        else if (!l.batches.includes(batch)) { l.batches.push(batch); linked = true }
      }
      if (linked) await setMeta('importLinks', links)
      // decyzje z karty: do bieżącego stanu dokładamy tylko różnicę wniesioną przez ten import
      const now = { ...noChoices(), ...(await getMeta<Partial<ImportChoices>>('importChoices', {})) }
      const was = new Set(choices.aliasKept)
      const keptNow = new Set(now.aliasKept)
      for (const k of kept) if (!was.has(k)) keptNow.add(k)
      for (const k of was) if (!kept.has(k)) keptNow.delete(k)
      const merged: ImportChoices = { aliasKept: [...keptNow].sort(), skipped: [...new Set([...now.skipped.filter(x => !distinct.includes(x)), ...skipIds.keys()])].sort() }
      if (JSON.stringify(merged) !== JSON.stringify({ aliasKept: [...now.aliasKept].sort(), skipped: [...now.skipped].sort() })) await setMeta('importChoices', { ...now, ...merged })
    },
  }
}
