import readXlsx from 'read-excel-file/universal-single-thread'
// Wersja legacy pdf.js: zawiera polyfille (np. Uint8Array.toHex), bez których starsze Chromium/Brave odrzucają PDF (#33).
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { db, getMeta, setMeta } from './db'
import type { Sheet } from './core/parsers/xtb'
import { learnAliases, type Aliases } from './core/parsers/columns'
import { parseXtbLedger, reconcileXtb, resolveXtb, xtbReplaceRisk, xtbWrapper, XTB_CASH, XTB_OPEN, type XtbLayout, type XtbNeed, type XtbReplaceRisk } from './core/parsers/xtbLedger'
import { detectMbank, detectPko, linesFromItems, parseMbank, parsePko } from './core/parsers/pdf'
import { parseCsv, type CsvRow } from './core/parsers/csv'
import { rowProposal, spinOffProposal } from './core/issues'
import { detectPkoRaport, detectPkoWycena, parsePkoRaport, parsePkoWycena } from './core/parsers/pko'
import { detectPkoOrders, parsePkoOrders } from './core/parsers/pkoOrders'
import { detectMbankCsv, fillDividendNames, mbankPosition, parseMbankCsv } from './core/parsers/mbankCsv'
import type { Account, ImportIssue, ImportProblem, Snapshot, Tx } from './core/types'
import { openingChanges } from './core/opening'
import { undoneOf, type UndoneMap } from './core/undone'
import { bookTx } from './core/bookDay'
import { safeEdit } from './core/validate'
import { resolvedByReimport, resolvedWholeFile, reimportClose, closedByReimport, coverOf, openedAt, contentPrint, fallbackPrint, type Cover, type FailedFile } from './core/issueClose'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

/** Wszystkie tabele, których dotyka import: jeden import = jedno zatwierdzenie (#8, #72). Błąd w dowolnym kroku niczego nie zostawia. */
const atomic = <T>(fn: () => Promise<T>) => db.transaction('rw', [db.tx, db.raw, db.accounts, db.snapshots, db.prices, db.issues, db.valuations, db.meta], fn)

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36) }

export async function ensureAccount(broker: string, number: string, wrapper: Account['wrapper'] = 'Zwykły') {
  const key = `${broker}|${number}`
  const cur = await db.accounts.get(key)
  if (!cur) await db.accounts.put({ key, broker, number, label: `${broker} …${number.slice(-4)}`, wrapper })
  // plik może doprecyzować propozycję (np. „IKZE WPŁATA” w mBanku), ale nigdy nie zmienia wyboru użytkownika
  else if (!cur.wrapperSet && wrapper !== 'Zwykły' && cur.wrapper === 'Zwykły') await db.accounts.update(key, { wrapper })
  return key
}

/** #73: rachunek w archiwum nie przyjmuje nowych operacji – z pliku tak samo jak z formularza. Wywoływać w transakcji zapisu. */
async function assertNotArchived(account: string, fresh: number) {
  if (!fresh) return
  const a = await db.accounts.get(account)
  if (a?.archived) throw new Error(`plik zawiera ${fresh} ${fresh === 1 ? 'nową operację' : 'nowych operacji'} na rachunku „${a.label}”, który jest w archiwum od ${a.archived}. Nic nie zapisano. Przywróć rachunek w Dane i ustawienia › Rachunki › Archiwum i zaimportuj plik ponownie`)
}

/** Zapisuje problemy do rejestru. Ten sam wiersz z ponownego importu nie tworzy duplikatu i zachowuje status.
 *  Niezgodności z raportem (`mismatch`) danego rachunku, których już nie ma, zamykamy automatycznie. */
/** Zakres uzgodnienia, które faktycznie się odbyło: tylko w nim wolno zamknąć różnicę, której już nie ma (#10, #53). */
export interface MismatchScope { account: string; positions: boolean; cash: boolean }
const AUTO_FIXED = 'uzgodnione z raportem'

export async function recordIssues(file: string, broker: string, account: string | undefined, probs: ImportProblem[], mismatchScope?: MismatchScope, cover: Cover | null = null, kind?: string) {
  const at = new Date().toISOString()
  // #240: sprawa „cały plik” ma w kluczu odcisk zawartości – inny błędny plik o tej samej nazwie to osobna sprawa z własną decyzją
  const key = (p: ImportProblem) => p.level === 'mismatch' ? `m:${account}:${p.symbol ?? 'gotówka'}` : `r:${broker}:${account ?? file}:${hash(p.raw)}${p.print ? `:${p.print}` : ''}`
  await db.transaction('rw', db.issues, async () => {
    const keys = new Set<string>()
    for (const p of probs) {
      const k = key(p); keys.add(k)
      const old = await db.issues.where('key').equals(k).first()
      const changed = old && (old.raw !== p.raw || old.reason !== p.reason)
      // różnica zamknięta automatycznie, a wykryta ponownie, wraca do otwartych; decyzje użytkownika (poprawione/pominięte) zostają
      // #230: to samo dotyczy błędu wiersza albo całego pliku zamkniętego samoczynnie przez ponowny import
      const autoClosed = !!old && ((old.status === 'fixed' && p.level === 'mismatch' && !!old.history?.at(-1)?.why.startsWith(AUTO_FIXED)) || closedByReimport(old))
      const status = old && !changed && !autoClosed ? old.status : 'open'
      const history = [...(old?.history ?? []), ...(!old || old.status !== status ? [{ at, status, why: old ? `ponownie wykryte w ${file}` : `wykryte w ${file}` }] : [])]
      const row: ImportIssue = { ...p, proposal: rowProposal(p, file), key: k, file, broker, account, at, status, fixTxId: old?.fixTxId, ...(old?.manual && status === 'fixed' ? { manual: true } : {}), history }
      if (old) await db.issues.put({ ...row, id: old.id }); else await db.issues.add(row)
    }
    // 05/#230: błąd wiersza, którego ponowny import pliku o tej nazwie na tym rachunku już nie zgłasza, zamyka się sam – o ile plik obejmuje datę wiersza
    if (account) for (const i of resolvedByReimport(await db.issues.where('account').equals(account).toArray(), file, keys, account, cover, kind)) await db.issues.update(i.id!, reimportClose(i, at))
    // Tylko gdy uzgodnienie z raportem faktycznie się odbyło: różnice, których już nie ma, zamykamy z wpisem w historii (#10 B).
    if (mismatchScope) {
      const inScope = (i: ImportIssue) => i.symbol ? mismatchScope.positions : mismatchScope.cash
      const stale = (await db.issues.where('account').equals(mismatchScope.account).toArray()).filter(i => i.level === 'mismatch' && i.status === 'open' && !keys.has(i.key) && inScope(i))
      for (const i of stale) await db.issues.update(i.id!, { status: 'fixed', history: [...(i.history ?? []), { at, status: 'fixed', why: `${AUTO_FIXED} przy imporcie ${file}` }] })
    }
  })
  return probs.length
}

