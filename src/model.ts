import { qtyAfter, sortTx } from './core/lots'
import type { CapitalConfirmed, CapitalFlows } from './core/capital'
import { liveQuery } from 'dexie'
import { instrumentFacts, type Instruments } from './core/instruments'
import { carriedDoubt } from './core/costDoubt'
import { ANSWERS_KEY, isinQuestions, separatedIsins, type IsinAnswers, type IsinQuestion } from './core/isinQuestions'
import { readRegistry } from './brokers/instruments'
import { amountPriceSuspects, canPin, resolvePrices, symbolConflicts, type AccountPrices, type SuspectPrice, type SymbolConflict } from './core/identity'
import { useEffect, useState } from 'react'
import { db, getMeta, setMeta, type PortfelDB } from './db'
import { reportCut } from './core/bookDay'
import { applyTxEdits, ledger, openingFor, reports as reportView, splitsOf, type Reading, type TxEdit } from './core/ledger'
import { paperAccountSettings, paperNames, paperPrices, quoteSymbols, splitFacts, unassigned, type SymbolSplits, type Unassigned, storedSymbol } from './core/symbolSplit'
import { fileSymbol, setPaperNames } from './core/paperId'
import { setQuoteSymbols } from './feedData'
import { handMark } from './core/validate'
import { ACCOUNT_KEYED, SYMBOL_KEYED, canUndoIds, isAssetId, undoConflicts, legacyAmountAssets, misplacedOps, renameAssets, restoreOps, setAssetNames, type AmountIdItem, type AssetChanges, type AssetData, type AssetMeta, type AssetRename, type MisplacedOps } from './core/assetId'
import { splitCashPlan, type SplitCashChoice } from './core/splitCashFix'
import { FX, type FxCache } from './core/fx'
import { TaxEngine, type DivSource, type Holding } from './core/tax'
import { classify, type Cls } from './core/classify'
import type { Account, Loss, Price, Snapshot, Tx } from './core/types'
import { asTaxable } from './core/wrappers'
import { reportHoldings, type CostBasis } from './core/reports'
import { snapshotPrices } from './core/manualReport'
import { performance } from './core/performance'
import { isinSplitPreview, type SplitPreview } from './core/isinSplit'
import { gapsBefore, needsAutoOpening, type OpeningChanges } from './core/opening'

export function useLive<T>(fn: () => Promise<T>, deps: unknown[] = []): T | undefined {
  const [v, setV] = useState<T>()
  useEffect(() => { const s = liveQuery(fn).subscribe({ next: setV, error: console.error }); return () => s.unsubscribe() }, deps)
  return v
}

export interface Model {
  engine: TaxEngine
  /** Ten sam rejestr, ale wszystkie rachunki jako zwykłe – do porównania z IKE/IKZE/OKI. */
  hypo: TaxEngine
  /** Ten sam rachunek podatkowy liczony wyłącznie metodą FIFO – tylko gdy jakaś sprzedaż wskazała inną partię (wybór pozycji w XTB). */
  fifo?: TaxEngine
  accounts: Map<string, Account>
  holdings: (Holding & Cls)[]
  snapshots: Snapshot[]
  tx: Tx[]
  fxErrors: string[]
  fx: FX
  /** Rachunki bez historii operacji, znane tylko z raportu (np. PKO „wycena na dzień”): wartość i gotówka bez wpłat. */
  reports: Snapshot[]
  /** Rachunki wyłączone z przeliczenia na zł z powodu braku kursu waluty (#57): kwoty w walucie źródłowej, bez kursu 0 ani 1. */
  unpriced: Unpriced[]
  /** #68: symbole, pod którymi kryją się różne instrumenty – wspólna cena wstrzymana. */
  conflicts: Map<string, SymbolConflict>
  /** #106: ceny, które wyglądają na kwotę aktywa z innego rachunku – do potwierdzenia przez użytkownika. */
  suspectPrices: SuspectPrice[]
  accountPrices: AccountPrices
  /** #68: decyzje o rozdziale walorów zapisanych pod jednym symbolem. */
  splits: SymbolSplits
  /** #68: dane rozdzielonych symboli, które czekają na przypisanie (bez ISIN, bez reguły) – wynik tych pozycji jest niepewny. */
  splitPending: Unassigned[]
  /** #93: potwierdzone wpłaty i wypłaty na rachunkach znanych tylko z raportów. */
  capital: CapitalFlows
  /** #93 etap 2: potwierdzona kompletność wpłat per rachunek. */
  capitalConfirmed: CapitalConfirmed
}
export interface Unpriced { account: string; label: string; reason: string
  /** Znane kwoty i ilości bez przeliczenia: wycena z raportu, wolne środki, liczba sztuk. */
  items: { what: string; amount: number; currency: string | null }[] }

