import { db, getMeta, setMeta } from '../../db'
import { parseCsv, type CsvRow } from '../../core/parsers/csv'
import type { ImportProblem, Tx } from '../../core/types'
import { atomic, hash, ensureAccount, assertNotArchived, recordIssues, issuesNote, openingInTx } from '../store'
import type { BrokerModule, ImportContext } from '../types'
import { csvIds, contentKey, zoneUnsure, zoneShift } from './ids'
import { routeAccounts } from './route'
import { csvInfo } from './info'

/** Ostatni na liście: bierze każdy plik tekstowy, którego nie rozpoznał żaden dom. Inne kolumny niż w szablonie
 *  kończą się błędem UnknownCsvLayout – wtedy aplikacja proponuje ręczne mapowanie (src/mapping). */
export const csv: BrokerModule = {
  info: csvInfo,
  recognize(content) {
    if (content.kind !== 'text') return null
    const { text } = content
    return { label: 'CSV – według szablonu aplikacji', run: ctx => importRows(text, ctx) }
  }
}

async function importRows(text: string, ctx: ImportContext): Promise<string> {
  const { file } = ctx
  const rows = parseCsv(text)
  const batch = hash(text)
  let n = 0, same = 0, warn = 0, skipped = 0, held = 0, opened = 0
  // #71 C: nowy rachunek z pliku może być historią rachunku dodanego ręcznie – pytamy przed zapisem, a odpowiedź pamiętamy
  const route = await routeAccounts(file, rows, ctx.accounts, ctx.distinct, ctx.seen, ctx.existed)
  // #72: plan i zapis w jednej transakcji – błąd w dowolnym miejscu (także przy ostrzeżeniach) nie zostawia części pliku.
  // #2 A: identyczne wiersze w jednym pliku to osobne transakcje (licznik wystąpień), ponowny import nic nie dubluje;
  // klucz obejmuje walutę i prowizję. Stare identyfikatory (bez licznika) przejmujemy, zachowując ręczne poprawki.
  await atomic(async () => {
    const ids = csvIds(rows, route.target)
    const plan = rows.map((r, i) => {
      const { broker, number, signFixed: _fixed, dateDevice: _device, ...rest } = r
      return { i, r, rest, ...ids[i] }
    })
    const known = new Map((await db.tx.where('extId').anyOf(plan.flatMap(p => [p.extId, p.legacy, ...(p.deviceId ? [p.deviceId, p.deviceLegacy!] : [])])).toArray()).map(t => [t.extId!, t]))
    // #52: operacje z plików CSV na tych rachunkach, których żaden wiersz tego pliku nie rozpoznaje po identyfikatorze –
    // kandydaci na „tę samą operację zapisaną z inną godziną” (import na urządzeniu w innej strefie czasowej)
    const targets = [...new Set(plan.map(p => p.account))]
    // Zapisany wpis może odpowiadać najwyżej JEDNEMU wierszowi pliku. Pierwszeństwo ma dokładne dopasowanie (czas polski):
    // wpis rozpoznany dokładnie przez jeden wiersz nie może już „pokryć” innego wiersza przez identyfikator ze strefy urządzenia.
    const claimed = new Set<number>()
    for (const p of plan) { const t = known.get(p.extId) ?? (p.k === 1 ? known.get(p.legacy) : undefined); if (t) claimed.add(t.id!) }
    const loose = new Map<string, Tx[]>()
    // gdy każdy wiersz pliku jest już rozpoznany dokładnie (zwykłe ponowienie), kandydatów nie trzeba czytać
    const exactAll = plan.every(p => known.has(p.extId) || (p.k === 1 && known.has(p.legacy)))
    for (const t of exactAll ? [] : await db.tx.where('account').anyOf(targets).toArray()) {
      // kandydatem jest tylko starszy wpis: zapisany według reguły czasu polskiego ma pewną godzinę, więc inna godzina = inna operacja
      if (!zoneUnsure(t) || claimed.has(t.id!)) continue
      const k = contentKey(t); loose.set(k, [...(loose.get(k) ?? []), t])
    }
    /** Starszy zapisany wpis o tej samej treści i godzinie różnej o wielokrotność kwadransa, najwyżej o 14 godzin. */
    const shifted = (account: string, r: CsvRow): Tx | undefined => (loose.get(contentKey({ ...r, account })) ?? []).find(t => !claimed.has(t.id!) && zoneShift(t, r.date))
    const probs = new Map<string, ImportProblem[]>()
    const fresh: Tx[] = [], perAccount = new Map<string, number>(), migrate: [number, Partial<Tx>][] = []
    // #71: wpis dodany przez jeden plik w ramach dopisania traci znacznik wyłącznego pochodzenia, gdy rozpozna go plik o innej treści
    const unmark = new Set<number>(), passed: typeof plan = []
    const recognised = (t: Tx) => { if (t.linked && t.linked !== batch) unmark.add(t.id!) }
    for (const p of plan) {
      const have = known.get(p.extId)
      if (have) {
        same++
        recognised(have)
        // #71: wiersz dopisany do innego rachunku przed wprowadzeniem cofania powiązań – uzupełniamy pochodzenie przy ponownym imporcie
        if (!have.origin && have.source === 'csv' && p.account !== `${p.r.broker}|${p.r.number}`) migrate.push([have.id!, { origin: `${p.r.broker}|${p.r.number}` }])
        // inny plik = inna nazwa albo inna treść (dwa różne eksporty mogą się tak samo nazywać); starsze wpisy bez skrótu treści porównujemy po nazwie
        if ((!!have.file && have.file !== file.name) || (!!have.batch && have.batch !== batch)) {
          const r = p.r, list = probs.get(p.account) ?? []
          list.push({ where: `wiersz ${p.i + 2}`, date: r.date, symbol: r.symbol, amount: r.amount || undefined, currency: r.currency, level: 'warning',
            // numer wystąpienia w treści: każde powtórzenie ma własny wpis w rejestrze i własną decyzję (#2)
            raw: `${r.date.slice(0, 10)} ${r.type} ${r.symbol ?? ''} ${r.quantity || ''} × ${r.price || ''} ${r.amount || ''} ${r.currency}${p.k > 1 ? ` (wystąpienie ${p.k})` : ''}`.replace(/\s+/g, ' '),
            reason: `taki sam wiersz był już w ${have.file && have.file !== file.name ? `pliku ${have.file}` : 'innym pliku o tej samej nazwie'} – uznany za tę samą transakcję. Jeśli to osobne wykonanie, dodaj je z tej propozycji`,
            proposal: { ...p.rest, source: 'manual', label: 'Dodaj jako osobną transakcję', note: `osobne wykonanie z ${file.name}, wiersz ${p.i + 2}` } })
          probs.set(p.account, list)
        }
        continue
      }
      const old = p.k === 1 ? known.get(p.legacy) : undefined
      if (old) { migrate.push([old.id!, { extId: p.extId, file: old.file ?? file.name }]); recognised(old); same++; continue }
      // #52: wiersz zaimportowany wcześniej na tym urządzeniu według jego strefy – ta sama operacja; zapisany wpis zostaje bez zmian
      // – tylko starszy wpis (bez znacznika czasu polskiego), którego nie rozpoznał dokładnie żaden inny wiersz
      const dev = p.deviceId ? known.get(p.deviceId) ?? (p.k === 1 ? known.get(p.deviceLegacy!) : undefined) : undefined
      if (dev && zoneUnsure(dev) && !claimed.has(dev.id!)) { claimed.add(dev.id!); recognised(dev); same++; continue }
      const twin = shifted(p.account, p.r)
      if (twin) {
        claimed.add(twin.id!)
        recognised(twin)
        // ten sam plik (identyczna treść) wczytany wcześniej w innej strefie: pewne powtórzenie
        if (twin.batch && twin.batch === batch) { same++; continue }
        // inny plik: niepewne – nie zapisujemy drugi raz bez decyzji użytkownika
        skipped++; held++
        const r = p.r, list = probs.get(p.account) ?? []
        list.push({ where: `wiersz ${p.i + 2}`, date: r.date, symbol: r.symbol, amount: r.amount || undefined, currency: r.currency, level: 'warning',
          raw: `${r.date.slice(0, 10)} ${r.type} ${r.symbol ?? ''} ${r.quantity || ''} × ${r.price || ''} ${r.amount || ''} ${r.currency}${p.k > 1 ? ` (wystąpienie ${p.k})` : ''}`.replace(/\s+/g, ' '),
          reason: `taka sama operacja jest już zapisana z inną godziną (${twin.date.slice(0, 16).replace('T', ' ')} UTC${twin.file ? `, plik ${twin.file}` : ''}) – możliwy wcześniejszy import na urządzeniu w innej strefie czasowej. Nie dopisano jej drugi raz, zapisany wpis nie został zmieniony. Jeśli to osobna operacja, dodaj ją z tej propozycji`,
          proposal: { ...p.rest, source: 'manual', label: 'Dodaj jako osobną transakcję', note: `osobna operacja z ${file.name}, wiersz ${p.i + 2}` } })
        probs.set(p.account, list)
        continue
      }
      // #71 B: wiersz już zapisany na rachunku, do którego ten plik był wcześniej dopisywany – bez jawnego potwierdzenia nie zapisujemy go drugi raz
      const skip = route.skip(p.extId)
      if (skip) {
        skipped++
        passed.push(p)
        if (skip !== 'again') {
          const r = p.r, list = probs.get(p.account) ?? []
          list.push({ where: `wiersz ${p.i + 2}`, date: r.date, symbol: r.symbol, amount: r.amount || undefined, currency: r.currency, level: 'warning',
            raw: `${r.date.slice(0, 10)} ${r.type} ${r.symbol ?? ''} ${r.quantity || ''} × ${r.price || ''} ${r.amount || ''} ${r.currency}${p.k > 1 ? ` (wystąpienie ${p.k})` : ''}`.replace(/\s+/g, ' '),
            reason: `taki sam wiersz jest już zapisany na rachunku „${skip}”, do którego ten plik był wcześniej dopisywany – pominięty. Jeśli to osobna operacja, dodaj ją z tej propozycji`,
            proposal: { ...p.rest, source: 'manual', label: 'Dodaj jako osobną transakcję', note: `osobna operacja z ${file.name}, wiersz ${p.i + 2}` } })
          probs.set(p.account, list)
        }
        continue
      }
      const fileKey = `${p.r.broker}|${p.r.number}`
      fresh.push({ ...p.rest, account: p.account, source: 'csv', extId: p.extId, file: file.name, batch, clock: 'pl', ...(p.account !== fileKey ? { origin: fileKey, linked: batch } : {}) } as Tx)
      if (p.r.signFixed !== undefined) { // A01: wpłata/wypłata ze znakiem przeciwnym do typu – zapisana ze znakiem typu, do wglądu w rejestrze
        const r = p.r, list = probs.get(p.account) ?? []
        list.push({ where: `wiersz ${p.i + 2}`, date: r.date, amount: r.amount, currency: r.currency, level: 'warning', extId: p.extId,
          raw: `${r.date.slice(0, 10)} ${r.type} ${r.signFixed} ${r.currency}${p.k > 1 ? ` (wystąpienie ${p.k})` : ''}`,
          reason: `zmieniono znak: ${r.type === 'DEPOSIT' ? 'wpłata' : 'wypłata'} ${r.signFixed} zapisana jako ${r.amount} (znak wynika z typu operacji)` })
        probs.set(p.account, list)
      }
      perAccount.set(p.account, (perAccount.get(p.account) ?? 0) + 1)
    }
    for (const [account, count] of perAccount) await assertNotArchived(account, count)
    // #72: sprawdzenie i ewentualne utworzenie rachunku raz na rachunek z pliku, nie raz na wiersz; przekierowany wiersz trafia na istniejący rachunek
    const own = new Map<string, CsvRow>()
    for (const p of plan) if (p.account === `${p.r.broker}|${p.r.number}` && !own.has(p.account)) own.set(p.account, p.r)
    for (const r of own.values()) await ensureAccount(r.broker, r.number)
    // #71: wiersz pominięty, bo jest zapisany na innym rachunku – tamten wpis też został rozpoznany przez ten plik
    if (passed.length) {
      const keys = new Set(passed.map(p => `${p.r.broker}|${p.r.number}`))
      const marked = (await db.tx.filter(t => !!t.linked && t.linked !== batch && !!t.origin && keys.has(t.origin)).toArray())
      const byId = new Map(marked.map(t => [t.extId!, t]))
      for (const account of new Set(marked.map(t => t.account))) {
        const there = csvIds(rows, k => (keys.has(k) ? account : route.target(k)))
        for (const p of passed) { const t = byId.get(there[p.i].extId); if (t && t.origin === `${p.r.broker}|${p.r.number}`) unmark.add(t.id!) }
      }
    }
    for (const [id, ch] of migrate) await db.tx.update(id, ch)
    for (const id of unmark) await db.tx.where(':id').equals(id).modify(t => { delete t.linked })
    await db.tx.bulkAdd(fresh)
    n = fresh.length
    for (const [account, list] of probs) warn += await recordIssues(file.name, 'CSV', account, list)
    // wybór rachunku docelowego zapisuje się razem z operacjami: błąd zapisu powiązania nie zostawia operacji (#72)
    await route.remember(batch)
    // #72: bilans otwarcia rachunku docelowego i jego oznaczenie przy powiązaniu – w tej samej transakcji co operacje
    const wanted = (ctx.opening ?? []).filter(to => route.moved.some(([, t]) => t === to))
    if (wanted.length) {
      const o = await openingInTx(wanted)
      opened = o.changed
      if (o.made.length) {
        const links = await getMeta<{ from: string; to: string; opening?: boolean }[]>('importLinks', [])
        await setMeta('importLinks', links.map(l => (o.made.includes(l.to) && route.moved.some(([f, t]) => f === l.from && t === l.to) ? { ...l, opening: true } : l)))
      }
    }
  })
  return `CSV: ${n} nowych transakcji (z ${rows.length})${route.note}${same ? `, ${same} już było w aplikacji` : ''}${skipped - held ? `, ${skipped - held} pominięto jako zapisane na innym rachunku` : ''}${held ? `, ${held} wstrzymano jako możliwe powtórzenie z inną godziną` : ''}${issuesNote(warn)}${opened ? '; pozostałe pozycje ręcznego stanu uzupełniono bilansem otwarcia' : ''}`
}