/** #240: odcisk zawartości pliku; gdy pliku nie da się odczytać – wartość zastępcza z rozmiaru i daty zmiany. */
export async function filePrint(file: File): Promise<string> {
  try { return contentPrint(new Uint8Array(await file.arrayBuffer())) } catch { return fallbackPrint(file.size, file.lastModified) }
}

/** Plik, którego nie udało się wczytać w całości. Zwraca odcisk zawartości, pod którym zapisano sprawę. */
export async function recordFileFailure(file: File, reason: string, print?: string): Promise<string> {
  print ??= await filePrint(file)
  await recordIssues(file.name, '?', undefined, [{ where: `cały plik (${Math.round(file.size / 1024)} kB, zmieniony ${new Date(file.lastModified).toISOString().slice(0, 10)})`, raw: file.name, reason, level: 'error', print }])
  return print
}

const issuesNote = (n: number) => n ? `; ⚠ ${n} do sprawdzenia → Transakcje › Do poprawy` : ''

/** Bieżąca cena z raportu brokera – nie nadpisuje nowszej (np. z dziennego pliku notowań). */
async function putPrice(symbol: string, price: number, currency: string, asOf: string, source: string) {
  const old = await db.prices.get(symbol)
  // nowsza cena wygrywa; przy tej samej dacie wygrywa cena wpisana ręcznie (#9)
  if (old && (old.asOf > asOf || (old.asOf === asOf && old.source === 'ręcznie' && source !== 'ręcznie'))) return
  await db.prices.put({ symbol, price, currency, asOf, source })
}

async function saveSnapshot(s: Snapshot) {
  const old = await db.snapshots.get(s.account)
  if (old && old.asOf > s.asOf) {
    // starszy raport może mieć koszt nabycia, którego brak w nowszym (PKO: „raport instrumentów” vs „wycena na dzień”)
    fillCosts(old, s); await db.snapshots.put(old); return
  }
  if (old) fillCosts(s, old)
  await db.snapshots.put(s)
  const agg = new Map<string, { v: number; q: number; c: string; unknown?: boolean }>()
  for (const p of s.positions) {
    const a = agg.get(p.symbol) ?? { v: 0, q: 0, c: p.valueCurrency }
    a.v += p.value; a.q += p.quantity; if (p.noPrice) a.unknown = true; agg.set(p.symbol, a)
  }
  // pozycja bez wyceny w raporcie nie tworzy ceny 0 i nie zastępuje ceny już znanej (#9)
  for (const [symbol, a] of agg) if (a.q && !a.unknown) await putPrice(symbol, a.v / a.q, a.c, s.asOf, s.broker)
}
/** Uzupełnia z innego raportu tego rachunku brakujący koszt nabycia (gdy ilość papieru się zgadza) i ISIN (gdy dla symbolu jest jeden). */
function fillCosts(into: Snapshot, from: Snapshot) {
  for (const p of into.positions) {
    if (!p.isin) {
      const isins = new Set(from.positions.filter(x => x.symbol === p.symbol && x.isin).map(x => x.isin))
      if (isins.size === 1) p.isin = [...isins][0]
    }
    if (p.cost !== null) continue
    const q = from.positions.find(x => x.symbol === p.symbol && Math.abs(x.quantity - p.quantity) < 1e-9 && x.cost !== null)
    if (q) p.cost = q.cost
  }
}

async function pdfText(file: File) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
  const pages: string[] = []
  for (let i = 1; i <= doc.numPages; i++) pages.push(linesFromItems((await (await doc.getPage(i)).getTextContent()).items as any))
  return pages.join('\n')
}

/** Szybkie rozpoznanie pliku przed importem – do listy „wybrane pliki”. */
export async function describeFile(file: File): Promise<{ label: string; ok: boolean }> {
  const name = file.name.toLowerCase()
  try {
    if (name.endsWith('.xlsx')) {
      const sheets = (await readXlsx(file)) as unknown as Sheet[]
      const r = resolveXtb(sheets, file.name, await getMeta<Aliases>('columnAliases', {}))
      if ('layout' in r) return { label: `XTB – historia rachunku ${xtbWrapper(sheets, r.layout.cash, file.name) ?? r.layout.currency} (${r.layout.number})`, ok: true }
      return { label: r.need.recognized ? 'XTB – inny układ kolumn: przy imporcie poproszę o potwierdzenie kolumn' : 'Excel – nie rozpoznałem formatu: przy imporcie zapytam, co to za plik', ok: true }
    }
    if (name.endsWith('.csv') || name.endsWith('.txt')) {
      const text = await decodeText(file)
      if (detectPkoOrders(text)) return { label: 'PKO – historia zleceń (przy imporcie zapytam o rachunek)', ok: true }
      const k = detectMbankCsv(text)
      return k ? { label: `mBank eMakler – historia ${k === 'transakcje' ? 'transakcji' : 'finansowa'}`, ok: true } : { label: 'CSV – według szablonu aplikacji', ok: true }
    }
    if (name.endsWith('.pdf')) {
      const t = await pdfText(file)
      if (detectPkoWycena(t)) return { label: 'PKO – wycena na dzień', ok: true }
      if (detectPkoRaport(t)) return { label: 'PKO – raport wyceny portfela', ok: true }
      if (detectPko(t)) return { label: 'PKO – raport instrumentów', ok: true }
      if (detectMbank(t)) return { label: 'mBank – portfel', ok: true }
      return { label: 'nieznany PDF – nie zostanie zaimportowany', ok: false }
    }
  } catch (e: any) { return { label: `nie da się odczytać pliku (${String(e?.message ?? e)})`, ok: false } }
  return { label: 'nieobsługiwany format', ok: false }
}

async function decodeText(file: File) {
  const buf = new Uint8Array(await file.arrayBuffer())
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { return new TextDecoder('windows-1250').decode(buf) }
}