const MISSING_RATE = /^Brak kursu ([A-Z]{3}) /
/** Rachunki, których wycena zależy od waluty: operacje, ceny posiadanych walorów, pozycje i saldo z raportu. */
function accountsUsing(ccy: string, tx: Tx[], snapshots: Snapshot[], prices: { symbol: string; currency: string }[]): Set<string> {
  const priced = new Set(prices.filter(p => p.currency.toUpperCase() === ccy).map(p => p.symbol))
  const out = new Set<string>()
  for (const t of tx) if (t.currency.toUpperCase() === ccy || (t.symbol && priced.has(t.symbol))) out.add(t.account)
  for (const s of snapshots) if ((s.cash !== undefined && (s.cashCurrency ?? 'PLN').toUpperCase() === ccy)
    || s.positions.some(p => p.valueCurrency.toUpperCase() === ccy || p.currency.toUpperCase() === ccy || priced.has(p.symbol))) out.add(s.account)
  return out
}
/** Co wiemy o wyłączonym rachunku bez żadnego kursu: raport (gdy nie ma operacji) albo salda i sztuki z historii. */
export function unconverted(account: string, tx: Tx[], snapshots: Snapshot[]): Unpriced['items'] {
  const mine = tx.filter(t => t.account === account), items: Unpriced['items'] = []
  if (!mine.length) {
    for (const s of snapshots) if (s.account === account) {
      for (const p of s.positions) items.push(p.noPrice ? { what: p.name || p.symbol, amount: p.quantity, currency: null } : { what: p.name || p.symbol, amount: p.value, currency: p.valueCurrency })
      if (s.cash !== undefined) items.push({ what: 'wolne środki', amount: s.cash, currency: s.cashCurrency ?? 'PLN' })
    }
    return items
  }
  const cash = new Map<string, number>(), qty = new Map<string, number>()
  for (const t of sortTx([...mine])) { // kolejność ma znaczenie przy podziale akcji
    if (t.type === 'BUY' || t.type === 'SELL') {
      qty.set(t.symbol!, (qty.get(t.symbol!) ?? 0) + (t.type === 'BUY' ? t.quantity : -t.quantity))
      if (t.source !== 'opening') cash.set(t.currency, (cash.get(t.currency) ?? 0) + (t.type === 'BUY' ? -(t.quantity * t.price + t.fee) : t.quantity * t.price - t.fee))
    } else if (t.type === 'SPLIT') qty.set(t.symbol!, qtyAfter(qty.get(t.symbol!) ?? 0, t))
    else cash.set(t.currency, (cash.get(t.currency) ?? 0) + t.amount)
  }
  for (const [symbol, q] of qty) if (Math.abs(q) > 1e-9) items.push({ what: symbol, amount: q, currency: null })
  for (const [c, v] of cash) if (Math.abs(v) >= 0.005) items.push({ what: 'wolne środki', amount: Math.round(v * 100) / 100, currency: c })
  return items
}


export { applyTxEdits, type TxEdit }

/** Ustawienia, od których zależy wynik `buildModel` – zmiana któregokolwiek musi przeliczyć widok (#70). */
export const MODEL_SETTINGS = ['accountPrices', 'capitalFlows', 'capitalConfirmed', 'classOverrides', 'reportCosts', 'reportCostBasis', 'reportDates', 'dividendSource', 'txEdits', 'fxFallback', 'feeCost', 'instrumentAnswers', 'symbolSplits'] as const
/** Dane wejściowe jednego przeliczenia: tabele i ustawienia z `MODEL_SETTINGS`, odczytane raz (#70). */
export interface ModelData { tx: Tx[]; accounts: Account[]; prices: Price[]; losses: Loss[]; snapshots: Snapshot[]
  settings: Partial<Record<typeof MODEL_SETTINGS[number], unknown>> }
