import { learnAliases } from '../../core/parsers/columns'
import { spinOffProposal } from '../../core/issues'
import { coverOf } from '../../core/issueClose'
import type { ImportProblem, Snapshot } from '../../core/types'
import { hash } from '../hash'
import { issuesNote } from '../notes'
import type { BrokerModule, Draft, FileContent, ImportContext } from '../types'
import { parseXtbLedger, reconcileXtb, resolveXtb, xtbReplaceRisk, xtbWrapper, XTB_CASH, XTB_OPEN } from './ledger'
import { ImportNeedsDecision, ImportNeedsMapping, sameScope, sameConsent, type ReplaceConsent } from './decisions'
import { xtbInfo } from './info'

type Workbook = Extract<FileContent, { kind: 'sheets' }>

/** Każdy plik Excel trafia tutaj: gdy układu nie rozpoznamy, pytamy o format i kolumny. */
export const xtb: BrokerModule = {
  info: xtbInfo,
  recognize(content) {
    if (content.kind !== 'sheets') return null
    return { get label() { return describe(content) }, read: ctx => workbook(content, ctx) }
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
/** Księga XTB jako szkic. Układ nierozpoznany albo niepewny: pytanie o format i kolumny, zanim cokolwiek powstanie. */
function workbook({ sheets, aliases }: Workbook, ctx: ImportContext): Draft {
  const { file } = ctx
  const res = resolveXtb(sheets, file.name, aliases, ctx.layout)
  if ('need' in res) throw new ImportNeedsMapping(file, sheets, res.need)
  const l = parseXtbLedger(sheets, file.name, res.layout)
  const prefix = `xtb:${l.number}:`
  const accountKey = `XTB|${l.number}`
  const label = `XTB ${l.wrapper ?? l.currency} (${l.number})`
  const r = reconcileXtb(l)
  const older = (kept: Snapshot | undefined) => (kept && kept.asOf > l.asOf ? kept.asOf : null)
  // Układ kolumn zapisuje się w tej samej transakcji co operacje (#8). Wstrzymany import nie zmienia rozpoznawania plików (#50).
  let learned = aliases
  const learn = !!ctx.layout && ctx.remember !== false
  if (learn) {
    learned = learnAliases(aliases, 'xtb', XTB_CASH, sheets, res.layout.cash)
    if (res.layout.open) learned = learnAliases(learned, 'xtb', XTB_OPEN, sheets, res.layout.open)
  }
  const known = new Set(l.tx.map(t => t.symbol))
  const mism: ImportProblem[] = r.diffs.map(d => !d.ledger && d.reported > 0 && !known.has(d.symbol)
    ? { where: 'arkusz Open Positions', symbol: d.symbol, raw: `${d.symbol}: z historii 0, w raporcie ${d.reported}`, level: 'mismatch' as const,
        reason: 'papier jest w raporcie, ale historia nie ma żadnej operacji na nim – prawdopodobnie wydzielenie lub przydział', proposal: spinOffProposal(d.symbol, d.reported, l.asOf, l.currency) }
    : { where: 'arkusz Open Positions', symbol: d.symbol, raw: `${d.symbol}: z historii ${d.ledger}, w raporcie ${d.reported}`,
        reason: 'liczba papierów z historii operacji różni się od otwartych pozycji – eksport nie obejmuje całej historii albo brakuje operacji', level: 'mismatch' as const })
  if (r.cashDiff && Math.abs(r.cashDiff) >= 0.01) mism.push({ where: 'arkusz Cash Operations, wiersz Total', amount: r.cashDiff, currency: l.currency,
    raw: `gotówka z historii ${r.cash} vs Total ${r.reportedCash}`, reason: 'saldo gotówki nie zgadza się z raportem XTB', level: 'mismatch' })
  // #9 B: ostatni stan z raportu XTB (papiery + gotówka, data, źródło) – do kontroli obok bieżącej wyceny; ceny tylko gdy nowsze
  // #53: bez arkusza pozycji nie zapisujemy „pustego” stanu – ostatnim znanym raportem zostaje poprzedni, kompletny
  const withState = l.asOfKnown && l.positionsChecked
  return {
    broker: 'XTB', routing: 'file', idsFrom: 'broker',
    accounts: [{ broker: 'XTB', number: l.number, wrapper: l.wrapper ?? 'Zwykły', label: `XTB ${l.wrapper ?? l.currency}` }],
    rows: l.tx.map(t => ({ account: accountKey, tx: t })), ids: () => l.tx.map(t => ({ extId: t.extId! })),
    // Dane z wersji 0.1 (odtwarzane z pozycji zamkniętych) zastępujemy księgą z operacji gotówkowych.
    // Ocena ryzyka i zapis w JEDNEJ transakcji: zgoda użytkownika jest sprawdzana względem stanu bazy w chwili zapisu (#8, #50).
    replace: {
      old: t => t.source === 'xtb' && !t.extId?.startsWith(prefix),
      assess(old, rawRows, force: ReplaceConsent | undefined, edits) {
        const risk = xtbReplaceRisk(old, rawRows.length, l, r)
        // poprawki użytkownika są związane z usuwanym wpisem: korekta (txEdits) po identyfikatorze, notatka i zmiana zapisana w wierszu
        const notes = l.tx.map(t => t.note ?? '')
        const fixes = old.map(t => (t.extId ? edits[t.extId] : undefined))
        const manual = old.filter((t, i) => fixes[i] || t.handEdited || (!!t.note && !notes.some(n => n.includes(t.note!))))
        if (manual.length) {
          risk.manual = manual.map(t => ({ date: t.date.slice(0, 10), type: t.type, symbol: t.symbol ?? '', ...(t.note ? { note: t.note } : {}) }))
          risk.reasons.push(`wpisy z Twoją korektą, notatką albo ręczną zmianą (${manual.length}) – po zastąpieniu znikną i nie przejdą na nowe`)
        }
        // #50: plan = układ użyty do odczytu + wszystko, co z pliku trafi do bazy (data raportu tylko, gdy pochodzi z pliku, a nie z zegara)
        const { asOf: _asOf, ...content } = l
        const plan = `${hash(stable(res.layout))}.${l.tx.length}.${hash(stable(l.asOfKnown ? l : content))}`
        const consent: ReplaceConsent = { account: accountKey, ids: old.map(t => t.id!), raw: rawRows.length,
          sig: hash(stable(old)) + '.' + hash(stable(rawRows.map(x => stable(x)).sort())) + (fixes.some(Boolean) ? `.${hash(stable(fixes.map(x => x ?? null)))}` : ''), plan }
        // #50: przekazana zgoda jest sprawdzana ZAWSZE – także wtedy, gdy powody ostrzeżenia zniknęły, bo dane zmieniły się
        // (np. w drugiej karcie) od chwili wyświetlenia karty. Świeży import bez zgody i bez powodów przechodzi jak dotąd.
        const stale = !!force && !sameConsent(force, consent)
        if ((risk.reasons.length || stale) && (!force || stale)) {
          if (force) risk.reasons.unshift(force.account !== accountKey
            ? `zgoda dotyczyła rachunku ${force.account.replace('XTB|', '')}, a plik wskazuje ${l.number}`
            : !sameScope(force, consent) ? 'dane rachunku zmieniły się od chwili wyświetlenia ostrzeżenia'
            : 'plik albo sposób jego odczytu (waluta, kolumny) zmienił się od chwili wyświetlenia ostrzeżenia – zgoda dotyczyła innej treści')
          // wariant B: karta dostaje pełny rozwiązany układ – ponowienie nie czyta mapowania kolumn drugi raz;
          // układ rozpoznany automatycznie nie jest przy tym zapamiętywany jako ręczne mapowanie
          return { ask: new ImportNeedsDecision(file, accountKey, label, risk, consent, res.layout, ctx.layout ? ctx.remember : false,
            { number: l.number, currency: l.currency, count: l.tx.length, sheet: res.layout.cash.sheet }) }
        }
        return { forced: risk.reasons.length > 0, regrouped: risk.ambiguous }
      },
    },
    ...(learn ? { meta: { columnAliases: learned } } : {}),
    ...(withState ? { snapshot: { account: accountKey, broker: 'XTB', number: l.number, asOf: l.asOf,
      positions: Object.entries(l.values).filter(([, v]) => v.volume > 0).map(([symbol, v]) => v.missing
        // raport bez wartości pozycji: zostaje liczba sztuk, wycena nieznana – bez ceny 0 i bez nadpisania dobrej ceny (#9)
        ? { symbol, name: v.name || symbol, quantity: v.volume, price: null, currency: l.currency, value: 0, valueCurrency: l.currency, cost: null, noPrice: true }
        : { symbol, name: v.name || symbol, quantity: v.volume,
        price: v.volume ? v.value / v.volume : null, currency: l.currency, value: v.value, valueCurrency: l.currency, cost: null }),
      ...(l.reportedCash === null ? {} : { cash: l.reportedCash, cashCurrency: l.currency }) } }
      : { prices: Object.entries(l.values).filter(([, v]) => v.volume > 0 && v.value > 0 && !v.missing).map(([symbol, v]) => ({ symbol, price: v.value / v.volume, currency: l.currency, asOf: l.asOf, source: 'XTB' })) }),
    problems: { rows: l.unknown, cover: coverOf([...l.tx.map(t => t.date), ...l.unknown.map(p => p.date)]) },
    // #53: rozbieżności otwiera i zamyka tylko raport, który po imporcie jest OSTATNIM znanym stanem rachunku.
    // Starszy plik uzupełnia operacje i ceny, ale nie rozstrzyga o obecnej różnicy (ani jej nie nadpisuje).
    check: { run: ({ snapshot }) => (older(snapshot) ? { problems: [] } : { problems: mism, scope: { positions: l.positionsChecked, cash: r.cashDiff !== null } }) },
    message: o => {
      const superseded = older(o.state.snapshot), removed = o.replaced?.removed ?? 0, rawCount = o.replaced?.raw ?? 0
      const ok = r.diffs.length === 0 && (r.cashDiff === null || Math.abs(r.cashDiff) < 0.01)
      const state = !l.tx.length && !Object.keys(l.reported).length ? 'brak danych do porównania z raportem XTB'
        : !l.positionsChecked ? `brak arkusza otwartych pozycji – liczby papierów nie sprawdzono${r.cashDiff === null ? '' : Math.abs(r.cashDiff) < 0.01 ? ', saldo gotówki zgodne' : ', saldo gotówki niezgodne'}`
        : superseded ? 'z obecnym stanem nie porównano'
        : !ok ? 'niezgodność z raportem XTB'
        : r.cashDiff === null ? 'papiery zgodne z raportem XTB, saldo gotówki niesprawdzone (brak wiersza Total)' : 'stan zgodny z raportem XTB'
      const olderNote = superseded ? `; raport w pliku jest starszy niż zapisany stan z ${superseded.slice(0, 10)} – otwarte różnice bez zmian` : ''
      const replaced = removed || rawCount ? `; zastąpiono ${removed} operacji z poprzedniej wersji${o.replaced?.forced ? ' (na Twoje polecenie mimo ostrzeżenia)' : ''}${o.replaced?.regrouped ? `, w tym ${o.replaced.regrouped} dopasowanych po sumie dnia (inaczej pogrupowane częściowe transakcje)` : ''}` : ''
      return `XTB ${l.wrapper ? `${l.wrapper} ` : ''}${l.currency}: ${o.added} nowych operacji (z ${l.tx.length}), ${state}${olderNote}${replaced}${issuesNote(o.issues)}`
    },
  }
}