/** Import wstrzymany przed jakąkolwiek zmianą danych – użytkownik decyduje (audyt #8). */
export class ImportNeedsDecision extends Error {
  /**
   * @param consent dokładny zakres, na który użytkownik się godzi (#50): rachunek, identyfikatory usuwanych wpisów, liczba wierszy źródłowych.
   * @param layout pełny układ pliku użyty przy ostrzeżeniu (zamrożony) – ponowienie importu używa tego samego układu, nie zgaduje od nowa i nie czyta ponownie zapamiętanego mapowania.
   */
  constructor(public file: File, public account: string, public label: string, public risk: XtbReplaceRisk,
    public consent: ReplaceConsent = { account, ids: [], raw: 0, sig: '', plan: '' }, public layout?: Partial<XtbLayout>, public remember?: boolean,
    /** Jak plik został odczytany w chwili ostrzeżenia – pokazywane na karcie, objęte zgodą. */
    public read?: ImportRead) {
    super(`import wstrzymany – mógłby usunąć dotychczasową historię rachunku ${label}: ${risk.reasons.join('; ')}`)
  }
}

/** Układ pliku nieznany albo niepewny: nic nie zapisano, użytkownik wskazuje format i kolumny. */
export class ImportNeedsMapping extends Error {
  constructor(public file: File, public sheets: Sheet[], public need: XtbNeed) {
    super(need.recognized ? `nie wszystkie kolumny rozpoznane (${need.reasons.join('; ')})` : 'nie rozpoznano formatu pliku')
  }
}

/** #71 (etap C): rachunek z pliku CSV, którego nie ma w aplikacji – do decyzji: nowy rachunek czy dopisanie do istniejącego ręcznego. */
export interface NewFileAccount { key: string; broker: string; number: string; rows: number; symbols: string[]
  /** Plik nie podaje numeru rachunku (PKO – historia zleceń): rachunek, do którego pasuje po stanie papierów – wybór domyślny na karcie. */
  suggest?: string
  /** Plik bez numeru rachunku: pytamy zawsze, a wyboru nie zapamiętujemy na przyszłe pliki. */
  noNumber?: boolean
  /** Ten rachunek z pliku był już dopisywany do innego rachunku, który zniknął albo trafił do archiwum: nowy rachunek policzyłby te same operacje drugi raz. */
  lost?: { key: string; label: string; archived?: string; ops: number }
  /**
   * #71 B: rachunek z pliku ISTNIEJE w aplikacji, a zapamiętane przypisanie kieruje ten plik na inny rachunek (`key`).
   * `overlap` – wiersze pliku, które już są zapisane na tamtym rachunku; `id` to identyfikator, jaki wiersz dostałby na rachunku z pliku.
   */
  conflict?: { key: string; label: string; archived?: string; ops: number; own: number; ownLabel: string; overlap: { row: number; text: string; id: string; onBoth: boolean; /** Dopasowanie do starszego wpisu z inną godziną (inna strefa czasowa) – niepewne. */ shifted?: boolean }[] }
  /**
   * #72: rachunek z pliku POWSTAŁ po wyświetleniu pytania (np. import w innej karcie), a wybór z karty wskazywał inny rachunek –
   * decyzja zapadła na nieaktualnym stanie. `overlap` – wiersze pliku już zapisane na nowo powstałym rachunku (`id` = identyfikator wiersza na nim).
   */
  appeared?: { label: string; ops: number; overlap: { row: number; text: string; id: string }[] }
  /**
   * #71: dopisanie tego rachunku z pliku do rachunku `key` zostało cofnięte, ale część operacji tam pozostała (pochodzenie niepewne).
   * Osobny wpis dla każdego takiego rachunku (po kilku cofnięciach może ich być kilka; przy starszym zapisie cofnięć – każdy rachunek
   * ze zbieżnymi wpisami). `overlap` – wiersze pliku zbieżne z pozostawionymi wpisami, o których jeszcze nie zdecydowano;
   * zapis gdzie indziej policzyłby je drugi raz.
   */
  left?: { key: string; label: string; overlap: { row: number; text: string; id: string }[] }[] }
export interface ManualTarget { key: string; label: string; /** Dzień ręcznego stanu, jeśli rachunek go ma (YYYY-MM-DD). */ stateAsOf?: string; positions: number; hasHistory: boolean }
/** Import wstrzymany przed zapisem: plik wskazuje nowy rachunek, a w aplikacji są rachunki dodane ręcznie – użytkownik wybiera cel. */
export class ImportNeedsAccount extends Error {
  /**
   * `seen` – zapamiętane przypisania rachunków z pliku w chwili wyświetlenia pytania (klucz bez wpisu = brak przypisania); karta odsyła je z decyzją (#72).
   * `existed` – rachunki z pliku, które w tej chwili istniały w aplikacji; pojawienie się innego przed zapisem unieważnia wybór (#72).
   */
  constructor(public file: File, public unknown: NewFileAccount[], public manual: ManualTarget[], public seen: Record<string, string | null> = {}, public existed: string[] = [],
    /** #71: wiersze pliku dla pytanych rachunków jako operacje (na rachunku z pliku) – do porównania wycen przed zapisem; nic nie jest zapisane. */
    public draft: Tx[] = []) {
    super(unknown.some(u => u.noNumber) ? 'plik nie podaje numeru rachunku – wskaż rachunek, którego dotyczy'
      : unknown.some(u => u.appeared) ? 'rachunek z pliku powstał w aplikacji po wyświetleniu pytania – wybierz jeszcze raz, gdzie zapisać operacje'
      : unknown.some(u => u.conflict) ? 'ten rachunek z pliku był wcześniej dopisywany do innego rachunku – wybierz, gdzie zapisać operacje'
      : unknown.some(u => u.left) ? 'po cofnięciu dopisania część operacji z tego pliku została na innym rachunku – wybierz, co zrobić ze zbieżnymi wierszami' : `plik wskazuje ${unknown.length === 1 ? 'nowy rachunek' : 'nowe rachunki'} – wybierz, czy to osobny rachunek, czy historia rachunku dodanego ręcznie`)
  }
}
/** #72: w trakcie importu inny import przypisał ten sam rachunek z pliku gdzie indziej. Nic z tego pliku nie zostało zapisane. */
export class ImportAliasConflict extends Error {
  constructor(public file: File, public account: string, public current: string, public wanted: string) {
    super(`w tym samym czasie inny import przypisał rachunek ${account} z pliku do „${current}”, a ten plik miał trafić na „${wanted}”. Nic nie zapisano – zaimportuj plik ponownie i wybierz rachunek`)
    this.name = 'ImportAliasConflict'
  }
}
/** Trwałe przekierowania rachunku z pliku na istniejący rachunek (meta 'accountAliases'): ponowny import trafia w to samo miejsce. */
export type AccountAliases = Record<string, string>
/**
 * #71 B: decyzje z karty sprzecznego przypisania (meta 'importChoices', w kopii).
 * `aliasKept` – rachunki z pliku, dla których użytkownik potwierdził dopisywanie do innego rachunku, mimo że rachunek z pliku istnieje.
 * `skipped` – identyfikatory wierszy pominiętych przy wyborze „osobno”, bo są już zapisane na dawnym celu: ponowny import ich nie dopisze.
 */