export async function readModelData(src: PortfelDB = db): Promise<ModelData> {
  const [tx, accounts, prices, losses, snapshots, ...meta] = await Promise.all([src.tx.toArray(), src.accounts.toArray(), src.prices.toArray(), src.losses.toArray(), src.snapshots.toArray(), ...MODEL_SETTINGS.map(k => src.meta.get(k))] as const)
  return { tx, accounts, prices, losses, snapshots, settings: Object.fromEntries(MODEL_SETTINGS.map((k, i) => [k, meta[i]?.value])) }
}
/**
 * Odczyt wszystkich danych wejściowych modelu – do obserwowania zmian (liveQuery). Pamięć kursów ('fx') celowo poza listą: zapisuje ją sam model.
 * Wynik trafia wprost do `buildModel`, więc odświeżenie widoku czyta historię raz, a nie osobno dla obserwatora i dla przeliczenia (#70).
 */
export const modelInputs = () => readModelData()

/**
 * Buduje silnik: pobiera brakujące kursy NBP (cache w IndexedDB), liczy FIFO. `src` – baza do odczytu i zapisu kursów (domyślnie aktywna;
 * próbne odtworzenie kopii podaje bazę tymczasową, #20). `data` – dane już odczytane przez obserwatora; bez nich model czyta je sam.
 */
