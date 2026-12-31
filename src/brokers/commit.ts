/**
 * Wspólny zapis importu – jedyne miejsce, które dla pliku dowolnego domu ustala rachunek, zadaje pytania, sprawdza zgody
 * i zapisuje szkic w jednej transakcji albo wcale (#8, #72). Moduły domów oddają tylko szkic (`Draft`) i nie sięgają do bazy.
 * Kod nie rozróżnia domów po nazwie: cechy szczególne opisuje szkic.
 */
import { ensureCostBasis } from '../costBasis'
import { PART_MARK, SPLITS_KEY, paperNames, type SymbolSplits } from '../core/symbolSplit'
import { db, getMeta, setMeta } from '../db'
import type { ImportProblem, Tx } from '../core/types'
import { ownIsin, atomic, ensureAccount, assertNotArchived, recordIssues, saveSnapshot, putPrice, openingInTx } from './store'
import { hash } from './hash'
import { watch, record, amend, nextId, type Watch } from './journal'
import { observations } from '../core/instruments'
import { ImportNeedsAccount, ImportNeedsOverlap, type AccountAliases, type ManualTarget, type OverlapRow } from './account'
import { routeAccounts, type ImportChoices } from './route'
import { contentKey, zoneUnsure, zoneShift, fromOwnFile, fromHouseFile, sameContent } from './match'
import type { CheckState, DeferredCheck, Draft, DraftAccount, DraftRow, ImportBatchLike, ImportContext, Outcome } from './types'

const keyOf = (a: DraftAccount) => `${a.broker}|${a.number}`

/** Przypisanie rachunków z pliku do rachunków docelowych, ustalone przed zapisem i sprawdzane ponownie w transakcji. */
interface Routing {
  target(key: string): string
  moved: [string, string][]
  skip(extId: string): string | undefined
  note: string
  /** W transakcji zapisu: czy stan, na którym oparto przypisanie, nadal obowiązuje. */
  verify?(): Promise<void>
  remember(batch: string): Promise<void>
}
const ownAccount: Routing = { target: k => k, moved: [], skip: () => undefined, note: '', remember: async () => {} }

/** Plik bez numeru rachunku: rachunek wskazuje użytkownik, chyba że te same operacje są już zapisane. */
async function routeNoNumber(file: File, draft: Draft, hint: { label: string; net: Record<string, number> }, decided: AccountAliases = {}): Promise<Routing> {
  const fa = draft.accounts[0], fileKey = keyOf(fa)
  const ids = draft.ids(k => k).map(x => x.extId)
  const owners = async () => [...new Set((await db.tx.where('extId').anyOf(ids).toArray()).map(t => t.account))]
  const own = await owners()
  if (own.length > 1) throw new Error('zlecenia z tego pliku są już zapisane na więcej niż jednym rachunku – usuń błędnie dopisane operacje i zaimportuj plik ponownie')
  // #265: odpowiedź użytkownika sprzeczna z rachunkiem, na którym te zlecenia już są (zapisane po wyświetleniu pytania) – nic nie zapisujemy
  const chosen = decided[fileKey]
  if (chosen && own.length && own[0] !== chosen) {
    const name = async (k: string) => (await db.accounts.get(k))?.label
    throw new Error(`zlecenia z tego pliku są już zapisane na rachunku „${await name(own[0]!) ?? own[0]}”, a wybrano ${chosen === fileKey ? 'nowy, osobny rachunek' : `rachunek „${await name(chosen) ?? chosen}”`}. Nic nie zapisano – zaimportuj plik ponownie`)
  }
  const accounts = (await db.accounts.toArray()).filter(a => a.broker === fa.broker && !a.archived)
  let account: string | undefined = own[0] ?? decided[fileKey]
  if (account && account !== fileKey && !accounts.some(a => a.key === account) && !own.length) account = undefined
  if (!account) {
    const snaps = new Map((await db.snapshots.toArray()).map(x => [x.account, x]))
    const targets: ManualTarget[] = []
    // plik pasuje do rachunku, gdy każdy walor, który po operacjach z pliku powinien zostać, jest w ostatnim stanie w tej samej liczbie
    const left = Object.entries(hint.net).filter(([, q]) => Math.abs(q) > 1e-9)
    const fits: string[] = []
    for (const a of accounts) {
      const sn = snaps.get(a.key)
      targets.push({ key: a.key, label: a.label, stateAsOf: sn?.asOf.slice(0, 10), positions: sn?.positions.length ?? 0, hasHistory: (await db.tx.where('account').equals(a.key).count()) > 0 })
      if (sn && left.length && left.every(([s, q]) => Math.abs(sn.positions.filter(p => p.symbol === s).reduce((x, p) => x + p.quantity, 0) - q) < 1e-6)) fits.push(a.key)
    }
    // Bez żadnego rachunku tego domu też pytamy: nowy rachunek bez numeru powstaje tylko po jawnej decyzji.
    throw new ImportNeedsAccount(file, [{ key: fileKey, broker: fa.broker, number: hint.label, rows: draft.rows.length, symbols: Object.keys(hint.net), noNumber: true,
      suggest: fits.length === 1 ? fits[0] : undefined, ...(accounts.length ? {} : { noTarget: true }) }], targets)
  }
  const to = account
  return { ...ownAccount, target: () => to, moved: to === fileKey ? [] : [[fileKey, to]],
    verify: async () => {
      const now = await owners()
      if (now.some(a => a !== to)) throw new Error('operacje z tego pliku zostały w międzyczasie zapisane na innym rachunku. Nic nie zapisano – zaimportuj plik ponownie')
      if (to !== fileKey && !(await db.accounts.get(to))) throw new Error('rachunek wskazany dla tego pliku został w międzyczasie usunięty. Nic nie zapisano – zaimportuj plik ponownie')
    } }
}