export interface ImportChoices { aliasKept: string[]; skipped: string[] }
const noChoices = (): ImportChoices => ({ aliasKept: [], skipped: [] })

/** Zgoda na zastąpienie starej historii dotyczy dokładnie tego rachunku i tych wpisów; każda zmiana ją unieważnia. */
/** `sig` – skrót TREŚCI usuwanych wpisów i wierszy źródłowych: zmiana kwoty lub daty pod tym samym identyfikatorem też unieważnia zgodę (#50). */
/** `plan` – skrót tego, co zostanie ZAPISANE w zamian: pełny rozwiązany układ pliku (arkusze, kolumny, numer, waluta) i treść nowej księgi.
 *  Zmiana waluty, mapowania kolumn albo treści pliku między ostrzeżeniem a potwierdzeniem unieważnia zgodę (#50, wariant A). */
export interface ReplaceConsent { account: string; ids: number[]; raw: number; sig: string; plan: string }
const sameScope = (a: ReplaceConsent, b: ReplaceConsent) => a.account === b.account && a.raw === b.raw && a.sig === b.sig && a.ids.length === b.ids.length && a.ids.every((x, i) => x === b.ids[i])
const sameConsent = (a: ReplaceConsent, b: ReplaceConsent) => sameScope(a, b) && !!a.plan && a.plan === b.plan
/** To, co widzi użytkownik na karcie ostrzeżenia: jak plik został odczytany. */
export interface ImportRead { number: string; currency: string; count: number; sheet: string }
/** Zapis wiersza niezależny od kolejności pól. */
const stable = (v: unknown): string => v && typeof v === 'object' && !Array.isArray(v)
  ? `{${Object.keys(v).sort().map(k => `${k}:${stable((v as any)[k])}`).join(',')}}` : Array.isArray(v) ? `[${v.map(stable).join(',')}]` : JSON.stringify(v) ?? 'undefined'
/** `force`: zgoda z karty wstrzymanego importu (ImportNeedsDecision.consent). Samo `true` nie wystarcza do usunięcia danych. */
export type ImportOptions = { force?: ReplaceConsent; layout?: Partial<XtbLayout>; remember?: boolean
  /** #71: decyzja z karty wyboru rachunku: rachunek z pliku → rachunek docelowy (ten sam klucz = nowy, osobny rachunek). */
  accounts?: AccountAliases
  /** #71 B: wiersze zbieżne z dawnym celem, które użytkownik jawnie uznał za odrębne operacje (identyfikatory z karty). */
  distinct?: string[]
  /** #72: przypisania rachunków widziane przy wyświetleniu karty (ImportNeedsAccount.seen) – zmiana od tej chwili przerywa zapis. */
  seen?: Record<string, string | null>
  /** #72: rachunki z pliku istniejące przy wyświetleniu karty (ImportNeedsAccount.existed) – powstanie rachunku od tej chwili wstrzymuje zapis na inny cel. */
  existed?: string[]
  /** Paczka kilku plików: kontrolę mBank z raportem robimy raz, po wszystkich (`MbankBatch.finish`). */
  batch?: MbankBatch
  /**
   * #72: rachunki docelowe, na których po dopisaniu pliku ma powstać bilans otwarcia z ręcznego stanu. Bilans i jego oznaczenie
   * zapisują się W TEJ SAMEJ transakcji co operacje, przypisanie i powiązanie – błąd w dowolnym kroku zostawia stan sprzed importu.
   */
  opening?: string[] }

/**
 * #72: bilans otwarcia rachunków `targets` liczony i zapisywany wewnątrz transakcji importu (te same reguły co „Utwórz bilans”:
 * operacje po korektach wpisów, uzgodnienie na chwilę raportu). `made` – rachunki, na których bilans powstał dopiero teraz.
 */
async function openingInTx(targets: string[]): Promise<{ changed: number; made: string[] }> {
  let changed = 0
  const made: string[] = []
  if (!targets.length) return { changed, made }
  const edits = await getMeta<Record<string, object>>('txEdits', {})
  for (const to of [...new Set(targets)]) {
    const snap = await db.snapshots.get(to)
    if (!snap) continue
    // odczyt w pętli: bilans poprzedniego rachunku jest już zapisany
    const raw = await db.tx.toArray()
    const tx = bookTx(raw.map(t => (t.extId && edits[t.extId] ? { ...t, ...safeEdit(edits[t.extId]), edited: true } as Tx : t)))
    const had = raw.some(t => t.account === to && t.source === 'opening')
    const c = openingChanges(snap, tx, true)
    const n = c.add.length + c.update.length + c.remove.length
    if (!n) continue
    if (c.remove.length) await db.tx.bulkDelete(c.remove)
    for (const u of c.update) await db.tx.update(u.id, u.changes)
    for (const t of c.add) if (!(await db.tx.where('extId').equals(t.extId!).count())) await db.tx.add(t)
    changed += n
    if (!had) made.push(to)
  }
  return { changed, made }
}