export async function buildModel(src: PortfelDB = db, data?: ModelData): Promise<Model> {
  const getMeta = async <T,>(key: string, def: T): Promise<T> => ((await src.meta.get(key))?.value as T) ?? def
  const { tx: rawTx, accounts: accs, prices: rawPrices, losses, snapshots: rawSnapshots, settings } = data ?? await readModelData(src)
  const setting = <T,>(key: typeof MODEL_SETTINGS[number], def: T): T => (settings[key] as T) ?? def
  const overrides = setting<Record<string, Partial<Cls>>>('classOverrides', {})
  const savedCosts = setting<Record<string, number>>('reportCosts', {}), savedDates = setting<Record<string, string>>('reportDates', {})
  const divSource = setting<Record<string, DivSource>>('dividendSource', {})
  const feeCost = setting<Record<string, boolean>>('feeCost', {}) // A13
  // #68: operacje i raporty w zapisie obliczeń – walory rozdzielone decyzją użytkownika mają własny identyfikator
  const reading = settings as Reading, splits = splitsOf(reading)
  // #68 B: cena wydzielonego waloru i cena symbolu z raportu, który pokazuje oba walory
  const prices = paperPrices(rawPrices, rawSnapshots, splits)
  // ustawienia rachunku (koszt i data z raportu, cena rachunku) idą za walorem, gdy rachunek ma tylko wydzielony walor
  const reportCosts = paperAccountSettings(savedCosts, rawTx, rawSnapshots, splits), reportDates = paperAccountSettings(savedDates, rawTx, rawSnapshots, splits)
  const costBasis = paperAccountSettings(setting<Record<string, CostBasis>>('reportCostBasis', {}), rawTx, rawSnapshots, splits)
  const tx = ledger(rawTx, reading), snapshots = reportView(rawSnapshots, reading)
  const cache = await getMeta<FxCache>('fx', {})
  const fallback = setting<Record<string, number>>('fxFallback', {})
  const fx = new FX(cache, fallback)
  const today = new Date().toISOString()
  const ranges = new Map<string, [string, string]>()
  const add = (c: string, d: string) => { const r = ranges.get(c); ranges.set(c, r ? [d < r[0] ? d : r[0], d > r[1] ? d : r[1]] : [d, d]) }
  for (const t of tx) add(t.currency, t.date)
  for (const p of prices) add(p.currency, today)
  // #57: cena przypisana do rachunku może mieć walutę, której nie ma w operacjach ani we wspólnej tabeli cen
  const accountPrices = paperAccountSettings(setting<AccountPrices>('accountPrices', {}), rawTx, rawSnapshots, splits)
  for (const p of Object.values(accountPrices)) if (p?.currency) add(p.currency, today)
  // A03: pamięć kursów zapisujemy tylko wtedy, gdy doszły nowe kursy – nie przy każdym przeliczeniu
  let fxSaved = JSON.stringify(cache)
  const saveFx = async () => { const now = JSON.stringify(fx.cache); if (now !== fxSaved) { await src.meta.put({ key: 'fx', value: fx.cache }); fxSaved = now } }
  for (const [c, [a, b]] of ranges) await fx.ensure(c, a, b > today ? b : today)
  await saveFx()
  const accounts = new Map(accs.map(a => [a.key, a]))
  // #68: symbol o sprzecznej tożsamości nie dostaje wspólnej ceny; rachunek może mieć własną (meta 'accountPrices')
  setAssetNames(snapshots)
  // #68 B: nazwy i symbole notowań wydzielonych walorów – dla etykiet i pliku notowań
  setPaperNames(paperNames(splits)); setQuoteSymbols(quoteSymbols(splits))
  const isinAnswers = setting<IsinAnswers>('instrumentAnswers', {})
  const conflicts = symbolConflicts(tx, snapshots, separated(Object.values(isinAnswers).some(a => a.different) ? await getMeta<Instruments>('instruments', {}) : {}, isinAnswers, tx, snapshots, splits))
  // #301: spis walorów czytamy tylko, gdy jakiś raport ma przejęty koszt
  // liczy się ISIN całego symbolu z pliku: po rozdziale przejęty koszt nadal może pochodzić od drugiego papieru
  const known = snapshots.some(s => s.positions.some(p => p.costCarried))
    ? carriedDoubt(await getMeta<Instruments>('instruments', {}), rawTx, rawSnapshots, isinAnswers) : undefined
  const doubt = known && ((broker: string, symbol: string) => known(broker, fileSymbol(symbol)))
  const capital = setting<CapitalFlows>('capitalFlows', {})
  const capitalConfirmed = setting<CapitalConfirmed>('capitalConfirmed', {})
  const priceMap = resolvePrices(prices, conflicts, accountPrices)
  // #68 B: po rozdziale konfliktu już nie ma, ale cena przypisana przez użytkownika do rachunku nie może ustąpić starszej cenie wspólnej
  for (const [key, pin] of Object.entries(accountPrices)) {
    const symbol = key.slice(key.lastIndexOf('§') + 1), common = priceMap.get(symbol)
    if (!pin || !Object.prototype.hasOwnProperty.call(splits, fileSymbol(symbol)) || conflicts.has(symbol) || (common && common.asOf >= pin.asOf)) continue
    priceMap.set(key, { symbol, price: pin.price, currency: pin.currency, asOf: pin.asOf, source: 'ręcznie' })
  }
  const splitPending = unassigned(rawTx, rawSnapshots, splits)
  // #57: brak kursu jednej waluty nie może zablokować pozostałych rachunków. Rachunek, którego nie da się przeliczyć,
  // wypada z wyliczeń w zł (bez kursu 0 ani 1) i trafia na listę kwot w walucie źródłowej; reszta liczy się normalnie.
  const skip = new Map<string, string>()
  for (;;) {
    const txIn = tx.filter(t => !skip.has(t.account)), snapsIn = snapshots.filter(s => !skip.has(s.account))
    try {
      const engine = new TaxEngine(txIn, accounts, fx, priceMap, losses, divSource, false, false, feeCost)
      const hypo = new TaxEngine(txIn, asTaxable(accounts), fx, priceMap, losses, divSource, false, true, feeCost) // A02: symulacja – straty z historii bez potwierdzenia
      const fifo = engine.sales.some(s => s.picked) ? new TaxEngine(txIn, accounts, fx, priceMap, losses, divSource, true, false, feeCost) : undefined
      const withTx = new Set(txIn.map(t => t.account))
      const reports = snapsIn.filter(s => !withTx.has(s.account) && accounts.has(s.account))
      for (const s of reports) for (const p of s.positions) if (p.valueCurrency !== 'PLN') await fx.ensure(p.valueCurrency, s.asOf, today)
      const holdings = [...engine.holdings(), ...reports.flatMap(s => reportHoldings(s, engine, fx, priceMap, today, reportCosts, reportDates, costBasis, doubt))]
        .map(h => { const c = conflicts.get(h.symbol); return c ? { ...h, ambiguous: canPin(c, h.account) ? 'price' as const : 'lots' as const } : h })
        // #68: nieprzypisane dane rozdzielonego symbolu – partie tej pozycji mogą należeć do dwóch walorów
        .map(h => (splitPending.some(u => u.account === h.account && u.symbol === storedSymbol(h.symbol, splits)) ? { ...h, ambiguous: 'lots' as const } : h))
        .map(h => ({ ...h, ...classify(h.symbol, h.broker, h.priceCurrency ?? 'PLN', overrides) }))
      hypo.holdings()
      performance(engine, txIn, holdings, fx, () => true, today, reports, capital, capitalConfirmed) // próba: salda gotówki i raportów też wymagają kursów
      await saveFx()
      const unpriced = [...skip].map(([account, reason]) => ({ account, label: accounts.get(account)?.label ?? account, reason, items: unconverted(account, tx, snapshots) }))
      return { engine, hypo, fifo, fx, accounts, holdings, snapshots: snapsIn, tx: txIn, reports, unpriced, conflicts, suspectPrices: amountPriceSuspects(prices, snapshots, holdings.filter(h => h.category !== 'Aktywo (kwota)')), accountPrices, splits, splitPending, capital, capitalConfirmed, fxErrors: [...new Set(fx.errors)].slice(0, 5) }
    } catch (e: any) {
      const ccy = MISSING_RATE.exec(String(e?.message ?? ''))?.[1]
      if (!ccy) throw e
      // #57 (weryfikacja 18.12): wyłączamy tylko rachunki, które SAME nie dają się przeliczyć – sprawdzamy każdy osobno,
      // zamiast wnioskować z waluty. Rachunek z dostępnym kursem (inna data tej samej waluty) zostaje; cena przypisana
      // do rachunku w walucie bez kursu wyłącza tylko ten rachunek. Powód niesie walutę i dzień brakującego kursu.
      const alone = (account: string): string | null => {
        try {
          const t = txIn.filter(x => x.account === account)
          const eng = new TaxEngine(t, accounts, fx, priceMap, losses, divSource, false, false, feeCost)
          const reps = t.length ? [] : snapsIn.filter(x => x.account === account && accounts.has(account))
          const hs = [...eng.holdings(), ...reps.flatMap(x => reportHoldings(x, eng, fx, priceMap, today, reportCosts, reportDates, costBasis, doubt))]
          performance(eng, t, hs, fx, () => true, today, reps, capital, capitalConfirmed)
          return null
        } catch (ex: any) { const msg = String(ex?.message ?? ex); if (MISSING_RATE.test(msg)) return msg; throw ex }
      }
      const candidates = [...new Set([...txIn.map(t => t.account), ...snapsIn.map(x => x.account)])]
      let hit = candidates.map(a => [a, alone(a)] as const).filter((x): x is readonly [string, string] => x[1] !== null)
      // błąd widoczny tylko w zestawieniu rachunków: jak dotąd – wszystkie rachunki korzystające z tej waluty
      if (!hit.length) hit = [...accountsUsing(ccy, txIn, snapsIn, prices)].map(a => [a, String(e.message)] as const)
      if (!hit.length) throw e
      for (const [a, why] of hit) skip.set(a, why)
    }
  }
}