const rowRaw = ({ tx: r }: DraftRow, k: number) => `${r.date.slice(0, 10)} ${r.type} ${r.symbol ?? ''} ${r.quantity || ''} × ${r.price || ''} ${r.amount || ''} ${r.currency}${k > 1 ? ` (wystąpienie ${k})` : ''}`.replace(/\s+/g, ' ')
const rowLine = ({ tx: r }: DraftRow) => `${r.date.slice(0, 10)} ${r.type} ${r.symbol ?? ''} ${r.quantity || ''} ${r.quantity ? '× ' + r.price : ''} ${r.amount || ''} ${r.currency}`.replace(/\s+/g, ' ').trim()

/** Zapisuje szkic pliku. Zwraca komunikat dla użytkownika; pytanie do użytkownika jest wyjątkiem i niczego nie zmienia. */
export async function commit(draft: Draft, ctx: ImportContext, filePrint = draft.print ?? ''): Promise<string> {
  if (draft.nothing !== undefined) return draft.nothing
  const { file } = ctx
  const rows = draft.rows, content = draft.idsFrom === 'content', batch = draft.print ?? ''
  // plik bez żadnego wiersza nie wskazuje rachunku: nie ma wtedy raportu, kontroli ani zastąpienia
  const mainKey = draft.accounts.length ? keyOf(draft.accounts[0]) : ''
  const route: Routing = draft.routing === 'file' ? ownAccount
    : draft.routing === 'ask' ? await routeAccounts(file, draft, ctx.accounts, ctx.distinct, ctx.seen, ctx.existed)
    : await routeNoNumber(file, draft, draft.routing.noNumber, ctx.accounts)
  const main = route.target(mainKey)
  const out: Outcome = { added: 0, same: 0, skipped: 0, held: 0, issues: 0, account: main, label: main, note: route.note, opened: 0, state: { tx: [], batch: !!ctx.batch } }
  let overlapSkipped = 0, journal: Watch | undefined, jid = ''
  await atomic(async () => {
    await route.verify?.()
    // #295: symbol z pliku równy oznaczeniu wydzielonego waloru zlałby dwa papiery w jeden – zatrzymujemy przed zapisem
    const marked = [...rows.map(r => r.tx.symbol), ...(draft.snapshot?.positions ?? []).map(p => p.symbol), ...(draft.prices ?? []).map(p => p.symbol)].filter((s): s is string => !!s && s.includes(PART_MARK))
    if (marked.length) {
      const parts = new Map(paperNames(await getMeta<SymbolSplits>(SPLITS_KEY, {})))
      const hit = marked.find(s => parts.has(s))
      if (hit) throw new Error(`Plik zawiera symbol ${hit}, taki sam jak wewnętrzne oznaczenie waloru „${parts.get(hit)}” z rozdziału. Nic nie zapisano. Cofnij ten rozdział (Więcej → Ceny), wczytaj plik i rozdziel walory od nowa.`)
    }
    // #301: koszt bez zapisanego składu dostaje go, zanim ten import zmieni raport
    await ensureCostBasis()
    // dziennik importów: od tej chwili każdy zapis tej transakcji jest notowany ze stanem sprzed zmiany
    jid = await nextId()
    journal = watch()
    const recognised: number[] = []
    // Zastąpienie zapisanej historii: ocena i zgoda na stanie bazy z chwili zapisu (#8, #50).
    if (draft.replace && main) {
      const old = (await db.tx.where('account').equals(main).toArray()).filter(t => draft.replace!.old(t)).sort((x, y) => x.id! - y.id!)
      const rawRows = await db.raw.where('account').equals(main).toArray()
      const a = draft.replace.assess(old, rawRows, ctx.force, await getMeta<Record<string, unknown>>('txEdits', {}))
      if ('ask' in a) throw a.ask
      await db.tx.bulkDelete(old.map(t => t.id!))
      await db.raw.where('account').equals(main).delete()
      out.replaced = { removed: old.length, raw: rawRows.length, ...a }
    }
    const ids = draft.ids(route.target)
    const plan = rows.map((r, i) => ({ i, r, ...ids[i], k: ids[i].k ?? 1, account: route.target(r.account), line: r.line ?? i + 1 }))
    const stored = await db.tx.where('extId').anyOf(plan.flatMap(p => [p.extId, p.legacy, p.deviceId, p.deviceLegacy].filter((x): x is string => !!x))).toArray()
    // identyfikator ze skrótu treści zawiera rachunek; identyfikator domu rozpoznaje operację tylko na rachunku docelowym
    const known = new Map(stored.map(t => [content ? t.extId! : `${t.account}\n${t.extId}`, t]))
    const find = (p: { account: string }, id: string | undefined) => (id ? known.get(content ? id : `${p.account}\n${id}`) : undefined)
    // #52: zapisane operacje z plików tekstowych na tych rachunkach, których żaden wiersz tego pliku nie rozpoznaje po identyfikatorze –
    // kandydaci na „tę samą operację zapisaną z inną godziną” (import na urządzeniu w innej strefie czasowej)
    const targets = [...new Set(plan.map(p => p.account))]
    // Zapisany wpis może odpowiadać najwyżej JEDNEMU wierszowi pliku. Pierwszeństwo ma dokładne dopasowanie (czas polski):
    // wpis rozpoznany dokładnie przez jeden wiersz nie może już „pokryć” innego wiersza przez identyfikator ze strefy urządzenia.
    const claimed = new Set<number>()
    // identyfikator domu jest unikalny w całej bazie: operacja przeniesiona ręcznie na inny rachunek to nadal ta sama operacja
    const elsewhere = new Map(content ? [] : stored.map(t => [t.extId!, t]))
    const byOwnId = (p: (typeof plan)[number]) => find(p, p.extId) ?? elsewhere.get(p.extId)
    const exact = (p: (typeof plan)[number]) => byOwnId(p) ?? (p.k === 1 ? find(p, p.legacy) : undefined)
    for (const p of plan) { const t = exact(p); if (t) claimed.add(t.id!) }
    const loose = new Map<string, Tx[]>()
    // gdy każdy wiersz pliku jest już rozpoznany dokładnie (zwykłe ponowienie), kandydatów nie trzeba czytać
    const exactAll = plan.every(p => !!exact(p))
    const onTargets = exactAll ? [] : await db.tx.where('account').anyOf(targets).toArray()
    if (content) for (const t of onTargets) {
      // kandydatem jest tylko starszy wpis: zapisany według reguły czasu polskiego ma pewną godzinę, więc inna godzina = inna operacja
      if (!zoneUnsure(t) || claimed.has(t.id!)) continue
      const k = contentKey(t); loose.set(k, [...(loose.get(k) ?? []), t])
    }
    /** Starszy zapisany wpis o tej samej treści i godzinie różnej o wielokrotność kwadransa, najwyżej o 14 godzin. */
    const shifted = (account: string, r: DraftRow): Tx | undefined => (loose.get(contentKey({ ...r.tx, account })) ?? []).find(t => !claimed.has(t.id!) && zoneShift(t, r.tx.date))
    // Dom dodany modułem po imporcie tych samych operacji z pliku według własnego mapowania: inne identyfikatory, ta sama treść.
    // Każdy zapisany wpis odpowiada najwyżej jednemu wierszowi (dopasowanie 1:1); pytamy przed zapisem, zbieżne domyślnie pomijamy.
    const choices = await getMeta<Partial<ImportChoices>>('importChoices', {})
    const passedBefore = new Set(choices.passed ?? [])
    // plik domu szuka zbieżnych wśród operacji z CSV, a CSV – wśród operacji z plików domów (z tą samą regułą 1:1)
    const own = onTargets.filter(content ? fromHouseFile : fromOwnFile)
    const taken = new Set<number>(), overlap = new Map<number, Tx>()
    const match = (p: (typeof plan)[number]) => { const t = own.find(x => !taken.has(x.id!) && x.account === p.account && sameContent(x, p.r.tx)); if (t) taken.add(t.id!); return t }
    // Wcześniejsze pominięcie obowiązuje tylko, dopóki zbieżny wpis nadal jest na rachunku: wiersz pominięty wcześniej najpierw
    // zajmuje swój wpis (1:1), a gdy wpisu już nie ma (usunięty, cofnięty import), wiersz jest zwykłą nową operacją.
    const stillPassed = new Map<number, Tx>(), passedGone: string[] = []
    // najpierw rozpoznanie po identyfikatorze i przesuniętej godzinie; wiersz pomijany wcześniejszą decyzją o rachunku też nie pyta
    const otherwise = (p: (typeof plan)[number]) => !!exact(p) || (content && (!!find(p, p.deviceId) || !!find(p, p.deviceLegacy) || !!shifted(p.account, p.r) || !!route.skip(p.extId)))
    for (const p of plan) if (!otherwise(p) && passedBefore.has(p.extId)) { const t = match(p); if (t) stillPassed.set(p.i, t); else passedGone.push(p.extId) }
    for (const p of plan) {
      if (otherwise(p) || passedBefore.has(p.extId)) continue
      const t = match(p)
      if (t) overlap.set(p.i, t)
    }
    // #268: odpowiedź sprawdzamy także wtedy, gdy zbieżnych już nie ma – dotyczyła innego stanu danych
    if (ctx.overlap && !overlap.size) throw new Error('dane zmieniły się od wyświetlenia pytania o zbieżne operacje – żadnej już nie ma. Nic nie zapisano – zaimportuj plik jeszcze raz (tym razem bez pytania)')
    if (overlap.size) {
      const names = new Map((await db.accounts.toArray()).map(a => [a.key, a.label]))
      const list: OverlapRow[] = [...overlap].map(([i, t]) => ({ row: plan[i].line, id: plan[i].extId, text: rowLine(rows[i]), stored: `${t.date.slice(0, 10)}${t.file ? `, plik ${t.file}` : ''}`,
        ...(content ? { account: names.get(plan[i].account) ?? plan[i].account } : {}) }))
      const print = hash([...overlap].map(([i, t]) => `${plan[i].extId}\n${t.id}\n${t.extId}`).join('\n'))
      // odpowiedź dotyczy dokładnie pokazanej listy: zmiana danych od wyświetlenia pytania wstrzymuje zapis
      if (ctx.overlap?.print !== print) {
        const { file: _f, batch: _b, overlap: _o, ...answers } = ctx
        const where = content ? [...new Set(list.map(o => o.account!))].join('”, „') : names.get(main) ?? main
        throw new ImportNeedsOverlap(file, main, where, list, print, answers, content)
      }
    }
    const apart = new Set(ctx.overlap?.distinct ?? [])
    const probs = new Map<string, ImportProblem[]>()
    const note = (account: string, p: ImportProblem) => { probs.set(account, [...(probs.get(account) ?? []), p]); return p }
    const skipNotes = new Map<number, ImportProblem>()
    const proposal = (p: (typeof plan)[number], what: string) => ({ ...p.r.tx, source: 'manual' as const, label: 'Dodaj jako osobną transakcję', note: `${what} z ${file.name}, wiersz ${p.line}` })
    const warning = (p: (typeof plan)[number], reason: string, what = 'osobna operacja', stored?: Tx): ImportProblem => ({ ...(stored?.imports?.length ? { about: stored.imports } : {}), where: `wiersz ${p.line}`, date: p.r.tx.date, symbol: p.r.tx.symbol, amount: p.r.tx.amount || undefined, currency: p.r.tx.currency, level: 'warning',
      // numer wystąpienia w treści: każde powtórzenie ma własny wpis w rejestrze i własną decyzję (#2)
      raw: rowRaw(p.r, p.k), reason, proposal: proposal(p, what) })
    const fresh: Tx[] = [], perAccount = new Map<string, number>(), migrate: [number, Partial<Tx>][] = [], passedNow: string[] = []
    // #71: wpis dodany przez jeden plik w ramach dopisania traci znacznik wyłącznego pochodzenia, gdy rozpozna go plik o innej treści
    const unmark = new Set<number>(), passed: typeof plan = []
    const seen = (t: Tx) => { recognised.push(t.id!); if (t.linked && t.linked !== batch) unmark.add(t.id!) }
    for (const p of plan) {
      const have = byOwnId(p)
      if (have) {
        out.same++; recognised.push(have.id!)
        if (!content) continue
        if (have.linked && have.linked !== batch) unmark.add(have.id!)
        // #71: wiersz dopisany do innego rachunku przed wprowadzeniem cofania powiązań – uzupełniamy pochodzenie przy ponownym imporcie
        if (!have.origin && have.source === 'csv' && p.account !== p.r.account) migrate.push([have.id!, { origin: p.r.account }])
        // inny plik = inna nazwa albo inna treść (dwa różne eksporty mogą się tak samo nazywać); starsze wpisy bez skrótu treści porównujemy po nazwie
        if ((!!have.file && have.file !== file.name) || (!!have.batch && have.batch !== batch))
          note(p.account, warning(p, `taki sam wiersz był już w ${have.file && have.file !== file.name ? `pliku ${have.file}` : 'innym pliku o tej samej nazwie'} – uznany za tę samą transakcję. Jeśli to osobne wykonanie, dodaj je z tej propozycji`, 'osobne wykonanie', have))
        continue
      }
      const old = p.k === 1 ? find(p, p.legacy) : undefined
      if (old) { migrate.push([old.id!, { extId: p.extId, file: old.file ?? file.name }]); seen(old); out.same++; continue }
      // #52: wiersz zaimportowany wcześniej na tym urządzeniu według jego strefy – ta sama operacja; zapisany wpis zostaje bez zmian
      // – tylko starszy wpis (bez znacznika czasu polskiego), którego nie rozpoznał dokładnie żaden inny wiersz
      const dev = find(p, p.deviceId) ?? (p.k === 1 ? find(p, p.deviceLegacy) : undefined)
      if (dev && zoneUnsure(dev) && !claimed.has(dev.id!)) { claimed.add(dev.id!); seen(dev); out.same++; continue }
      const twin = content ? shifted(p.account, p.r) : undefined
      if (twin) {
        claimed.add(twin.id!)
        seen(twin)
        // ten sam plik (identyczna treść) wczytany wcześniej w innej strefie: pewne powtórzenie
        if (twin.batch && twin.batch === batch) { out.same++; continue }
        // inny plik: niepewne – nie zapisujemy drugi raz bez decyzji użytkownika
        out.skipped++; out.held++
        note(p.account, warning(p, `taka sama operacja jest już zapisana z inną godziną (${twin.date.slice(0, 16).replace('T', ' ')} UTC${twin.file ? `, plik ${twin.file}` : ''}) – możliwy wcześniejszy import na urządzeniu w innej strefie czasowej. Nie dopisano jej drugi raz, zapisany wpis nie został zmieniony. Jeśli to osobna operacja, dodaj ją z tej propozycji`, undefined, twin))
        continue
      }
      // zbieżny z operacją z pliku według własnego mapowania: pominięty wcześniejszą decyzją z karty
      // pominięty wiersz też jest w tym pliku: cofnięcie importu, który dodał operację, nie może jej skasować
      const known0 = stillPassed.get(p.i)
      if (known0) { recognised.push(known0.id!); overlapSkipped++; continue }
      // #71 B: wiersz już zapisany na rachunku, do którego ten plik był wcześniej dopisywany – bez jawnego potwierdzenia nie zapisujemy go drugi raz
      const skip = route.skip(p.extId)
      if (skip) {
        out.skipped++
        passed.push(p)
        if (skip !== 'again') skipNotes.set(p.i, note(p.account, warning(p, `taki sam wiersz jest już zapisany na rachunku „${skip}”, do którego ten plik był wcześniej dopisywany – pominięty. Jeśli to osobna operacja, dodaj ją z tej propozycji`)))
        continue
      }
      const twinOwn = overlap.get(p.i)
      if (twinOwn && !apart.has(p.extId)) {
        overlapSkipped++; passedNow.push(p.extId); recognised.push(twinOwn.id!)
        // #269: dwa zlecenia o tej samej treści, ale różnych identyfikatorach domu, to dwie sprawy
        note(p.account, { ...(content ? {} : { opId: p.extId }), ...warning(p, `taka sama operacja jest już zapisana ${content ? 'z pliku domu' : 'z pliku CSV'}${twinOwn.file ? ` (${twinOwn.file})` : ''} – pominięta. Jeśli to osobna operacja, dodaj ją z tej propozycji`, undefined, twinOwn) })
        continue
      }
      const redirected = draft.routing === 'ask' && p.account !== p.r.account
      fresh.push({ ...p.r.tx, account: p.account, ...draft.stamp, extId: p.extId, imports: [jid], ...(redirected ? { origin: p.r.account, ...(batch ? { linked: batch } : {}) } : {}) } as Tx)
      const remark = typeof p.r.whenAdded === 'function' ? p.r.whenAdded(onTargets.filter(t => t.account === p.account)) : p.r.whenAdded
      if (remark) note(p.account, { ...remark, extId: p.extId, raw: remark.raw + (p.k > 1 ? ` (wystąpienie ${p.k})` : '') })
      perAccount.set(p.account, (perAccount.get(p.account) ?? 0) + 1)
    }
    // #73: rachunek w archiwum nie przyjmuje nowych operacji
    for (const [account, count] of perAccount) await assertNotArchived(account, count)
    // #72: rachunek z pliku powstaje w tej samej transakcji; operacje przekierowane trafiają na istniejący rachunek
    for (const a of draft.accounts) if (route.target(keyOf(a)) === keyOf(a)) {
      await ensureAccount(a.broker, a.number, a.wrapper ?? 'Zwykły')
      if (a.label) { const row = await db.accounts.get(keyOf(a)); if (row && row.label.startsWith(`${a.broker} …`)) await db.accounts.update(row.key, { label: a.label }) }
    }
    // #71: wiersz pominięty, bo jest zapisany na innym rachunku – tamten wpis też został rozpoznany przez ten plik
    if (passed.length) {
      const keys = new Set(passed.map(p => p.r.account))
      const marked = (await db.tx.filter(t => !!t.linked && t.linked !== batch && !!t.origin && keys.has(t.origin)).toArray())
      const byId = new Map(marked.map(t => [t.extId!, t]))
      for (const account of new Set(marked.map(t => t.account))) {
        const there = draft.ids(k => (keys.has(k) ? account : route.target(k)))
        for (const p of passed) { const t = byId.get(there[p.i].extId); if (t && t.origin === p.r.account) unmark.add(t.id!) }
      }
    }
    // wiersz pominięty, bo jest zapisany na innym rachunku: tamta operacja też jest potwierdzona przez ten plik
    if (passed.length) {
      const keys = new Set(passed.map(p => p.r.account)), found = new Set<number>()
      for (const { key: account } of await db.accounts.toArray()) {
        const there = draft.ids(k => (keys.has(k) ? account : route.target(k)))
        for (const p of passed) {
          if (found.has(p.i) || account === p.account) continue
          const t = await db.tx.where('extId').anyOf([there[p.i].extId, p.k === 1 ? there[p.i].legacy : undefined].filter((x): x is string => !!x)).filter(x => x.account === account).first()
          if (t) { found.add(p.i); recognised.push(t.id!); const n = skipNotes.get(p.i); if (n && t.imports?.length) n.about = t.imports }
        }
      }
    }
    for (const [id, ch] of migrate) await db.tx.update(id, ch)
    for (const id of unmark) await db.tx.where(':id').equals(id).modify(t => { delete t.linked })
    await db.tx.bulkAdd(fresh)
    out.added = fresh.length
    out.skipped += overlapSkipped
    if (draft.after && main) for (const u of draft.after(await db.tx.where('account').equals(main).toArray())) await db.tx.update(u.id, u.changes)
    // Ustawienia, raport, ceny, wyceny i rejestr różnic zapisują się w tej samej transakcji co operacje (#8): wyjątek w którymkolwiek
    // kroku wycofuje wszystko, także usunięcie starej historii.
    for (const [k, v] of Object.entries(draft.meta ?? {})) await setMeta(k, v)
    // spis walorów: fakty z treści pliku – zebrane przed zapisem raportu, który dopisuje do niego ISIN z poprzedniego
    const facts = observations(rows.map(r => ({ broker: r.account.split('|')[0]!, tx: { ...r.tx, ...draft.stamp } })), main ? draft.snapshot : undefined)
    // koszty z samego pliku – zanim zapis uzupełni je z innego raportu
    const costs = main ? (draft.snapshot?.positions ?? []).filter(p => p.cost !== null && !p.costCarried).map(p => [p.symbol, p.quantity, p.cost!, ownIsin(p)] as [string, number, number, string]) : []
    // wiersze bez kosztu też: przy cofaniu pokazują, że raport miał drugą partię tego papieru (#309)
    const bare = main && draft.snapshot ? draft.snapshot.positions.filter(p => p.cost === null).map(p => [p.symbol, p.quantity, ownIsin(p)] as [string, number, string]) : undefined
    const shadow = draft.snapshot && main ? await saveSnapshot(draft.snapshot.account === main ? draft.snapshot : { ...draft.snapshot, account: main }, filePrint || jid) : []
    for (const p of draft.prices ?? []) shadow.push(...await putPrice(p.symbol, p.price, p.currency, p.asOf, p.source))
    if (draft.valuations?.length && main) await db.valuations.bulkPut(draft.valuations.map(d => ({ ...d, account: main })))
    if (main) out.state = await stateOf(main, !!draft.check?.needsTx, !!ctx.batch)
    out.check = draft.check?.run(out.state)
    // Rejestr: uwagi do wierszy na ich rachunkach; problemy pliku i różnice z raportem na rachunku głównym.
    if (main && (draft.problems || out.check) && !probs.has(main)) probs.set(main, [])
    for (const [account, list] of probs) {
      const mine = account === main
      const all = [...list, ...(mine ? [...(draft.problems?.rows ?? []), ...(out.check?.problems ?? [])] : [])].map(p => ({ ...p, by: jid }))
      out.issues += await recordIssues(file.name, draft.broker, account, all, mine && out.check?.scope ? { account, ...out.check.scope } : undefined, mine ? draft.problems?.cover ?? null : null, mine ? draft.problems?.kind : undefined)
    }
    if (passedNow.length || passedGone.length) {
      const now = await getMeta<Partial<ImportChoices>>('importChoices', {})
      const gone = new Set(passedGone)
      await setMeta('importChoices', { ...now, aliasKept: now.aliasKept ?? [], skipped: now.skipped ?? [], passed: [...new Set([...(now.passed ?? []).filter(x => !gone.has(x)), ...passedNow])].sort() })
    }
    // wybór rachunku docelowego zapisuje się razem z operacjami: błąd zapisu powiązania nie zostawia operacji (#72)
    await route.remember(batch)
    // #72: bilans otwarcia rachunku docelowego i jego oznaczenie przy powiązaniu – w tej samej transakcji co operacje
    const wanted = (ctx.opening ?? []).filter(to => route.moved.some(([, t]) => t === to))
    if (wanted.length) {
      const o = await openingInTx(wanted)
      out.opened = o.changed
      const links = await getMeta<{ from: string; to: string; opening?: boolean }[]>('importLinks', [])
      const mark = (l: { from: string; to: string }) => o.made.includes(l.to) && route.moved.some(([f, t]) => f === l.from && t === l.to)
      if (links.some(mark)) await setMeta('importLinks', links.map(l => (mark(l) ? { ...l, opening: true } : l)))
    }
    if (main && draft.routing !== 'file' && draft.routing !== 'ask') out.label = (await db.accounts.get(main))?.label ?? main
    await record(journal, { id: jid, file: file.name, print: filePrint, broker: draft.broker, accounts: [...new Set(draft.accounts.map(a => route.target(keyOf(a))))], same: out.same, recognised, facts, shadow, costs, bare, ...(draft.snapshot && main ? { report: [main, draft.snapshot.asOf] as [string, string] } : {}),
      ...(out.replaced && (out.replaced.removed || out.replaced.raw) ? { noUndo: 'import zastąpił wcześniejszą historię rachunku – nie da się jej bezpiecznie przywrócić' } : {}) })
  }).finally(() => journal?.stop())
  const later = draft.check?.deferred
  if (later && ctx.batch && (!later.when || later.when(out.state))) ctx.batch.defer(main, file.name, later, jid)
  return draft.message(out) + (overlapSkipped ? `; ${overlapSkipped} pominięto jako zapisane wcześniej ${content ? 'z pliku domu maklerskiego' : 'z pliku CSV'}` : '')
}