/** Identyfikatory wierszy CSV na rachunkach docelowych: skrót treści z rachunkiem i licznik wystąpień identycznych wierszy (#2 A). */
function csvIds(rows: CsvRow[], target: (key: string) => string): { account: string; k: number; extId: string; legacy: string; deviceId?: string; deviceLegacy?: string }[] {
  const seen = new Map<string, number>(), seenDev = new Map<string, number>()
  return rows.map(r => {
    const account = target(`${r.broker}|${r.number}`)
    const base = hash([account, r.date, r.type, r.symbol, r.quantity, r.price, r.amount, r.currency, r.fee].join('|'))
    const k = (seen.get(base) ?? 0) + 1
    seen.set(base, k)
    const out = { account, k, extId: `csv2:${base}:${k}`, legacy: 'csv:' + hash([account, r.date, r.type, r.symbol, r.quantity, r.price, r.amount].join('|')) }
    if (!r.dateDevice) return out
    // #52: identyfikatory, jakie ten wiersz dostał przy imporcie sprzed reguły czasu polskiego na tym urządzeniu (data w strefie urządzenia)
    const dev = hash([account, r.dateDevice, r.type, r.symbol, r.quantity, r.price, r.amount, r.currency, r.fee].join('|'))
    const kd = (seenDev.get(dev) ?? 0) + 1
    seenDev.set(dev, kd)
    return { ...out, deviceId: `csv2:${dev}:${kd}`, deviceLegacy: 'csv:' + hash([account, r.dateDevice, r.type, r.symbol, r.quantity, r.price, r.amount].join('|')) }
  })
}
/** Treść operacji bez daty – do rozpoznania tej samej operacji zapisanej z inną godziną (#52). */
const contentKey = (t: Pick<Tx, 'account' | 'type' | 'symbol' | 'quantity' | 'price' | 'amount' | 'currency' | 'fee'>) => [t.account, t.type, t.symbol ?? '', t.quantity, t.price, t.amount, t.currency, t.fee].join('|')
/** Największa różnica między czasem polskim a dowolną strefą świata; strefy różnią się o wielokrotność kwadransa. */
const ZONE_SPAN_MS = 14 * 3_600_000, QUARTER_MS = 900_000
/** Starszy wpis CSV (sprzed reguły czasu polskiego): jego godzina mogła zależeć od strefy urządzenia, na którym go zaimportowano. */
const zoneUnsure = (t: Tx) => t.source === 'csv' && t.clock !== 'pl'
/** Czy `t` może być tym samym wierszem zapisanym w innej strefie: różnica godzin do 14 h, wielokrotność kwadransa. */
const zoneShift = (t: Tx, date: string) => { const d = Math.abs(Date.parse(t.date) - Date.parse(date)); return d > 0 && d <= ZONE_SPAN_MS && d % QUARTER_MS === 0 }

/** #243: chwila otwarcia otwartej sprawy „cały plik” tego błędnego pliku – zapamiętywana przy wskazywaniu poprawki. */
export async function openedStamp(file: string, print: string): Promise<string | undefined> {
  const [i] = resolvedWholeFile(await db.issues.filter(x => x.file === file).toArray(), { file, print })
  return i && openedAt(i)
}

/** 05/#230/#240: zamyka otwartą sprawę „cały plik” tego błędnego pliku (nazwa i odcisk zawartości) – wywoływane tylko, gdy użytkownik wskazał poprawiony plik z komunikatu o błędzie.
 *  Zwraca true, gdy sprawa tego pliku nadal jest otwarta (otwarta później niż powiązanie, #243). */
export async function closeWholeFile(failed: FailedFile) {
  const at = new Date().toISOString()
  return db.transaction('rw', db.issues, async () => {
    const rows = await db.issues.filter(x => x.file === failed.file).toArray()
    const closing = resolvedWholeFile(rows, failed)
    for (const i of closing) await db.issues.update(i.id!, reimportClose(i, at))
    return resolvedWholeFile(rows, { file: failed.file, print: failed.print }).length > closing.length
  })
}