/** Uzgodnienie z raportem NA CHWILĘ RAPORTU (#3): ilość w raporcie vs historia z bilansem do daty raportu. */
export interface ReconRow { account: string; label: string; symbol: string | null; report: number; ledger: number; diff: number; asOf: string
  /** Historia zaczyna się od sprzedaży bez zakupu – stan początkowy, data i koszt do potwierdzenia. */
  gap?: boolean }
export function reconcile(m: Model): ReconRow[] {
  const reportOnly = new Set(m.reports.map(s => s.account))
  const rows: ReconRow[] = []
  // #70: historia sortowana raz i dzielona na rachunki – zamiast sortowania całości dla każdego raportu
  const ledger = new Map<string, Tx[]>()
  if (m.snapshots.some(s => !reportOnly.has(s.account))) for (const t of sortTx([...m.tx])) (ledger.get(t.account) ?? ledger.set(t.account, []).get(t.account)!).push(t)
  for (const s of m.snapshots) {
    if (reportOnly.has(s.account)) continue // liczony wprost z raportu, dopóki nie ma operacji
    const label = m.engine.label(s.account)
    const qty = new Map<string, number>()
    const mine = ledger.get(s.account) ?? [], cut = reportCut(s)
    let cash = 0
    for (const t of mine) {
      if (t.date > cut) continue
      if (t.type === 'BUY' || t.type === 'SELL') {
        qty.set(t.symbol!, (qty.get(t.symbol!) ?? 0) + (t.type === 'BUY' ? t.quantity : -t.quantity))
        if (t.currency === 'PLN' && t.source !== 'opening') cash += t.type === 'BUY' ? -(t.quantity * t.price + t.fee) : t.quantity * t.price - t.fee
      } else if (t.type === 'SPLIT') qty.set(t.symbol!, qtyAfter(qty.get(t.symbol!) ?? 0, t))
      else if (t.currency === 'PLN') cash += t.amount
    }
    const gaps = gapsBefore(mine, s.account, cut)
    const rep = new Map<string, number>()
    for (const p of s.positions) rep.set(p.symbol, (rep.get(p.symbol) ?? 0) + p.quantity)
    for (const [symbol, q] of qty) if (q < -1e-9 && !rep.has(symbol)) rep.set(symbol, 0)
    for (const [symbol, q] of rep) {
      const ledger = qty.get(symbol) ?? 0
      rows.push({ account: s.account, label, symbol, report: q, ledger, diff: q - ledger, asOf: s.asOf, ...(gaps.has(symbol) && !mine.some(t => t.source === 'opening' && t.symbol === symbol) ? { gap: true } : {}) })
    }
    if (s.cash !== undefined && (s.cashCurrency ?? 'PLN') === 'PLN') rows.push({ account: s.account, label, symbol: null, report: s.cash, ledger: Math.round(cash * 100) / 100, diff: Math.round((s.cash - cash) * 100) / 100, asOf: s.asOf })
  }
  return rows
}
/** Różnice wymagające uwagi: brak papierów w historii, rozbieżność gotówki, sprzedaż bez zakupu. */
export const reconIssues = (rows: ReconRow[]) => rows.filter(r => r.symbol === null ? Math.abs(r.diff) >= 0.01 : r.diff > 1e-9 || r.gap || r.diff < -1e-9)