async function stateOf(account: string, withTx: boolean, batch: boolean): Promise<CheckState> {
  return { snapshot: await db.snapshots.get(account), tx: withTx ? await db.tx.where('account').equals(account).toArray() : [], batch }
}

/**
 * Paczka kilku plików: kontrola z raportem w trakcie paczki porównywałaby raport z niepełną historią (kolejność lat),
 * więc rachunki z historią sprawdzamy raz, na końcu – także gdy paczka została przerwana.
 */
export class ImportBatch implements ImportBatchLike {
  /** Dom → rachunek → odłożone kontrole według kolejności prób. */
  private checks = new Map<string, Map<string, Map<number, { file: string; check: DeferredCheck; jid?: string }>>>()
  defer(account: string, file: string, check: DeferredCheck, jid?: string) {
    const per = this.checks.get(check.name) ?? new Map<string, Map<number, { file: string; check: DeferredCheck; jid?: string }>>()
    this.checks.set(check.name, per)
    const tries = per.get(account) ?? new Map<number, { file: string; check: DeferredCheck; jid?: string }>()
    per.set(account, tries)
    const cur = tries.get(check.order)
    // z plików o zakresie dat zostaje ten o najpóźniejszym końcu; bez zakresu – ostatnio wczytany
    if (!cur || check.until === undefined || cur.check.until === undefined || check.until > cur.check.until) tries.set(check.order, { file, check, jid })
  }
  /** Także gdy paczka została przerwana. Błąd kontroli jednego domu nie zatrzymuje pozostałych. */
  async finish(): Promise<string[]> {
    const out: string[] = []
    for (const [name, per] of this.checks) {
      try {
        const lines: string[] = []
        // rachunki w kolejności pierwszej możliwej próby – wynik nie zależy od kolejności plików w paczce
        const first = (tries: Map<number, unknown>) => Math.min(...tries.keys())
        for (const [account, tries] of [...per].sort((a, b) => first(a[1]) - first(b[1]))) {
          const line = await atomic(async () => {
            const state = await stateOf(account, true, false)
            for (const [, { file, check, jid }] of [...tries].sort((a, b) => a[0] - b[0])) {
              const res = check.run(state)
              if (!res) continue
              // sprawy z tej kontroli należą do importu pliku, z którego pochodzi – cofnięcie importu je zabiera
              const w = watch()
              try {
                const n = await recordIssues(file, name, account, jid ? res.problems.map(p => ({ ...p, by: jid })) : res.problems, res.scope ? { account, ...res.scope } : undefined)
                if (jid) await amend(w, jid)
                return check.line(account, state, res, n)
              } finally { w.stop() }
            }
            return ''
          })
          if (line) lines.push(line)
        }
        out.push(...lines)
      }
      catch { out.push(`⚠ ${name}: nie udało się sprawdzić zgodności historii z raportem – wczytaj historię transakcji jeszcze raz.`) }
    }
    this.checks.clear()
    return out
  }
}