export async function importFile(file: File, opt: ImportOptions = {}): Promise<string> {
  const name = file.name.toLowerCase()
  if (name.endsWith('.xlsx')) {
    const sheets = (await readXlsx(file)) as unknown as Sheet[]
    const aliases = await getMeta<Aliases>('columnAliases', {})
    const res = resolveXtb(sheets, file.name, aliases, opt.layout)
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
      const stale = !!opt.force && !sameConsent(opt.force, consent)
      if (risk.reasons.length || stale) {
        if (!opt.force || stale) {
          if (opt.force) risk.reasons.unshift(opt.force.account !== accountKey
            ? `zgoda dotyczyła rachunku ${opt.force.account.replace('XTB|', '')}, a plik wskazuje ${l.number}`
            : !sameScope(opt.force, consent) ? 'dane rachunku zmieniły się od chwili wyświetlenia ostrzeżenia'
            : 'plik albo sposób jego odczytu (waluta, kolumny) zmienił się od chwili wyświetlenia ostrzeżenia – zgoda dotyczyła innej treści')
          // wariant B: karta dostaje pełny rozwiązany układ – ponowienie nie czyta mapowania kolumn drugi raz;
          // układ rozpoznany automatycznie nie jest przy tym zapamiętywany jako ręczne mapowanie
          throw new ImportNeedsDecision(file, accountKey, label, risk, consent, res.layout, opt.layout ? opt.remember : false,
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
    if (opt.layout && opt.remember !== false) {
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
  if (name.endsWith('.pdf')) {
    const t = await pdfText(file)
    if (detectPkoWycena(t)) {
      const w = parsePkoWycena(t), s = w.snapshot
      const n = await atomic(async () => {
        const account = await ensureAccount('PKO', s.number)
        await saveSnapshot(s)
        return recordIssues(file.name, 'PKO', account, w.problems)
      })
      return `PKO: wycena na ${s.asOf.slice(0, 10)}, ${s.positions.length} pozycji${s.cash !== undefined ? `, środki ${s.cash.toFixed(2)} PLN` : ''}${issuesNote(n)}`
    }
    if (detectPkoRaport(t)) {
      const r = parsePkoRaport(t)
      const n = await atomic(async () => {
        const account = await ensureAccount('PKO', r.number)
        if (r.days.length) await db.valuations.bulkPut(r.days.map(d => ({ ...d, account })))
        return recordIssues(file.name, 'PKO', account, r.problems)
      })
      return r.days.length
        ? `PKO: dzienna wycena ${r.from}–${r.to}, ${r.days.length} dni (bez operacji – wpłaty i zakupy są w historii operacji)${issuesNote(n)}`
        : `PKO: raport wyceny ${r.from}–${r.to} jest pusty (brak danych w tym okresie – rachunek mógł jeszcze nie istnieć)`
    }
    const s = detectPko(t) ? parsePko(t) : detectMbank(t) ? parseMbank(t) : null
    if (!s) throw new Error('Nieznany PDF (obsługiwane: PKO Supermakler – wycena na dzień, raport wyceny portfela, raport instrumentów; mBank eMakler – portfel).')
    let note = '', later = ''
    await atomic(async () => {
    await ensureAccount(s.broker, s.number, s.positions.some(p => p.section?.includes('IKE')) ? 'IKE' : 'Zwykły')
    await saveSnapshot(s)
    // #10: zapis raportu uruchamia tę samą kontrolę co import historii – gdy historia transakcji sięga daty raportu
    if (s.broker === 'mBank') {
      const cur = await db.snapshots.get(s.account)
      const txs = await db.tx.where('account').equals(s.account).toArray()
      // w paczce kontrolę robimy po zapisaniu wszystkich plików – historia z tej samej paczki może jeszcze nie być w bazie
      if (cur && cur.asOf === s.asOf && opt.batch) later = s.account
      else if (cur && cur.asOf === s.asOf && txs.some(t => (t.type === 'BUY' || t.type === 'SELL') && t.date.slice(0, 10) >= s.asOf.slice(0, 10))) {
        const mism = await mbankMismatches(s.account)
        const n = await recordIssues(file.name, 'mBank', s.account, mism, { account: s.account, positions: true, cash: false })
        note = (mism.length ? `; ${mism.length} różnic z historią transakcji` : '; zgodne z historią transakcji') + issuesNote(n)
      }
    }
    })
    if (later) opt.batch!.noteReport(later, file.name)
    return `${s.broker}: raport portfela z ${s.asOf.slice(0, 10)}, ${s.positions.length} pozycji${note}`
  }
  if (name.endsWith('.csv') || name.endsWith('.txt')) {
    const buf = new Uint8Array(await file.arrayBuffer())
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { text = new TextDecoder('windows-1250').decode(buf) }
    if (detectPkoOrders(text)) return importPkoOrders(text, file, opt.accounts, opt.opening)
    if (detectMbankCsv(text)) return importMbank(text, file.name, opt.batch)
    const rows = parseCsv(text)
    const batch = hash(text)
    let n = 0, same = 0, warn = 0, skipped = 0, held = 0, opened = 0
    // #71 C: nowy rachunek z pliku może być historią rachunku dodanego ręcznie – pytamy przed zapisem, a odpowiedź pamiętamy
    const route = await routeAccounts(file, rows, opt.accounts, opt.distinct, opt.seen, opt.existed)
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
      const wanted = (opt.opening ?? []).filter(to => route.moved.some(([, t]) => t === to))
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
  throw new Error(`${file.name}: nieobsługiwany format`)
}

/**
 * Ustala rachunek docelowy dla każdego rachunku z pliku CSV (#71 C i B). Rzuca ImportNeedsAccount, gdy potrzebna jest decyzja.
 * Jawna decyzja z karty (`decided`) ma pierwszeństwo przed wszystkim, także przed istnieniem rachunku z pliku.
 * Zapamiętane przypisanie zmienia się tylko po jawnej decyzji.
 */
async function routeAccounts(file: File, rows: CsvRow[], decided: AccountAliases = {}, distinct: string[] = [], seen: Record<string, string | null> = {}, existed?: string[]) {
  const accounts = await db.accounts.toArray(), have = new Map(accounts.map(a => [a.key, a]))
  const saved = await getMeta<AccountAliases>('accountAliases', {})
  const choices = { ...noChoices(), ...(await getMeta<Partial<ImportChoices>>('importChoices', {})) }
  const inFile = new Map<string, NewFileAccount>()
  for (const r of rows) {
    const key = `${r.broker}|${r.number}`
    const e: NewFileAccount = inFile.get(key) ?? { key, broker: r.broker, number: r.number, rows: 0, symbols: [] }
    e.rows++; if (r.symbol && !e.symbols.includes(r.symbol)) e.symbols.push(r.symbol)
    inFile.set(key, e)
  }
  // przekierowanie działa tylko na istniejący, niezarchiwizowany rachunek; inaczej wracamy do pytania
  const valid = (to: string | undefined) => !!to && !!have.get(to) && !have.get(to)!.archived
  /** Wiersze rachunku `key` z pliku, które są już zapisane na rachunku `other` (ten sam skrót treści liczony z tamtym rachunkiem). */
  const overlapWith = async (key: string, other: string) => {
    const mine = csvIds(rows, k => k), theirs = csvIds(rows, k => (k === key ? other : k))
    const idx = rows.map((_, i) => i).filter(i => `${rows[i].broker}|${rows[i].number}` === key)
    const found = new Set((await db.tx.where('extId').anyOf(idx.flatMap(i => [theirs[i].extId, theirs[i].legacy, mine[i].extId, mine[i].legacy])).toArray()).map(t => t.extId!))
    const exact = (i: number) => found.has(theirs[i].extId) || (theirs[i].k === 1 && found.has(theirs[i].legacy))
    // #71/#52: starsze wpisy na tamtym rachunku mogły zostać zapisane w innej strefie czasowej (np. kopia z innego urządzenia) –
    // ta sama treść z godziną przesuniętą o strefę liczy się jako możliwe powtórzenie; każdy zapisany wpis najwyżej dla jednego wiersza
    const older = new Map<string, Tx[]>()
    for (const t of await db.tx.where('account').equals(other).toArray()) if (zoneUnsure(t) && !found.has(t.extId!)) { const k = contentKey(t); older.set(k, [...(older.get(k) ?? []), t]) }
    const used = new Set<number>()
    const twin = (i: number) => { const t = (older.get(contentKey({ ...rows[i], account: other })) ?? []).find(x => !used.has(x.id!) && zoneShift(x, rows[i].date)); if (t) used.add(t.id!); return t }
    return idx.flatMap(i => { const r = rows[i], hit = exact(i), tw = hit ? undefined : twin(i)
      if (!hit && !tw) return []
      return [{ row: i + 2, id: mine[i].extId,
        text: `${r.date.slice(0, 10)} ${r.type} ${r.symbol ?? ''} ${r.quantity || ''} ${r.quantity ? '× ' + r.price : ''} ${r.amount || ''} ${r.currency}`.replace(/\s+/g, ' ').trim()
          + (tw ? ` (zapisany z inną godziną: ${tw.date.slice(0, 16).replace('T', ' ')} UTC)` : ''),
        onBoth: found.has(mine[i].extId) || (mine[i].k === 1 && found.has(mine[i].legacy)), ...(tw ? { shifted: true } : {}) }] })
  }
  const rowText = (r: CsvRow) => `${r.date.slice(0, 10)} ${r.type} ${r.symbol ?? ''} ${r.quantity || ''} ${r.quantity ? '× ' + r.price : ''} ${r.amount || ''} ${r.currency}`.replace(/\s+/g, ' ').trim()
  /** Wiersze rachunku `key` z pliku, które są już zapisane na nim samym; `as` – identyfikator, jaki wiersz dostałby na rachunku `to`. */
  const onOwn = async (key: string, to: string = key) => {
    const mine = csvIds(rows, k => k), theirs = to === key ? mine : csvIds(rows, k => (k === key ? to : k))
    const idx = rows.map((_, i) => i).filter(i => `${rows[i].broker}|${rows[i].number}` === key)
    const found = new Set((await db.tx.where('extId').anyOf(idx.flatMap(i => [mine[i].extId, mine[i].legacy])).toArray()).map(t => t.extId!))
    return idx.filter(i => found.has(mine[i].extId) || (mine[i].k === 1 && found.has(mine[i].legacy))).map(i => ({ row: i + 2, id: mine[i].extId, as: theirs[i].extId, text: rowText(rows[i]) }))
  }
  /** #72: karta pytała o ten rachunek z pliku, gdy go jeszcze nie było w aplikacji. */
  const askedBefore = (key: string) => existed !== undefined && key in seen && !existed.includes(key)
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
      const settled = (o: { row: number; id: string }) => decidedBefore.has(at ? at[o.row - 2].extId : o.id)
      const open = found.map(f => ({ key: f.key, label: f.label, overlap: f.ov.filter(o => !settled(o)).map(({ row, id, text }) => ({ row, id, text })) })).filter(f => f.overlap.length)
      if (open.length && pick === undefined) { e.left = open; unknown.push(e); continue }
      if (pick !== undefined && found.length) {
        // zapis na rachunku z pliku albo na innym rachunku: zbieżne wiersze tylko po jawnym potwierdzeniu
        const there = pick === key ? undefined : csvIds(rows, k => (k === key ? pick : k))
        for (const f of found) for (const o of f.ov) if (!distinct.includes(o.id)) skipIds.set(there ? there[o.row - 2].extId : o.id, f.label)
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
    const draft = rows.filter(r => asked.has(`${r.broker}|${r.number}`)).map(r => { const { broker, number, signFixed: _f, dateDevice: _d, ...rest } = r; return { ...rest, account: `${broker}|${number}`, source: 'csv' } as Tx })
    throw new ImportNeedsAccount(file, unknown, targets, Object.fromEntries(unknown.map(u => [u.key, saved[u.key] ?? null])), unknown.filter(u => have.has(u.key)).map(u => u.key), draft)
  }
  for (const e of unknown) map.set(e.key, e.key) // nie ma rachunków ręcznych – jak dotąd: nowy rachunek bez pytania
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
      if (JSON.stringify(merged) !== JSON.stringify({ aliasKept: [...now.aliasKept].sort(), skipped: [...now.skipped].sort() })) await setMeta('importChoices', merged)
    },
  }
}

/** PKO „Historia zleceń”: plik nie ma numeru rachunku, więc rachunek wskazuje użytkownik (chyba że te zlecenia już są w aplikacji). */
async function importPkoOrders(text: string, file: File, decided: AccountAliases = {}, opening: string[] = []): Promise<string> {
  const f = parsePkoOrders(text)
  if (!f.tx.length && !f.problems.length) return `PKO (historia zleceń): brak wykonanych zleceń – pominięto ${f.skipped} niewykonanych, nic nie zapisano`
  const ids = f.tx.map(t => t.extId!)
  const fileKey = `PKO|zlecenia-${hash(ids.join(',')).slice(0, 6)}`
  const had = await db.tx.where('extId').anyOf(ids).toArray()
  const owners = [...new Set(had.map(t => t.account))]
  if (owners.length > 1) throw new Error('zlecenia z tego pliku są już zapisane na więcej niż jednym rachunku – usuń błędnie dopisane operacje i zaimportuj plik ponownie')
  const accounts = (await db.accounts.toArray()).filter(a => a.broker === 'PKO' && !a.archived)
  let account = owners[0] ?? decided[fileKey]
  if (account && account !== fileKey && !accounts.some(a => a.key === account) && !owners.length) account = undefined as any
  if (!account) {
    if (!accounts.length) account = fileKey
    else {
      const snaps = new Map((await db.snapshots.toArray()).map(x => [x.account, x]))
      const targets: ManualTarget[] = []
      // plik pasuje do rachunku, gdy każdy walor, który po zleceniach powinien zostać, jest w ostatnim stanie w tej samej liczbie
      const left = Object.entries(f.net).filter(([, q]) => Math.abs(q) > 1e-9)
      const fits: string[] = []
      for (const a of accounts) {
        const sn = snaps.get(a.key)
        targets.push({ key: a.key, label: a.label, stateAsOf: sn?.asOf.slice(0, 10), positions: sn?.positions.length ?? 0, hasHistory: (await db.tx.where('account').equals(a.key).count()) > 0 })
        if (sn && left.length && left.every(([s, q]) => Math.abs(sn.positions.filter(p => p.symbol === s).reduce((x, p) => x + p.quantity, 0) - q) < 1e-6)) fits.push(a.key)
      }
      throw new ImportNeedsAccount(file, [{ key: fileKey, broker: 'PKO', number: 'bez numeru (historia zleceń)', rows: f.tx.length, symbols: Object.keys(f.net), noNumber: true, suggest: fits.length === 1 ? fits[0] : undefined }], targets)
    }
  }
  let added = 0, n = 0, opened = 0
  await atomic(async () => {
    const have = new Set(had.map(t => t.extId))
    const fresh = f.tx.filter(t => !have.has(t.extId)).map(t => ({ ...t, account, file: file.name }) as Tx)
    await assertNotArchived(account, fresh.length)
    if (account === fileKey) await ensureAccount('PKO', fileKey.slice(4))
    await db.tx.bulkAdd(fresh)
    added = fresh.length
    n = await recordIssues(file.name, 'PKO', account, f.problems, undefined, coverOf([...f.tx.map(t => t.date), ...f.problems.map(p => p.date)]))
    // #72: uzupełnienie reszty rachunku bilansem otwarcia – razem z operacjami albo wcale
    if (opening.includes(account)) opened = (await openingInTx([account])).changed
  })
  const label = (await db.accounts.get(account))?.label ?? account
  return `PKO (historia zleceń ${f.from}–${f.to}) → ${label}: ${added} nowych operacji (z ${f.tx.length}), pominięto ${f.skipped} zleceń bez wykonania${f.partial ? `, ${f.partial} wykonane częściowo` : ''}. Uwaga: plik nie ma cen wykonania, prowizji, wpłat ani obligacji – cena = limit zlecenia, dzień = ważność zlecenia${issuesNote(n)}${opened ? '; pozostałe pozycje i wolne środki uzupełniono bilansem otwarcia z raportu' : ''}`
}

/**
 * Historie mBanku z jednej paczki plików. Kontrola w trakcie paczki porównywałaby raport z niepełną historią (kolejność lat),
 * więc zbieramy rachunki z historią transakcji albo raportem i sprawdzamy każdy raz na końcu – także gdy paczka została przerwana.
 */
export class MbankBatch {
  /** Rachunek → plik historii transakcji o najpóźniejszym końcu zakresu. */
  private read = new Map<string, { file: string; to: string }>()
  /** Rachunek → raport PDF z paczki (sam raport wystarcza, gdy zapisana historia sięga jego daty). */
  private reports = new Map<string, string>()
  noteReport(account: string, file: string) { this.reports.set(account, file) }
  note(account: string, file: string, to: string) { const cur = this.read.get(account); if (!cur || to > cur.to) this.read.set(account, { file, to }) }
  async finish(): Promise<string[]> {
    const out: string[] = []
    for (const account of new Set([...this.read.keys(), ...this.reports.keys()])) {
      const history = this.read.get(account), report = this.reports.get(account)
      let day = '', mism: ImportProblem[] = [], n = 0
      await atomic(async () => {
        const snap = await db.snapshots.get(account)
        // tylko pełny zakres: historia musi sięgać daty raportu, inaczej to nie kontrola (#10 B)
        if (!snap) return
        const asOf = snap.asOf.slice(0, 10)
        let file = history && history.to >= asOf ? history.file : undefined
        // ta sama reguła co dla pojedynczego raportu: zapisane transakcje sięgają daty raportu
        if (!file && report && (await db.tx.where('account').equals(account).toArray()).some(t => (t.type === 'BUY' || t.type === 'SELL') && t.date.slice(0, 10) >= asOf)) file = report
        if (!file) return
        day = snap.asOf.slice(0, 10)
        mism = await mbankMismatches(account)
        n = await recordIssues(file, 'mBank', account, mism, { account, positions: true, cash: false })
      })
      if (day) out.push(`mBank …${account.slice(-4)}: ${mism.length ? `${mism.length} różnic z raportem z ${day}${issuesNote(n)}` : `historia zgodna z raportem z ${day}`}`)
    }
    this.read.clear(); this.reports.clear()
    return out
  }
}

async function importMbank(text: string, fileName: string, batch?: MbankBatch): Promise<string> {
  const f = parseMbankCsv(text)
  const account = `mBank|${f.number}`
  let added = 0, n = 0, mism: ImportProblem[] = [], ran = false
  let snap: Snapshot | undefined
  await atomic(async () => {
    const have = new Set((await db.tx.where('account').equals(account).toArray()).map(t => t.extId))
    const fresh = f.tx.filter(t => !have.has(t.extId))
    await assertNotArchived(account, fresh.length)
    await ensureAccount('mBank', f.number, f.ikze ? 'IKZE' : 'Zwykły')
    await db.tx.bulkAdd(fresh)
    added = fresh.length
    // Stare dywidendy mają tylko ISIN: nazwę bierzemy z nowszych wpisów tego samego papieru.
    const all = await db.tx.where('account').equals(account).toArray()
    const before = new Map(all.map(t => [t.id, t.symbol]))
    for (const t of fillDividendNames(all)) if (before.get(t.id) !== t.symbol) await db.tx.update(t.id!, { symbol: t.symbol })
  snap = await db.snapshots.get(account)
  // Porównanie tylko dla pełnego zakresu – brak kontroli to nie jest zgodność (#10 B).
  ran = !batch && !!snap && f.kind === 'transakcje' && f.to >= snap.asOf.slice(0, 10)
  mism = ran ? await mbankMismatches(account) : []
  // #230: historia transakcji i historia finansowa mają tę samą nazwę eksportu – błąd wiersza niesie rodzaj i zamyka go tylko plik tego samego rodzaju
  n = await recordIssues(fileName, 'mBank', account, [...f.unknown.map(p => ({ ...p, kind: f.kind })), ...mism], ran ? { account, positions: true, cash: false } : undefined, coverOf([...f.tx.map(t => t.date), ...f.unknown.map(p => p.date)]), f.kind)
  })
  if (f.kind === 'transakcje') batch?.note(account, fileName, f.to)
  const label = f.kind === 'transakcje' ? 'historia transakcji' : 'historia finansowa'
  const check = !snap || (batch && f.kind === 'transakcje') ? '' : ran ? (mism.length ? `; ${mism.length} różnic z raportem z ${snap.asOf.slice(0, 10)}` : `; zgodne z raportem z ${snap.asOf.slice(0, 10)}`)
    : f.kind === 'transakcje' ? `; zgodności z raportem z ${snap.asOf.slice(0, 10)} nie sprawdzono – historia kończy się ${f.to}` : ''
  return `mBank ${f.ikze ? 'IKZE ' : ''}(${label} ${f.from}–${f.to}): ${added} nowych operacji (z ${f.tx.length}), pominięto ${f.skipped} blokad/rozliczeń${check}${issuesNote(n)}`
}

/** Liczba papierów z historii NA CHWILĘ RAPORTU vs raport mBanku – ten sam moment odcięcia co uzgodnienie na pulpicie (#10). */
async function mbankMismatches(account: string): Promise<ImportProblem[]> {
  const snap = await db.snapshots.get(account)
  if (!snap) return []
  const all = await db.tx.where('account').equals(account).toArray()
  const { qty } = mbankPosition(all.filter(t => t.date <= snap.asOf))
  const rep: Record<string, number> = {}
  for (const p of snap.positions) rep[p.symbol] = (rep[p.symbol] ?? 0) + p.quantity
  const diffs = [...new Set([...Object.keys(qty), ...Object.keys(rep)])].filter(s => Math.abs((qty[s] ?? 0) - (rep[s] ?? 0)) > 1e-6)
  const known = new Set(all.map(t => t.symbol))
  return diffs.map(s => {
    const base = { where: `raport portfela PDF z ${snap.asOf.slice(0, 10)}`, symbol: s, raw: `${s}: z historii ${qty[s] ?? 0}, w raporcie ${rep[s] ?? 0}`, level: 'mismatch' as const }
    return !known.has(s) && (rep[s] ?? 0) > 0
      ? { ...base, reason: 'papier jest w raporcie, ale historia nie ma żadnej operacji na nim – prawdopodobnie wydzielenie lub przydział', proposal: spinOffProposal(s, rep[s], snap.asOf, 'PLN') }
      : { ...base, reason: 'ilość z historii transakcji różni się od raportu – np. podział spółki, przeniesienie papierów albo brak części historii' }
  })
}