/** Zapisuje zmiany bilansu otwarcia. Zwraca liczbę zmienionych wpisów. */
export async function applyOpening(c: OpeningChanges) {
  const n = c.add.length + c.update.length + c.remove.length
  if (!n) return 0
  await db.transaction('rw', db.tx, async () => {
    if (c.remove.length) await db.tx.bulkDelete(c.remove)
    for (const u of c.update) await db.tx.update(u.id, u.changes)
    for (const t of c.add) if (!(await db.tx.where('extId').equals(t.extId!).count())) await db.tx.add(t)
  })
  return n
}

/** Tworzy bilans otwarcia dla wskazanych rachunków (przycisk na banerze). */
/** Operacje po ręcznych korektach (txEdits) – ten sam odczyt dla modelu, banera i bilansu otwarcia (#54). */
/** #68: spis (i zapisane dane) czytamy tylko, gdy jest odpowiedź „dwa różne papiery”. */
const separated = (reg: Instruments, answers: IsinAnswers, tx: Tx[], snapshots: Snapshot[], splits: SymbolSplits) =>
  Object.values(answers).some(a => a.different) ? separatedIsins(instrumentFacts(splitFacts(reg, splits), tx, snapshots), answers) : {}
export async function loadIsinQuestions(): Promise<IsinQuestion[]> {
  const { tx, snapshots, reading } = await readLedger()
  return isinQuestions(instrumentFacts(splitFacts(await readRegistry(), splitsOf(reading)), tx, snapshots), symbolConflicts(tx, snapshots), await getMeta<IsinAnswers>(ANSWERS_KEY, {}))
}
export async function saveIsinAnswer(q: IsinQuestion, different: boolean) {
  await setMeta(ANSWERS_KEY, { ...(await getMeta<IsinAnswers>(ANSWERS_KEY, {})), [q.symbol]: { isins: q.isins, different } })
}
/** Operacje i raporty z bazy w zapisie obliczeń (korekty, rozdział walorów, dzień księgowania) oraz ustawienia, z którymi je odczytano. */
export async function readLedger(): Promise<{ tx: Tx[]; snapshots: Snapshot[]; rawSnapshots: Snapshot[]; reading: Reading }> {
  const [raw, rawSnapshots, txEdits, symbolSplits] = await Promise.all([db.tx.toArray(), db.snapshots.toArray(), getMeta<unknown>('txEdits', {}), getMeta<unknown>('symbolSplits', {})])
  const reading: Reading = { txEdits, symbolSplits }
  return { tx: ledger(raw, reading), snapshots: reportView(rawSnapshots, reading), rawSnapshots, reading }
}

