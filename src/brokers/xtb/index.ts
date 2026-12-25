import { db, setMeta } from '../../db'
import { learnAliases } from '../../core/parsers/columns'
import { spinOffProposal } from '../../core/issues'
import { coverOf } from '../../core/issueClose'
import type { ImportProblem } from '../../core/types'
import { atomic, hash, ensureAccount, assertNotArchived, recordIssues, issuesNote, saveSnapshot, putPrice } from '../store'
import type { BrokerModule, FileContent, ImportContext } from '../types'
import { parseXtbLedger, reconcileXtb, resolveXtb, xtbReplaceRisk, xtbWrapper, XTB_CASH, XTB_OPEN } from './ledger'
import { ImportNeedsDecision, ImportNeedsMapping, sameScope, sameConsent, type ReplaceConsent } from './decisions'
import { xtbInfo } from './info'

type Workbook = Extract<FileContent, { kind: 'sheets' }>

/** Każdy plik Excel trafia tutaj: gdy układu nie rozpoznamy, pytamy o format i kolumny. */
export const xtb: BrokerModule = {
  info: xtbInfo,
  recognize(content) {
    if (content.kind !== 'sheets') return null
    return { get label() { return describe(content) }, run: ctx => importWorkbook(content, ctx) }
  }
}

function describe({ sheets, fileName, aliases }: Workbook) {
  const r = resolveXtb(sheets, fileName, aliases)
  if ('layout' in r) return `XTB – historia rachunku ${xtbWrapper(sheets, r.layout.cash, fileName) ?? r.layout.currency} (${r.layout.number})`
  return r.need.recognized ? 'XTB – inny układ kolumn: przy imporcie poproszę o potwierdzenie kolumn' : 'Excel – nie rozpoznałem formatu: przy imporcie zapytam, co to za plik'
}

/** Zapis wiersza niezależny od kolejności pól. */
const stable = (v: unknown): string => v && typeof v === 'object' && !Array.isArray(v)
  ? `{${Object.keys(v).sort().map(k => `${k}:${stable((v as any)[k])}`).join(',')}}` : Array.isArray(v) ? `[${v.map(stable).join(',')}]` : JSON.stringify(v) ?? 'undefined'