/** Dane, których dotyczy zmiana symbolu aktywa kwotowego (#106 B): stany, operacje i ustawienia z kluczem symbolu. */
async function assetData(): Promise<AssetData> {
  const meta: AssetMeta = {}
  for (const k of [...ACCOUNT_KEYED, ...SYMBOL_KEYED, 'reportCostBasis'] as const) { const v = (await db.meta.get(k))?.value; if (v && typeof v === 'object') meta[k] = v as Record<string, unknown> }
  return { snapshots: await db.snapshots.toArray(), tx: await db.tx.toArray(), meta }
}
async function writeAssetChanges(ch: AssetChanges) {
  for (const s of ch.snapshots) {
    await db.snapshots.put(s)
    // kwota aktywa z identyfikatorem jako jego cena (rachunek liczony z operacji wycenia nią aktywo); starej ceny pod symbolem z nazwy nie ruszamy
    for (const p of snapshotPrices(s)) if (isAssetId(p.symbol)) await db.prices.put({ symbol: p.symbol, price: p.price, currency: p.currency, asOf: s.asOf, source: 'ręcznie' })
  }
  for (const t of ch.tx) await db.tx.update(t.id, t.changes)
  for (const [k, v] of Object.entries(ch.meta)) await setMeta(k, v)
}
/** Podgląd: aktywa kwotowe ze starym symbolem i to, co pójdzie za nimi. Niczego nie zapisuje. */
export async function amountIdPreview(): Promise<AmountIdItem[]> { return legacyAmountAssets(await assetData()) }
/**
 * Nadaje identyfikatory wskazanym aktywom (lista z podglądu) w jednej transakcji i zapisuje, co zmieniono – do cofnięcia.
 * Lista jest sprawdzana z bieżącymi danymi: aktywo, którego już nie ma pod starym symbolem, jest pomijane.
 */
export async function applyAmountIds(items: AmountIdItem[]): Promise<number> {
  let n = 0
  await db.transaction('rw', db.snapshots, db.tx, db.meta, db.prices, async () => {
    const data = await assetData()
    const now = legacyAmountAssets(data, () => '')
    const renames: AssetRename[] = items.filter(i => isAssetId(i.id) && now.some(x => x.account === i.account && x.old === i.old && !x.skip)).map(i => ({ account: i.account, from: i.old, to: i.id }))
    const ch = renameAssets(data, renames)
    if (!ch.done.length) return
    await writeAssetChanges(ch)
    const prev = await getMeta<AssetRename[]>('amountIdUndo', [])
    await setMeta('amountIdUndo', [...prev, ...ch.done]) // z id przeniesionych operacji: cofnięcie nie ruszy niczego, co doszło później
    n = ch.done.length
  })
  return n
}
/**
 * Cofa nadanie identyfikatorów: tylko wpisy i ustawienia zmienione przy nadaniu, tylko dla aktywów, które nadal istnieją pod identyfikatorem.
 * Pozycja, pod której identyfikatorem coś później dopisano albo zmieniono, zostaje nietknięta (patrz `amountUndoStatus`).
 */
export async function undoAmountIds(): Promise<number> {
  let n = 0
  await db.transaction('rw', db.snapshots, db.tx, db.meta, db.prices, async () => {
    const done = await getMeta<AssetRename[]>('amountIdUndo', [])
    const data = await assetData()
    const live = done.filter(r => canUndoIds(data.snapshots, [r]))
    const ok = live.filter(r => undoConflicts(data, r).length === 0), blocked = live.filter(r => !ok.includes(r))
    const back = ok.map(r => ({ ...r, from: r.to, to: r.from }))
    await writeAssetChanges(renameAssets(data, back))
    await db.prices.bulkDelete(back.map(r => r.from))
    if (blocked.length) await setMeta('amountIdUndo', blocked); else await db.meta.delete('amountIdUndo')
    n = back.length
  })
  return n
}
/** Wykonane nadania z przeszkodami do cofnięcia (pusta lista = można cofnąć). */
export async function amountUndoStatus(): Promise<{ rename: AssetRename; conflicts: string[] }[]> {
  const done = await getMeta<AssetRename[]>('amountIdUndo', []), data = await assetData()
  return done.filter(r => canUndoIds(data.snapshots, [r])).map(rename => ({ rename, conflicts: undoConflicts(data, rename) }))
}
/** #68 B etap 1: podgląd rozdziału symboli z dwoma ISIN. Tylko odczyt – te same operacje (po korektach) i konflikty co w modelu. */
export async function loadIsinSplit(): Promise<{ previews: SplitPreview[]; labels: Record<string, string> }> {
  const [{ tx, snapshots, reading }, prices, accs] = await Promise.all([readLedger(), db.prices.toArray(), db.accounts.toArray()])
  const conflicts = symbolConflicts(tx, snapshots, separated(await readRegistry(), await getMeta<IsinAnswers>(ANSWERS_KEY, {}), tx, snapshots, splitsOf(reading)))
  const previews = isinSplitPreview(tx, snapshots, conflicts, prices, await getMeta<AccountPrices>('accountPrices', {}))
  return { previews, labels: Object.fromEntries(accs.map(a => [a.key, a.label])) }
}
/** Kontrola wykonanych nadań: operacje papierów (ISIN albo import) zapisane pod identyfikatorem aktywa kwotowego. */
export async function misplacedAmountOps(): Promise<MisplacedOps[]> { return misplacedOps(await db.tx.toArray(), await getMeta<AssetRename[]>('amountIdUndo', []), (await assetData()).meta, await db.prices.toArray()) }
/** Przywraca tym operacjom symbol papieru; aktywo zostaje pod identyfikatorem. Zwraca liczbę zmienionych operacji. */
export async function restoreMisplaced(g: Pick<MisplacedOps, 'account' | 'id'>, symbol: string): Promise<number> {
  let n = 0
  await db.transaction('rw', db.tx, async () => {
    const ch = restoreOps(await db.tx.toArray(), g, symbol)
    for (const t of ch) await db.tx.update(t.id, t.changes)
    n = ch.length
  })
  return n
}

/**
 * #107 B: rozdziela stary podział z kwotą na czysty podział i (opcjonalnie) osobną operację pieniężną – jedno zatwierdzenie.
 * Wpis czytamy z bazy w tej samej transakcji; operacja wydzielona ma stały identyfikator, więc drugi zapis jest odrzucany.
 */
export async function applySplitCash(id: number, choice: SplitCashChoice) {
  await db.transaction('rw', db.tx, db.meta, async () => {
    const t = await db.tx.get(id)
    if (!t) throw new Error('Tego wpisu już nie ma – odśwież widok.')
    const plan = splitCashPlan(t, choice)
    if (plan.add && await db.tx.where('extId').equals(plan.add.extId!).count()) throw new Error('Ten podział został już rozdzielony – operacja pieniężna istnieje w Transakcjach.')
    await db.tx.update(id, { ...plan.changes, ...handMark(t) })
    // korekta wpisu z importu nie może przywrócić wyzerowanych pól
    if (t.extId) {
      const all = await getMeta<Record<string, TxEdit>>('txEdits', {}), e = all[t.extId] as Record<string, unknown> | undefined
      if (e && ['amount', 'price', 'fee'].some(k => k in e)) { const { amount: _a, price: _p, fee: _f, ...rest } = e; await setMeta('txEdits', { ...all, [t.extId]: rest }) }
    }
    if (plan.add) await db.tx.add(plan.add)
  })
}

export async function createOpening(accounts: string[]) {
  const { tx, rawSnapshots: snaps, reading } = await readLedger()
  let n = 0
  for (const s of snaps) if (accounts.includes(s.account)) n += await applyOpening(openingFor(s, tx, true, reading))
  return n
}

/** Po każdej zmianie danych: uzgadnia istniejące bilanse z raportem na chwilę raportu (np. po imporcie historii bilans maleje)
 *  oraz tworzy bilans, gdy na rachunku znanym tylko z raportu pojawia się pierwsza operacja. Idempotentne. */
export async function syncOpenings() {
  const { tx, rawSnapshots: snaps, reading } = await readLedger()
  let n = 0
  for (const s of snaps) n += await applyOpening(openingFor(s, tx, needsAutoOpening(s, tx), reading))
  return n
}