async function importWorkbook({ sheets, aliases }: Workbook, ctx: ImportContext): Promise<string> {
  const { file } = ctx
  const res = resolveXtb(sheets, file.name, aliases, ctx.layout)
  if ('need' in res) throw new ImportNeedsMapping(file, sheets, res.need)
  const l = parseXtbLedger(sheets, file.name, res.layout)
  const prefix = `xtb:${l.number}:`
  const accountKey = `XTB|${l.number}`
  const label = `XTB ${l.wrapper ?? l.currency} (${l.number})`
  const r = reconcileXtb(l)
  const account = accountKey
  let added = 0, removed = 0, rawCount = 0, forced = false, regrouped = 0
  // Ocena ryzyka i zapis w JEDNEJ transakcji: zgoda użytkownika jest sprawdzana względem stanu bazy w chwili zapisu (#8, #50).
  // Rachunek powstaje w tej samej transakcji – przerwany import nie zostawia pustego rachunku.
  let n = 0, superseded: string | null = null
  await atomic(async () => {
    const old = (await db.tx.where('account').equals(accountKey).toArray()).filter(t => t.source === 'xtb' && !t.extId?.startsWith(prefix)).sort((x, y) => x.id! - y.id!)
    const rawRows = await db.raw.where('account').equals(accountKey).toArray()
    rawCount = rawRows.length
    const risk = xtbReplaceRisk(old, rawCount, l, r)
    // #50: plan = układ użyty do odczytu + wszystko, co z pliku trafi do bazy (data raportu tylko, gdy pochodzi z pliku, a nie z zegara)
    const { asOf: _asOf, ...content } = l
    const plan = `${hash(stable(res.layout))}.${l.tx.length}.${hash(stable(l.asOfKnown ? l : content))}`
    const consent: ReplaceConsent = { account: accountKey, ids: old.map(t => t.id!), raw: rawCount,
      sig: hash(stable(old)) + '.' + hash(stable(rawRows.map(x => stable(x)).sort())), plan }
    // #50: przekazana zgoda jest sprawdzana ZAWSZE – także wtedy, gdy powody ostrzeżenia zniknęły, bo dane zmieniły się
    // (np. w drugiej karcie) od chwili wyświetlenia karty. Świeży import bez zgody i bez powodów przechodzi jak dotąd.
    const stale = !!ctx.force && !sameConsent(ctx.force, consent)
    if (risk.reasons.length || stale) {
      if (!ctx.force || stale) {
        if (ctx.force) risk.reasons.unshift(ctx.force.account !== accountKey
          ? `zgoda dotyczyła rachunku ${ctx.force.account.replace('XTB|', '')}, a plik wskazuje ${l.number}`
          : !sameScope(ctx.force, consent) ? 'dane rachunku zmieniły się od chwili wyświetlenia ostrzeżenia'
          : 'plik albo sposób jego odczytu (waluta, kolumny) zmienił się od chwili wyświetlenia ostrzeżenia – zgoda dotyczyła innej treści')
        // wariant B: karta dostaje pełny rozwiązany układ – ponowienie nie czyta mapowania kolumn drugi raz;
        // układ rozpoznany automatycznie nie jest przy tym zapamiętywany jako ręczne mapowanie
        throw new ImportNeedsDecision(file, accountKey, label, risk, consent, res.layout, ctx.layout ? ctx.remember : false,
          { number: l.number, currency: l.currency, count: l.tx.length, sheet: res.layout.cash.sheet })
      }
      forced = risk.reasons.length > 0
    }
    regrouped = risk.ambiguous
    await ensureAccount('XTB', l.number, l.wrapper ?? 'Zwykły')
    const accRow = await db.accounts.get(account)
    if (accRow && accRow.label.startsWith('XTB …')) await db.accounts.update(account, { label: `XTB ${l.wrapper ?? l.currency}` })
    // Dane z wersji 0.1 (odtwarzane z pozycji zamkniętych) zastępujemy księgą z operacji gotówkowych.
    await db.tx.bulkDelete(old.map(t => t.id!))
    removed = old.length
    await db.raw.where('account').equals(account).delete()
    const have = new Set((await db.tx.where('account').equals(account).toArray()).map(t => t.extId))
    const fresh = l.tx.filter(t => !have.has(t.extId))
    await assertNotArchived(account, fresh.length)
    await db.tx.bulkAdd(fresh)
    added = fresh.length
  // Układ kolumn, raport, ceny i rejestr różnic zapisują się w tej samej transakcji co operacje (#8): wyjątek w którymkolwiek
  // kroku wycofuje wszystko, także usunięcie starej historii. Wstrzymany import nadal nie zmienia rozpoznawania plików (#50).
  if (ctx.layout && ctx.remember !== false) {
    let a = learnAliases(aliases, 'xtb', XTB_CASH, sheets, res.layout.cash)
    if (res.layout.open) a = learnAliases(a, 'xtb', XTB_OPEN, sheets, res.layout.open)
    await setMeta('columnAliases', a)
  }
  // #9 B: ostatni stan z raportu XTB (papiery + gotówka, data, źródło) – do kontroli obok bieżącej wyceny; ceny tylko gdy nowsze
  // #53: bez arkusza pozycji nie zapisujemy „pustego” stanu – ostatnim znanym raportem zostaje poprzedni, kompletny
  if (l.asOfKnown && l.positionsChecked) await saveSnapshot({ account, broker: 'XTB', number: l.number, asOf: l.asOf,
    positions: Object.entries(l.values).filter(([, v]) => v.volume > 0).map(([symbol, v]) => v.missing
      // raport bez wartości pozycji: zostaje liczba sztuk, wycena nieznana – bez ceny 0 i bez nadpisania dobrej ceny (#9)
      ? { symbol, name: v.name || symbol, quantity: v.volume, price: null, currency: l.currency, value: 0, valueCurrency: l.currency, cost: null, noPrice: true }
      : { symbol, name: v.name || symbol, quantity: v.volume,
      price: v.volume ? v.value / v.volume : null, currency: l.currency, value: v.value, valueCurrency: l.currency, cost: null }),
    ...(l.reportedCash === null ? {} : { cash: l.reportedCash, cashCurrency: l.currency }) })
  else for (const [symbol, v] of Object.entries(l.values)) if (v.volume > 0 && v.value > 0 && !v.missing) await putPrice(symbol, v.value / v.volume, l.currency, l.asOf, 'XTB')
  const known = new Set(l.tx.map(t => t.symbol))
  const mism: ImportProblem[] = r.diffs.map(d => !d.ledger && d.reported > 0 && !known.has(d.symbol)
    ? { where: 'arkusz Open Positions', symbol: d.symbol, raw: `${d.symbol}: z historii 0, w raporcie ${d.reported}`, level: 'mismatch' as const,
        reason: 'papier jest w raporcie, ale historia nie ma żadnej operacji na nim – prawdopodobnie wydzielenie lub przydział', proposal: spinOffProposal(d.symbol, d.reported, l.asOf, l.currency) }
    : { where: 'arkusz Open Positions', symbol: d.symbol, raw: `${d.symbol}: z historii ${d.ledger}, w raporcie ${d.reported}`,
        reason: 'liczba papierów z historii operacji różni się od otwartych pozycji – eksport nie obejmuje całej historii albo brakuje operacji', level: 'mismatch' as const })
  if (r.cashDiff && Math.abs(r.cashDiff) >= 0.01) mism.push({ where: 'arkusz Cash Operations, wiersz Total', amount: r.cashDiff, currency: l.currency,
    raw: `gotówka z historii ${r.cash} vs Total ${r.reportedCash}`, reason: 'saldo gotówki nie zgadza się z raportem XTB', level: 'mismatch' })
  // #53: rozbieżności otwiera i zamyka tylko raport, który po imporcie jest OSTATNIM znanym stanem rachunku.
  // Starszy plik uzupełnia operacje i ceny, ale nie rozstrzyga o obecnej różnicy (ani jej nie nadpisuje).
  const kept = await db.snapshots.get(account)
  superseded = kept && kept.asOf > l.asOf ? kept.asOf : null
  n = await recordIssues(file.name, 'XTB', account, superseded ? l.unknown : [...l.unknown, ...mism], superseded ? undefined : { account, positions: l.positionsChecked, cash: r.cashDiff !== null }, coverOf([...l.tx.map(t => t.date), ...l.unknown.map(p => p.date)]))
  })
  const ok = r.diffs.length === 0 && (r.cashDiff === null || Math.abs(r.cashDiff) < 0.01)
  const state = !l.tx.length && !Object.keys(l.reported).length ? 'brak danych do porównania z raportem XTB'
    : !l.positionsChecked ? `brak arkusza otwartych pozycji – liczby papierów nie sprawdzono${r.cashDiff === null ? '' : Math.abs(r.cashDiff) < 0.01 ? ', saldo gotówki zgodne' : ', saldo gotówki niezgodne'}`
    : superseded ? 'z obecnym stanem nie porównano'
    : !ok ? 'niezgodność z raportem XTB'
    : r.cashDiff === null ? 'papiery zgodne z raportem XTB, saldo gotówki niesprawdzone (brak wiersza Total)' : 'stan zgodny z raportem XTB'
  const older = superseded ? `; raport w pliku jest starszy niż zapisany stan z ${(superseded as string).slice(0, 10)} – otwarte różnice bez zmian` : ''
  const replaced = removed || rawCount ? `; zastąpiono ${removed} operacji z poprzedniej wersji${forced ? ' (na Twoje polecenie mimo ostrzeżenia)' : ''}${regrouped ? `, w tym ${regrouped} dopasowanych po sumie dnia (inaczej pogrupowane częściowe transakcje)` : ''}` : ''
  return `XTB ${l.wrapper ? `${l.wrapper} ` : ''}${l.currency}: ${added} nowych operacji (z ${l.tx.length}), ${state}${older}${replaced}${issuesNote(n)}`
}
