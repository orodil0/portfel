import { csvFile } from './core/csvOut'
import { isAssetId, symLabel } from './core/assetId'
import { AssetIdsCard } from './ui/AssetIds'
import { createPortal } from 'react-dom'
import { dividendPayback } from './core/dividendPayback'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { activeAccounts, newAccountKey, accountCurrency, viewCurrency } from './core/accounts'
import { accountState, type AccountState } from './core/accountState'
import { FLIPPABLE, fromLocalInput, oppositeSign, signedAmount, splitCashFields, toLocalInput, txProblems } from './core/validate'
import { SignCheckCard } from './ui/SignCheck'
import { YearEdgeCard } from './ui/YearEdge'
import { buildManualReport, foreignPrevious, rowsFrom, snapshotPrices, type ManualRow } from './core/manualReport'
import { db, exportAll, localCounts, wipe, getMeta, setMeta } from './db'
import { cleanupTrials, restoreBackup } from './restore'
import { useSort } from './ui/sort'
import { BackupInfo, BackupOutcome, BackupReminder, runBackup, usePersist } from './ui/Backup'
import { checkBackup, SETTING_LABEL, SETTINGS_KEYS, type BackupCheck, type TableName } from './core/backup'
import { buildModel, modelInputs, createOpening, reconcile, reconIssues, syncOpenings, useLive, type Model, type ReconRow, type TxEdit } from './model'
import { TEMPLATE } from './core/parsers/csv'
import { TX_PL, TX_TYPES, WRAPPERS, type Wrapper, type Account, type ImportIssue, type Tx, type TxType } from './core/types'
import { zl, n2, qty, pct, date, sign, inCcy } from './fmt'
import { reloadForNewVersion } from './reload'
import { performance } from './core/performance'
import type { Holding } from './core/tax'
import { QuotesStatus, useQuotes } from './ui/Quotes'
import { UpdateBar, useNewVersion, VersionCard } from './ui/Update'
import { offerUndo, UndoBar } from './ui/Undo'
import { Dividends } from './ui/Dividends'
import { Dashboard } from './ui/Dashboard'
import { ColumnMappingCard, type MappingHeld } from './ui/ColumnMapping'
import { CapitalCard } from './ui/Capital'
import { AmbiguousPrices, MissingCosts, MissingPrices, PriceList, saveReportCost, StaleRates, SuspectPrices } from './ui/Prices'
import { costKey } from './core/reports'
import { assets, isBond, scopeKeep, scopeOptions } from './core/view'
import { defaultAccount } from './core/txDefaults'
import { closedPositions, currencyExposure } from './core/exposure'
import { reportState } from './core/reports'
import { CLS_VERIFIED, classify, type Cls } from './core/classify'
import type { Performance } from './core/performance'
import { contributions, paidKey, savings, type ManualPaid, OKI, PIT_RATES, SOURCES, VERIFIED, LIMITS, IKZE_EXIT, okiKind, okiTax, simulate, allocate, limitFor, type OkiKind } from './core/wrappers'

type Tab = 'portfel' | 'podatek' | 'optymalizacja' | 'opakowania' | 'transakcje' | 'wiecej'
const TABS: [Tab, string, string][] = [['portfel', 'Portfel', '◔'], ['podatek', 'Podatek', '%'], ['optymalizacja', 'Optymalizuj', '⇅'], ['opakowania', 'IKE/IKZE', '☂'], ['transakcje', 'Transakcje', '≡'], ['wiecej', 'Więcej', '⋯']]
const YEAR = new Date().getFullYear()
let buildSeq = 0  // tylko najnowsze przeliczenie trafia na ekran

function download(name: string, text: string, type = 'text/plain') {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type }))
  a.download = name; a.click(); URL.revokeObjectURL(a.href)
}

/** Plik kopii zapasowej; datę i stan danych zapamiętujemy dopiero po potwierdzonym zapisie (A05, #135). */
const downloadBackup = (prefix = 'portfel') => runBackup(prefix)

/** Rachunki bez kursu waluty (#57): pokazujemy to, co wiemy, w walucie źródłowej – bez przeliczenia na zł. */
function UnpricedCard({ m }: { m: Model }) {
  if (!m.unpriced.length) return null
  return (
    <div className="card warn">
      <b>Bez przeliczenia na zł: {m.unpriced.map(u => u.label).join(', ')}</b>
      <p className="small">Brakuje kursu waluty, więc te rachunki nie wchodzą do wartości, wyniku ani podatku poniżej. Pozostałe rachunki są policzone normalnie.
        Gdy kurs wróci (internet albo kurs zapasowy w zakładce Więcej), kwoty przeliczą się same – bez ponownego importu.</p>
      {m.unpriced.map(u => (
        <div key={u.account} className="small">
          <b>{u.label}</b> <span className="muted">– {u.reason}</span>
          <ul>{u.items.map((x, i) => <li key={i}>{x.what}: <span className="num">{x.currency ? `${n2(x.amount)} ${x.currency}` : `${qty(x.amount)} szt.`}</span></li>)}
            {!u.items.length && <li className="muted">brak pozycji i środków</li>}</ul>
        </div>
      ))}
    </div>
  )
}

/** A03: odstęp, w którym kolejne zmiany danych łączą się w jedno przeliczenie. */
const REBUILD_DELAY_MS = 150
export default function App() {
  const [tab, setTab] = useState<Tab>('portfel')
  const [model, setModel] = useState<Model | null>(null)
  const [busy, setBusy] = useState(false)
  /** Miejsce na pasek widoku na samej górze strony (nad nagłówkiem i komunikatami). */
  const [topbar, setTopbar] = useState<HTMLElement | null>(null)
  const [err, setErr] = useState<string | null>(null)
  // nowa wersja interfejsu: belka na samej górze, kropka przy „Więcej”, szczegóły w kafelku „Wersja aplikacji”
  const newVersion = useNewVersion()
  // #57: gdy przeliczenie się nie uda, na ekranie zostaje ostatnie udane – z wyraźną godziną, żeby stare kwoty nie udawały bieżących
  const [built, setBuilt] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const accepted = useLive(() => getMeta('accepted', false))
  // przelicz przy każdej zmianie danych
  // #70: obserwator oddaje odczytane dane – przeliczenie korzysta z nich zamiast czytać historię drugi raz
  const stamp = useLive(modelInputs)
  const hadModel = useRef(false)
  // #20: pozostałości po przerwanym próbnym odtworzeniu kopii (zamknięta karta) usuwamy przy starcie
  useEffect(() => { void cleanupTrials() }, [])
  useEffect(() => {
    if (stamp === undefined) return
    const id = ++buildSeq
    setBusy(true)
    // A03: seria zmian danych (import, notowania, kilka zapisów pod rząd) daje jedno przeliczenie, nie jedno na każdy zapis
    const timer = setTimeout(() => {
      buildModel(db, stamp).then(m => { if (id === buildSeq) { setModel(m); setErr(null); setStale(false); setBuilt(new Date().toISOString()) } })
        .catch(e => { if (id === buildSeq) { setErr(String(e)); setStale(true) } }).finally(() => { if (id === buildSeq) setBusy(false) })
    }, hadModel.current ? REBUILD_DELAY_MS : 0)
    hadModel.current = true
    return () => clearTimeout(timer)
  }, [stamp])

  // raz na sesję: bieżące ceny pozycji z dziennego pliku notowań
  useQuotes(model ? [...new Set(model.holdings.map(h => h.symbol))] : null)
  // bilans otwarcia uzgadniany z raportem na chwilę raportu po każdej zmianie danych (bez podwajania po imporcie historii)
  useEffect(() => { if (model) syncOpenings().catch(e => setErr(String(e))) }, [model])

  const empty = model && model.tx.length === 0 && model.snapshots.length === 0 && model.accounts.size === 0
  // A04: gdy są już dane (po pierwszym imporcie albo wpisie), prosimy przeglądarkę o trwałe przechowywanie
  usePersist(!!model && !empty)
  if (accepted === undefined) return null
  if (!accepted) return <Welcome />

  return (
    <div className={'app' + (newVersion ? ' has-update' : '')}>
      <UpdateBar next={newVersion} />
      <div ref={setTopbar} style={{ display: 'contents' }} />
      <header><h1>Portfel</h1>{busy && <span className="muted small">liczę…</span>}</header>
      {err && <div className="card warn">{err}{err.includes('Brak kursu') && <p className="small">Nie udało się pobrać kursów NBP. Sprawdź internet albo ustaw kursy zapasowe w zakładce Więcej.</p>}
        {stale && model && built && <p className="small"><b>Widzisz ostatnie udane wyliczenie z {date(built)}, godz. {new Date(built).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}.</b> Dane zmieniły się od tego czasu – kwoty poniżej mogą być nieaktualne.</p>}</div>}
      <main>
        <ImportLog />
        <SettingsCheckBanner />
        {model && !empty && <BackupReminder dep={model} onBackup={async () => { await downloadBackup() }} />}
        <BackupOutcome />
        {model && <UnpricedCard m={model} />}
        {tab === 'wiecej' ? null : empty ? <Onboarding onManual={() => { openAccountForm = true; setTab('wiecej') }} /> : !model ? <p className="muted">Wczytuję…</p> : (
          <>
            {tab === 'portfel' && <Portfolio m={model} topbar={topbar} />}
            {tab === 'podatek' && <TaxView m={model} />}
            {tab === 'optymalizacja' && <Optimize m={model} />}
            {tab === 'opakowania' && <Wrappers m={model} />}
            {tab === 'transakcje' && <Transactions m={model} />}
          </>
        )}
        {/* jedno stałe miejsce w drzewie: zakładka nie jest montowana od nowa, gdy model skończy się liczyć (podgląd kopii i wpisane pola zostają) */}
        {tab === 'wiecej' && <More m={model ?? null} newVersion={newVersion} />}
      </main>
      <UndoBar />
      <nav className="tabbar">
        {TABS.map(([k, label, icon]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)} title={k === 'wiecej' && newVersion ? 'Jest nowa wersja aplikacji – zobacz kafelek „Wersja aplikacji”' : undefined}>
            <span className="ico">{icon}{k === 'wiecej' && newVersion && <i className="badge" aria-label="nowa wersja aplikacji" />}</span>{label}</button>
        ))}
      </nav>
    </div>
  )
}

/* ------------------------------------------------------------------ start */
function Welcome() {
  return (
    <div className="app center">
      <div className="card welcome">
        <h1>Portfel</h1>
        <p>Łączy rachunki maklerskie (XTB, PKO BP, mBank i inne) w jeden widok i szacuje podatek Belki (PIT-38).</p>
        <ul>
          <li id="prywatnosc"><b>Twoje dane zostają na tym urządzeniu.</b> Operacje, kwoty, numery rachunków i pliki nie są nigdzie wysyłane. Aplikacja pobiera tylko dane publiczne, ale samo pytanie o nie coś zdradza:
            <ul>
              <li><b>notowania</b> – z serwera aplikacji: lista instrumentów i osobny plik dla każdego Twojego symbolu, więc serwer widzi, o które instrumenty pytasz;</li>
              <li><b>kursy walut</b> – z NBP (api.nbp.pl): waluty i zakres dat Twoich operacji;</li>
              <li><b>inflacja</b> – z Eurostatu: dane dla Polski od miesiąca, w którym zaczyna się Twoja historia.</li>
            </ul>
            Każdy z tych serwerów widzi też Twój adres IP. Bez internetu aplikacja działa na ostatnio pobranych danych.</li>
          <li>Wyniki to <b>szacunek</b>, nie doradztwo podatkowe ani inwestycyjne. Zawsze sprawdź PIT-8C od brokera.</li>
          <li>Zrób kopię zapasową (Więcej → Eksport), bo wyczyszczenie danych przeglądarki usuwa portfel.</li>
        </ul>
        <button className="primary" onClick={() => setMeta('accepted', true)}>Rozumiem, zaczynamy</button>
      </div>
    </div>
  )
}

/** Wyniki importu trzymamy poza komponentem: po pierwszym pliku ekran startowy znika (są już dane),
 *  a komunikaty o kolejnych plikach muszą zostać widoczne. */
type Held = import('./importer').ImportNeedsDecision | import('./importer').ImportNeedsAccount | MappingHeld
const importLog = (() => {
  let lines: string[] = [], busy = false, held: Held[] = []
  const subs = new Set<() => void>()
  let snap = { lines, busy, held }
  const emit = () => { snap = { lines, busy, held }; subs.forEach(f => f()) }
  return {
    subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f) } },
    get: () => snap,
    set: (l: string[], b = busy) => { lines = l; busy = b; if (!l.length) held = []; emit() },
    hold: (h: Held) => { held = [...held.filter(x => x.file !== h.file), h]; emit() },
    release: (h: Held, line: string) => { held = held.filter(x => x !== h); lines = [...lines, line]; emit() },
  }
})()
const useImportLog = () => useSyncExternalStore(importLog.subscribe, importLog.get)

async function importFiles(picked: File[]) {
  // najpierw raporty stanu (PDF), potem historie – wtedy już pierwszy import porównuje historię z raportem,
  // a wynik nie zależy od kolejności wybrania plików
  const files = [...picked.filter(f => /\.pdf$/i.test(f.name)), ...picked.filter(f => !/\.pdf$/i.test(f.name))]
  const out: string[] = []
  importLog.set([`⟳ Importuję ${files.length} ${files.length === 1 ? 'plik' : 'plików'}…`], true)
  let imp: typeof import('./importer')
  try { imp = await import('./importer') } catch (e: any) {
    // Po wdrożeniu nowej wersji stara karta nie znajdzie modułu importu – przeładuj i poproś o ponowienie.
    importLog.set(['⟳ Wczytuję nową wersję aplikacji… Po przeładowaniu wybierz pliki jeszcze raz.'], false)
    if (!reloadForNewVersion()) importLog.set([`⚠ Nie udało się wczytać modułu importu (${String(e?.message ?? e)}). Odśwież stronę albo zamknij i otwórz aplikację.`], false)
    return
  }
  for (const [i, f] of files.entries()) {
    importLog.set([...out, `⟳ ${i + 1}/${files.length}: ${f.name}…`], true)
    try { out.push('✓ ' + (await imp.importFile(f))) } catch (e: any) {
      if (e instanceof imp.ImportNeedsDecision) { importLog.hold(e); out.push(`⏸ ${f.name}: wstrzymany, nic nie zmieniono – wybierz, co zrobić (poniżej)`); continue }
      if (e instanceof imp.ImportNeedsAccount) { importLog.hold(e); out.push(`⏸ ${f.name}: ${e.unknown.some(u => u.noNumber) ? 'plik bez numeru rachunku' : e.unknown.some(u => u.conflict) ? 'plik był wcześniej dopisywany do innego rachunku' : 'nowy rachunek w pliku'} – wybierz, gdzie zapisać operacje (poniżej), nic nie zmieniono`); continue }
      if (e instanceof imp.ImportNeedsMapping) { importLog.hold({ file: e.file, sheets: e.sheets, need: e.need }); out.push(`⏸ ${f.name}: ${e.need.recognized ? 'nietypowy układ kolumn' : 'nieznany format'} – wskaż dane (poniżej), nic nie zmieniono`); continue }
      const msg = String(e?.message ?? e)
      await imp.recordFileFailure(f, msg).catch(() => {})
      out.push(`⚠ ${f.name}: nie zaimportowano – ${msg} (wpis w Transakcje › Do poprawy)`)
    }
  }
  const bad = out.filter(l => l.startsWith('⚠') || l.includes('do sprawdzenia')).length
  const held = out.filter(l => l.startsWith('⏸')).length
  importLog.set([...out, `Gotowe: ${files.length - out.filter(l => l.startsWith('⚠') || l.startsWith('⏸')).length} z ${files.length} plików zaimportowanych${held ? `, ${held} wstrzymanych do Twojej decyzji` : ''}${bad ? `, ${bad} z uwagami – szczegóły w Transakcje › Do poprawy` : ''}.`], false)
}

/** Wynik ostatniego importu – widoczny na każdej zakładce, dopóki użytkownik go nie zamknie. */
function ImportLog() {
  const { lines, busy, held } = useImportLog()
  if (!lines.length) return null
  return (
    <div className={`card small${lines.some(l => l.startsWith('⚠') || l.startsWith('⏸')) ? ' warn' : ''}`}>
      <div className="row"><b>{busy ? 'Import w toku' : 'Wynik importu'}</b>{!busy && <button onClick={() => importLog.set([], false)}>Zamknij</button>}</div>
      {lines.map((l, i) => <div key={i}>{l}</div>)}
      {held.map(h => 'need' in h ? <MappingImport key={h.file.name + h.file.size} h={h} /> : 'unknown' in h ? <AccountChoiceImport key={h.file.name + h.file.size} h={h} /> : <HeldImport key={h.file.name + h.file.size} h={h} />)}
    </div>
  )
}

/** Nieznany lub niepewny układ pliku: użytkownik wskazuje format i kolumny, potem import z tym układem. */
function MappingImport({ h }: { h: MappingHeld }) {
  const submit = async (layout: import('./core/parsers/xtbLedger').XtbLayout, remember: boolean) => {
    const imp = await import('./importer')
    try { importLog.release(h, '✓ ' + (await imp.importFile(h.file, { layout, remember }))) }
    catch (e: any) {
      if (e instanceof imp.ImportNeedsDecision) { importLog.release(h, `⏸ ${h.file.name}: układ przyjęty, import wstrzymany – wybierz, co zrobić (poniżej)`); importLog.hold(e); return }
      importLog.release(h, `⚠ ${h.file.name}: nie zaimportowano – ${String(e?.message ?? e)}`)
    }
  }
  const skip = async () => {
    const imp = await import('./importer')
    await imp.recordFileFailure(h.file, h.need.recognized ? 'nietypowy układ kolumn – pominięty przez użytkownika' : 'nierozpoznany format pliku').catch(() => {})
    importLog.release(h, `✗ ${h.file.name}: pominięto, dane bez zmian (wpis w Transakcje › Do poprawy)`)
  }
  return <ColumnMappingCard h={h} onSubmit={submit} onSkip={skip} />
}

/** #71 (etap C): plik wskazuje rachunek, którego nie ma w aplikacji, a są rachunki dodane ręcznie – użytkownik wybiera cel. Nic nie zapisano. */
function AccountChoiceImport({ h }: { h: import('./importer').ImportNeedsAccount }) {
  const [pick, setPick] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  /** Plik bez numeru rachunku (historia zleceń) jest z natury niepełny: resztę stanu (obligacje, gotówka) uzupełnia bilans otwarcia z raportu – za zgodą na tej karcie. */
  const [fill, setFill] = useState(true)
  /** #71 B: wiersze zbieżne z dawnym celem, które użytkownik jawnie uznał za odrębne – domyślnie żaden. */
  const [distinct, setDistinct] = useState<string[]>([])
  const run = async () => {
    setBusy(true)
    const imp = await import('./importer')
    const accounts = Object.fromEntries(h.unknown.map(u => [u.key, pick[u.key] ?? u.suggest ?? u.key]))
    try {
      let msg = await imp.importFile(h.file, { accounts, distinct, seen: h.seen })
      const filled = fill ? h.unknown.filter(u => u.noNumber && h.manual.some(m => m.key === accounts[u.key] && m.stateAsOf)).map(u => accounts[u.key]) : []
      if (filled.length && await createOpening(filled)) msg += '; pozostałe pozycje i wolne środki uzupełniono bilansem otwarcia z raportu'
      importLog.release(h, '✓ ' + msg)
    }
    catch (e: any) {
      if (e instanceof imp.ImportNeedsAccount) { importLog.release(h, `⏸ ${h.file.name}: rachunki zmieniły się od wyświetlenia pytania – wybierz jeszcze raz`); importLog.hold(e); return }
      const msg = String(e?.message ?? e)
      await imp.recordFileFailure(h.file, msg).catch(() => {})
      importLog.release(h, `⚠ ${h.file.name}: nie zaimportowano – ${msg} (wpis w Transakcje › Do poprawy)`)
    }
  }
  return (
    <div className="held">
      {h.unknown.some(u => u.noNumber)
        ? <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. Historia zleceń PKO nie podaje numeru rachunku – wskaż, którego rachunku dotyczy. Plik ma tylko zlecenia: cena to limit zlecenia (nie cena wykonania), dzień to ważność zlecenia, bez prowizji, wpłat, dywidend i obligacji.</p>
        : h.unknown.every(u => u.conflict) ? <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. Operacje z tego pliku były wcześniej dopisywane do innego rachunku, a rachunek wskazany w pliku też istnieje. Wybierz, gdzie zapisać operacje – inaczej te same operacje mogłyby policzyć się dwa razy.</p>
        : <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. Plik zawiera {h.unknown.length === 1 ? 'rachunek, którego' : 'rachunki, których'} nie ma jeszcze w aplikacji. Jeśli to historia rachunku dodanego wcześniej ręcznie, dopisz ją do niego – inaczej ta sama inwestycja policzy się dwa razy.</p>}
      {h.unknown.map(u => { const to = h.manual.find(m => m.key === (pick[u.key] ?? u.suggest)); return (
        <div key={u.key} style={{ marginBottom: 8 }}>
          <label>{u.broker} {u.number} · {u.rows} {u.rows === 1 ? 'wiersz' : u.rows % 10 >= 2 && u.rows % 10 <= 4 && (u.rows % 100 < 12 || u.rows % 100 > 14) ? 'wiersze' : 'wierszy'}{u.symbols.length > 0 && ` · ${u.symbols.slice(0, 5).join(', ')}${u.symbols.length > 5 ? '…' : ''}`}
            <select aria-label={`Rachunek docelowy dla ${u.broker} ${u.number}`} value={pick[u.key] ?? u.suggest ?? u.key} onChange={e => setPick({ ...pick, [u.key]: e.target.value })} disabled={busy}>
              <option value={u.key}>{u.conflict ? `Osobno na rachunku: ${u.conflict.ownLabel}` : u.noNumber ? 'Nowy, osobny rachunek PKO' : `Nowy, osobny rachunek (${u.broker} ${u.number})`}</option>
              {h.manual.map(m => <option key={m.key} value={m.key}>Dopisz do: {m.label}{m.stateAsOf ? ` (${u.noNumber ? 'stan' : 'stan ręczny'} z ${date(m.stateAsOf)})` : ''}{u.suggest === m.key ? (u.conflict ? ' – tam trafiał dotąd' : ' – pasuje do stanu papierów') : ''}</option>)}
            </select></label>
          {u.conflict && (() => { const c = u.conflict, separate = (pick[u.key] ?? u.suggest ?? u.key) === u.key; return (<div className="small" data-conflict={u.key}>
            <p className="small warn">Ten plik był wcześniej dopisywany do „{c.label}” (operacji: {c.ops}){c.archived ? `, który jest w archiwum od ${date(c.archived)}` : ''}. Rachunek „{c.ownLabel}” ma operacji: {c.own}. {c.overlap.length > 0
              ? `Wierszy pliku zapisanych już na „${c.label}”: ${c.overlap.length}${c.overlap.some(o => o.onBoth) ? ` (z tego ${c.overlap.filter(o => o.onBoth).length} także na „${c.ownLabel}” – możliwe wcześniejsze podwojenie do sprawdzenia)` : ''}.` : `Żaden wiersz pliku nie jest jeszcze zapisany na „${c.label}”.`}
              {c.archived ? ' Aby dopisać resztę do tego samego rachunku, anuluj, przywróć go w Więcej › Rachunki › Archiwum i zaimportuj plik ponownie.' : ''}</p>
            {c.overlap.length > 0 && (separate
              ? <><p className="small">Wiersze już zapisane na „{c.label}” <b>nie zostaną dopisane</b> na „{c.ownLabel}”. Zaznacz tylko te, które są odrębnymi operacjami – zostaną zapisane drugi raz. Pominięcie zostanie zapamiętane, więc ponowny import ich nie dopisze.</p>
                {c.overlap.map(o => <label key={o.id} className="small" style={{ display: 'block' }}><input type="checkbox" disabled={busy} checked={distinct.includes(o.id)} onChange={e => setDistinct(e.target.checked ? [...distinct, o.id] : distinct.filter(x => x !== o.id))} /> wiersz {o.row}: {o.text} – to odrębna operacja</label>)}</>
              : <p className="small">Wiersze już zapisane na „{c.label}” zostaną rozpoznane i nie dopiszą się drugi raz.</p>)}
          </div>) })()}
          {u.lost && <p className="small warn">Ten rachunek z pliku był wcześniej dopisywany do „{u.lost.label}”, {u.lost.archived ? `który jest w archiwum od ${date(u.lost.archived)}` : 'którego już nie ma'}{u.lost.ops > 0 && ` (ma ${u.lost.ops} operacji)`}. Jeśli to ten sam plik, jego operacje już tam są – utworzenie nowego rachunku policzy je drugi raz. {u.lost.archived ? 'Aby dopisać resztę do tego samego rachunku, anuluj, przywróć go w Więcej › Rachunki › Archiwum i zaimportuj plik ponownie.' : ''}</p>}
          {u.noNumber && to?.stateAsOf && <label className="small"><input type="checkbox" checked={fill} onChange={e => setFill(e.target.checked)} disabled={busy} /> Po imporcie uzupełnij resztę rachunku z raportu z {date(to.stateAsOf)} (bilans otwarcia: papiery spoza pliku, np. obligacje, i wolne środki). Bez tego wartość rachunku spadnie do samych pozycji z pliku, dopóki nie klikniesz „Utwórz bilans” na pulpicie.</label>}
          {!u.noNumber && to?.stateAsOf && !to.hasHistory && <p className="small warn">Rachunek „{to.label}” jest dziś liczony wprost z ręcznego stanu ({to.positions} poz., {date(to.stateAsOf)}). Po dopisaniu historii będzie liczony z operacji, a stan posłuży do kontroli: różnice zobaczysz w banerze uzgodnienia i tam jednym przyciskiem utworzysz bilans otwarcia dla pozycji, których nie ma w pliku. Do tego czasu pozycje spoza pliku nie wejdą do wartości portfela.</p>}
        </div>) })}
      <p className="muted">{h.unknown.some(u => u.noNumber) ? 'Ponowny import tych samych zleceń trafi na ten sam rachunek bez pytania; nowy plik zapyta ponownie.' : 'Wybór zostanie zapamiętany: ponowny import tego rachunku trafi w to samo miejsce bez pytania.'}</p>
      <button onClick={() => importLog.release(h, `✗ ${h.file.name}: anulowano, dane bez zmian`)} disabled={busy}>Anuluj (nic nie zmieniaj)</button>{' '}
      <button className="primary" onClick={run} disabled={busy}>Zaimportuj</button>
    </div>
  )
}

/** Import, który mógłby usunąć dotychczasową historię (audyt #8): nic nie zapisano, decyduje użytkownik. */
function HeldImport({ h }: { h: import('./importer').ImportNeedsDecision }) {
  const r = h.risk
  const [busy, setBusy] = useState(false)
  const [sure, setSure] = useState(false)
  const force = async () => {
    setBusy(true)
    const imp = await import('./importer')
    try { importLog.release(h, '✓ ' + (await imp.importFile(h.file, { force: h.consent, layout: h.layout, remember: h.remember }))) }
    catch (e: any) {
      // zakres zmienił się od wyświetlenia ostrzeżenia: zgoda nieważna, pokaż nowe ostrzeżenie
      if (e instanceof imp.ImportNeedsDecision) { importLog.release(h, `⏸ ${h.file.name}: zakres zastąpienia się zmienił – sprawdź ostrzeżenie jeszcze raz`); importLog.hold(e); return }
      importLog.release(h, `⚠ ${h.file.name}: nie zaimportowano – ${String(e?.message ?? e)}`) }
  }
  return (
    <div className="held">
      <p><b>{h.file.name}</b> – import wstrzymany, dane bez zmian. Zastąpienie mogłoby usunąć dotychczasową historię rachunku <b>{h.label}</b>.</p>
      <ul>
        <li>Zagrożone: {r.oldCount} operacji z poprzedniej wersji aplikacji{r.rawCount ? ` i ${r.rawCount} wierszy danych źródłowych` : ''}{r.oldRange && `, z okresu ${r.oldRange[0]} – ${r.oldRange[1]}`}.</li>
        <li>Plik: {r.fileRange ? `${r.fileRange[0]} – ${r.fileRange[1]}` : 'brak operacji'}.</li>
        {h.read && <li data-read>Odczyt pliku, którego dotyczy zgoda: rachunek {h.read.number}, waluta <b>{h.read.currency}</b>, {h.read.count} operacji z arkusza „{h.read.sheet}”. Zmiana waluty, kolumn albo treści pliku wymaga nowego potwierdzenia.</li>}
        {r.reasons.map((x, i) => <li key={i}>Wątpliwość: {x}.</li>)}
        {r.ambiguous > 0 && <li>Niejednoznaczne: {r.ambiguous} dotychczasowych wpisów nie ma dokładnego odpowiednika w pliku, ale suma z dnia się zgadza (możliwe inne pogrupowanie częściowych transakcji).</li>}
      </ul>
      {r.uncovered.length > 0 && <details><summary>Brakujące w pliku wpisy ({r.uncovered.length})</summary>
        {r.uncovered.slice(0, 50).map((u, i) => <div key={i}>{u.date} {TX_PL[u.type as TxType] ?? u.type} {symLabel(u.symbol)}{u.quantity !== undefined ? ` × ${u.quantity}` : ` ${zl(u.amount!)}`}</div>)}</details>}
      <p className="muted">Najbezpieczniej: anuluj i wybierz pełny eksport historii z XTB (od założenia rachunku). Przed wymuszeniem zrób kopię – to droga powrotu.</p>
      <button onClick={() => importLog.release(h, `✗ ${h.file.name}: anulowano, dane bez zmian`)} disabled={busy}>Anuluj (nic nie zmieniaj)</button>{' '}
      <button onClick={async () => downloadBackup('portfel_przed_importem')}>Eksportuj kopię danych</button>{' '}
      {!sure ? <button className="danger" onClick={() => setSure(true)} disabled={busy}>Zastąp mimo to…</button>
        : <button className="danger" onClick={force} disabled={busy}>Tak, usuń {r.oldCount} starych operacji i zaimportuj plik</button>}
    </div>
  )
}

type Staged = { file: File; label?: string; ok?: boolean }

/** Wybór plików → lista z rozpoznanym formatem → import dopiero po kliknięciu „Zaimportuj”. */
function ImportBox() {
  const { busy } = useImportLog()
  const [staged, setStaged] = useState<Staged[]>([])
  const onFiles = async (input: HTMLInputElement) => {
    const picked = Array.from(input.files ?? [])
    input.value = ''  // ten sam plik można wybrać ponownie
    const fresh = picked.filter(f => !staged.some(s => s.file.name === f.name && s.file.size === f.size))
    if (!fresh.length) return
    setStaged(prev => [...prev, ...fresh.map(file => ({ file }))])
    let imp: typeof import('./importer')
    try { imp = await import('./importer') } catch { return }
    for (const f of fresh) {
      const d = await imp.describeFile(f)
      setStaged(prev => prev.map(s => s.file === f ? { ...s, ...d } : s))
    }
  }
  const run = async () => {
    const files = staged.map(s => s.file)
    setStaged([])
    await importFiles(files)
  }
  const bad = staged.filter(s => s.ok === false).length
  return (
    <div className="card">
      <h3>Import plików</h3>
      <label className="drop">
        <input type="file" multiple accept=".xlsx,.pdf,.csv" disabled={busy} onChange={e => onFiles(e.target)} />
        Wybierz pliki: XTB (.xlsx), mBank eMakler (.csv, .pdf), PKO Supermakler (.pdf, historia zleceń .csv), inne (.csv wg szablonu)
      </label>
      {staged.length > 0 && <div className="staged">
        {staged.map(s => (
          <div key={s.file.name + s.file.size} className="row small">
            <span><b>{s.file.name}</b><br /><span className={s.ok === false ? 'warn' : 'muted'}>{s.label ?? 'rozpoznaję…'}</span></span>
            <button aria-label={`Usuń ${s.file.name} z listy`} onClick={() => setStaged(staged.filter(x => x !== s))}>✕</button>
          </div>))}
        {bad > 0 && <p className="small warn">{bad} {bad === 1 ? 'plik nie zostanie rozpoznany' : 'pliki nie zostaną rozpoznane'} – trafią do rejestru „Do poprawy” jako niezaimportowane.</p>}
        <div className="row">
          <button onClick={() => setStaged([])} disabled={busy}>Wyczyść</button>
          <button className="primary" onClick={run} disabled={busy || staged.some(s => s.label === undefined)}>Zaimportuj ({staged.length})</button>
        </div>
      </div>}
      <details className="small">
        <summary>Skąd wziąć pliki?</summary>
        <p><b>XTB:</b> xStation → Moje konto → Historia → Eksport do Excel (każdy rachunek osobno, najdłuższy okres).</p>
        <p><b>mBank eMakler:</b> Historia → Historia transakcji oraz Historia finansowa → eksport CSV (rok po roku). Opcjonalnie Portfel → Drukuj (PDF) do sprawdzenia stanu.</p>
        <p><b>PKO BP Supermakler:</b> Wycena na dzień (PDF) – pozycje; Raport wyceny portfela (PDF) – wartość dzień po dniu.</p>
        <p><b>Dowolny broker:</b> CSV według szablonu. <a href="#" onClick={e => { e.preventDefault(); download('szablon_transakcji.csv', '\ufeff' + TEMPLATE, 'text/csv') }}>Pobierz szablon</a></p>
        <p id="regula-czasu"><b>Daty w CSV według szablonu</b> są czytane jako czas polski, niezależnie od strefy czasowej urządzenia; data bez godziny oznacza południe. Dzień i rok operacji (a z nim kurs NBP i rok podatkowy) są więc takie same na każdym urządzeniu. Operacje zaimportowane wcześniej nie są przesuwane; jeśli plik wraca z inną godziną tej samej operacji, aplikacja nie dopisze jej drugi raz bez Twojej decyzji (rejestr importu).</p>
        <p>Raporty PDF zawierają dane osobowe – aplikacja odczytuje z nich tylko numer rachunku, daty i kwoty, i niczego nie wysyła.</p>
      </details>
    </div>
  )
}

/** Pierwszy widok bez danych: import plików albo od razu ręczne założenie rachunku (#74). */
function Onboarding({ onManual }: { onManual: () => void }) {
  return (<><p>Zacznij od zaimportowania plików od brokerów.</p><ImportBox />
    <div className="card" id="start-recznie"><p><b>Nie masz pliku od brokera?</b> Załóż rachunek ręcznie i wpisz jego stan (papiery, aktywa, gotówkę) na wybrany dzień.</p>
      <button onClick={onManual}>+ Dodaj rachunek ręcznie</button></div></>)
}
/** Prośba z pierwszego widoku o otwarcie formularza nowego rachunku – odbierana raz przez kartę „Rachunki”. */
let openAccountForm = false

/* ------------------------------------------------------------------ portfel */
function Bars({ title, rows }: { title: string; rows: [string, number][] }) {
  const total = rows.reduce((s, r) => s + r[1], 0)
  const max = Math.max(...rows.map(r => r[1]), 1)
  return (
    <div className="card">
      <h3>{title}</h3>
      {rows.sort((a, b) => b[1] - a[1]).map(([k, v]) => (
        <div key={k} className="bar" title={`${k}: ${zl(v)}`}>
          <span className="bl">{k}</span>
          <span className="bt"><span style={{ width: `${(v / max) * 100}%` }} /></span>
          <span className="bv">{((v / total) * 100).toFixed(2).replace('.', ',')}%</span>
        </div>
      ))}
    </div>
  )
}
const groupSum = <T,>(xs: T[], k: (x: T) => string, v: (x: T) => number): [string, number][] => {
  const m = new Map<string, number>(); for (const x of xs) m.set(k(x), (m.get(k(x)) ?? 0) + v(x)); return [...m]
}

function useStored(key: string, def: string): [string, (v: string) => void] {
  const [v, setV] = useState(() => localStorage.getItem(key) ?? def)
  return [v, (x: string) => { localStorage.setItem(key, x); setV(x) }]
}

/** Sekcje pulpitu, które użytkownik może ukryć i przestawić. Wartość portfela (góra) jest zawsze widoczna. */
const SECTIONS: [string, string][] = [
  ['tiles', 'Kafelki (benchmark, podatek, najlepsza/najsłabsza)'], ['trend', 'Trend portfela i benchmark'], ['value', 'Wartość portfela w czasie (wpłaty, wypłaty, waluta)'], ['map', 'Mapa wyników'],
  ['open', 'Aktualne pozycje (zysk potencjalny)'], ['closed', 'Zamknięte pozycje (zysk zrealizowany)'], ['dividends', 'Dywidendy (wypłaty, udział walorów)'], ['result', 'Wynik od początku'],
  ['leaders', 'Liderzy i maruderzy'], ['stocks', 'Ekspozycja akcji: rynek/indeks i branża'], ['fx', 'Waluty i wpływ kursów'], ['structure', 'Struktura portfela'],
]
type Layout = { id: string; on: boolean }[]
const DEFAULT_LAYOUT: Layout = SECTIONS.map(([id]) => ({ id, on: true }))
/** Zapisany układ + sekcje dodane w nowszej wersji (włączone, w miejscu z domyślnego układu). */
export const mergeLayout = (saved: Layout | null): Layout => {
  const known = new Set(SECTIONS.map(([id]) => id))
  const base = (saved ?? []).filter(x => known.has(x.id))
  // nowa sekcja trafia za sekcję, która w domyślnym układzie jest przed nią
  const out = [...base]
  DEFAULT_LAYOUT.forEach((d, i) => {
    if (out.some(b => b.id === d.id)) return
    const prev = i > 0 ? out.findIndex(b => b.id === DEFAULT_LAYOUT[i - 1].id) : -1
    out.splice(prev + 1, 0, d)
  })
  return out
}

function LayoutEditor({ layout, onDone }: { layout: Layout; onDone: () => void }) {
  const save = (l: Layout) => setMeta('layout', l)
  const move = (i: number, d: number) => { const l = [...layout]; const j = i + d; if (j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; save(l) }
  return (
    <div className="card"><div className="row"><h3>Układ pulpitu</h3><button onClick={onDone}>Gotowe</button></div>
      <p className="small muted">Zaznacz sekcje, które chcesz widzieć, i ustaw ich kolejność. Zapisuje się od razu na tym urządzeniu.</p>
      <div className="list">{layout.map((x, i) => (
        <div key={x.id} className="row">
          <label className="check"><input type="checkbox" checked={x.on} onChange={e => save(layout.map(y => y.id === x.id ? { ...y, on: e.target.checked } : y))} />
            <span style={{ color: 'var(--text)' }}>{SECTIONS.find(s => s[0] === x.id)?.[1]}</span></label>
          <span><button aria-label="W górę" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>{' '}<button aria-label="W dół" disabled={i === layout.length - 1} onClick={() => move(i, 1)}>↓</button></span>
        </div>))}</div>
      <button onClick={() => save(DEFAULT_LAYOUT)}>Przywróć domyślny układ</button>
    </div>)
}

function Portfolio({ m, topbar }: { m: Model; topbar: HTMLElement | null }) {
  const [scopeRaw, setScope] = useStored('portfel:widok', '*')
  const options = scopeOptions(m.accounts.values())
  const scope = options.some(o => o.value === scopeRaw) ? scopeRaw : '*'
  const keep = useMemo(() => scopeKeep(scope, m.accounts), [scope, m.accounts])
  const bondsApart = useLive(() => getMeta('bondsApart', false)) ?? false
  const layout = mergeLayout(useLive(() => getMeta<Layout | null>('layout', null)) ?? null)
  const [editing, setEditing] = useState(false)
  const setBonds = (together: boolean) => setMeta('bondsApart', !together)
  const capManual = useLive(() => getMeta<ManualPaid>('wrapperPaid', {})), capJdg = useLive(() => getMeta('jdg', false))
  const p = performance(m.engine, m.tx, m.holdings, m.fx, keep, undefined, m.reports, m.capital, m.capitalConfirmed)
  const hs = m.holdings.filter(h => keep(h.account))
  const hv = hs.filter(h => h.value !== null)
  const missing = reconIssues(reconcile(m)).filter(r => keep(r.account))
  // do struktury portfela wliczamy wolne środki
  const items = [...hv.map(h => ({ cls: h.assetClass, wrapper: h.wrapper, region: h.region, exposure: h.exposure, label: h.label, value: h.value! })),
    ...p.cash.filter(c => c.pln > 0).map(c => ({ cls: 'Gotówka', wrapper: m.engine.wrapper(c.account), region: 'Gotówka', exposure: c.currency, label: m.engine.label(c.account), value: c.pln }))]
  const equity = hv.filter(h => h.assetClass !== 'Obligacje skarbowe PL')
  const extra = {
    result: <div key="result" style={{ display: 'contents' }}><Result m={m} p={p} keep={keep} /><CapitalCard m={m} keep={keep} manual={capManual ?? {}} jdg={!!capJdg} /></div>,
    open: <OpenPositions m={m} hs={hs} cash={p.cash} bondsApart={bondsApart} setBonds={setBonds} />,
    closed: <ClosedPositions m={m} keep={keep} hs={hs} />,
    dividends: <Dividends m={m} keep={keep} />,
    stocks: <><div className="grid">
      <Bars title="Rynek / indeks" rows={groupSum(equity, h => h.market ?? 'Nieznany', h => h.value!)} />
      <Bars title="Branża" rows={groupSum(equity, h => h.sector ?? 'Nieznana', h => h.value!)} />
      </div><p className="small muted">Ekspozycja akcji i ETF-ów: bez obligacji skarbowych i gotówki. Rynek i branżę rozpoznajemy z wbudowanej listy (skład WIG20 według stanu z {CLS_VERIFIED}); ETF liczony jako indeks, który naśladuje. Popraw w Więcej › Klasyfikacja walorów.</p></>,
    fx: <FxExposure m={m} keep={keep} cash={p.cash} />,
    structure: <div className="grid">
      <Bars title="Klasa aktywów" rows={groupSum(items, x => x.cls, x => x.value)} />
      <Bars title="Opakowanie" rows={groupSum(items, x => x.wrapper, x => x.value)} />
      <Bars title="Region" rows={groupSum(items, x => x.region, x => x.value)} />
      <Bars title="Rachunek" rows={groupSum(items, x => x.label, x => x.value)} />
    </div>,
  }
  return (
    <>
      {/* Pasek narzędzi przyklejony do góry ekranu: wybór portfela; miejsce na kolejne przełączniki */}
      {topbar && createPortal(
      <div className="toolbar" role="toolbar" aria-label="Widok portfela">
        <label title="Dotyczy pulpitu, wyniku, struktury i pozycji. Podatek i IKE/IKZE liczą się zawsze dla wszystkich rachunków."><span className="lbl">Portfel</span>
          <select value={scope} onChange={e => setScope(e.target.value)}>{options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
        <span className="num toolbar-value" title="Wartość wybranego portfela">{zl(p.endValue)}{(() => { const c = viewCurrency(m.accounts.values(), m.tx, keep), r = c ? rateNow(m, c) : null; return c && r ? <span className="muted"> · {inCcy(p.endValue / r, c)}</span> : null })()}</span>
        <span className="toolbar-actions"><button onClick={() => setEditing(!editing)} title="Które sekcje pulpitu widać i w jakiej kolejności" aria-label="Układ pulpitu">⚙<span className="txt"> Układ</span></button></span>
      </div>,
      topbar)}
      {editing && <LayoutEditor layout={layout} onDone={() => setEditing(false)} />}
      <WrapperCheck m={m} />
      {missing.length > 0 && <OpeningBanner m={m} rows={missing} />}
      <MissingPrices holdings={hs} />
      <AmbiguousPrices holdings={hs} conflicts={m.conflicts} pinned={m.accountPrices} />
      <SuspectPrices rows={m.suspectPrices} label={a => m.engine.label(a)} />
      <MissingCosts holdings={hs} />
      <QuotesStatus symbols={[...new Set(m.holdings.map(h => h.symbol))]} />
      <StaleRates rows={m.fx.staleSummary()} />
      <AssetIdsCard m={m} onBackup={async () => { await downloadBackup('portfel_przed_identyfikatorami') }} />
      <Dashboard m={m} keep={keep} summary={scope === '*'} perf={p} bondsTogether={!bondsApart} onBonds={setBonds}
        sections={layout.filter(x => x.on).map(x => x.id)} extra={extra} />
      <ReportStates m={m} keep={keep} perf={p} />
      {m.fxErrors.length > 0 && <div className="card muted small">{m.fxErrors.map((e, i) => <div key={i}>⚠ {e}</div>)}</div>}
    </>
  )
}

/** Procent bez znaku, z jednym miejscem po przecinku (udział, nie zmiana). */
const pc1 = (v: number) => v.toFixed(1).replace('.', ',') + '%'

function OpenPositions({ m, hs, cash, bondsApart, setBonds }: { m: Model; hs: Model['holdings']; cash: Performance['cash']; bondsApart: boolean; setBonds: (together: boolean) => void }) {
  const rows = assets(hs, !bondsApart, true)
  // zwrot kosztu w dywidendach: dywidendy netto od zakupu ÷ koszt; liczone raz na model i układ wierszy
  const back = useMemo(() => new Map(rows.map(a => [a.key, dividendPayback(a.parts, m.engine.cash, !(a.gain === null && !!a.parts[0].fromReport))])), [m, hs, bondsApart])
  const backTot = rows.reduce((t, a) => { const b = back.get(a.key)!; return b.pct === null ? t : { net: t.net + b.net, cost: t.cost + a.cost } }, { net: 0, cost: 0 })
  const known = rows.filter(a => a.gain !== null)
  const tot = { value: rows.reduce((s, a) => s + (a.value ?? 0), 0), cost: known.reduce((s, a) => s + a.cost, 0), gain: known.reduce((s, a) => s + a.gain!, 0) }
  // gotówka nie jest pozycją: jeden wiersz „Wolne środki” na końcu tabeli, ze szczegółami per rachunek i waluta na żądanie
  const cashTotal = cash.reduce((s, c) => s + c.pln, 0)
  const [cashOpen, setCashOpen] = useState(false)
  const srt = useSort(rows, { walor: a => a.name, rachunek: a => a.labels.join(', '), ilosc: a => a.symbols.length > 1 ? null : a.quantity, kurs: a => a.symbols.length > 1 ? null : a.parts[0].price,
    koszt: a => a.gain === null && a.parts[0].fromReport ? null : a.cost, wartosc: a => a.value, zysk: a => a.gain, zyskpc: a => a.gain === null ? null : a.gainPct, dywidendy: a => { const b = back.get(a.key); return b && b.pct !== null && Math.abs(b.net) > 0.005 ? b.pct : null } })
  const [editing, setEditing] = useState<string | null>(null)
  const open = rows.find(a => a.key === editing)
  if (open) return <PositionEditor m={m} parts={open.parts} onDone={() => setEditing(null)} />
  return (
    <div className="card">
      <div className="row"><h3>Aktualne pozycje <span className="muted small">– zysk potencjalny (niezrealizowany)</span></h3>
        <label className="check small"><input type="checkbox" checked={bondsApart} onChange={e => setBonds(!e.target.checked)} /> obligacje skarbowe osobno</label></div>
      <div className="scroll"><table className="t">
        <thead><tr>{srt.th('walor', 'Walor')}{srt.th('rachunek', 'Rachunek', 'l')}{srt.th('ilosc', 'Ilość', 'r')}{srt.th('kurs', 'Kurs', 'r')}{srt.th('koszt', 'Koszt', 'r')}{srt.th('wartosc', 'Wartość', 'r')}{srt.th('zysk', 'Zysk potencjalny', 'r')}{srt.th('zyskpc', 'Zysk %', 'r')}{srt.th('dywidendy', '% zwrotu kosztu akcji w dywidendach', 'r', 'Dywidendy netto otrzymane od zakupu ÷ koszt zakupu pozycji')}</tr></thead>
        <tbody>
          {srt.rows.map(a => { const h = a.parts[0]; const group = a.symbols.length > 1 || a.name !== symLabel(h.symbol); return (
            <tr key={a.key}><td><b>{a.name}</b>{h.fromReport && <div className="muted small">z raportu {date(h.fromReport)}</div>}
              <div><button className="small" onClick={() => setEditing(a.key)} title="Zakupy: daty, jednostki, ceny">Popraw</button></div></td>
              <td className="small l">{a.labels.join(', ')} · {h.wrapper}</td>
              <td className="r">{group ? `${a.symbols.length} ${a.symbols.length === 1 ? 'seria' : 'serii'}` : qty(a.quantity)}</td>
              <td className="r">{group || h.price === null ? <span className="muted small">{h.price === null ? 'brak' : '—'}</span> : <>{n2(h.price)} {h.priceCurrency ?? ''}
                {h.priceAsOf && <div className="muted small" title="Data ceny użytej do wyceny">{date(h.priceAsOf)}</div>}</>}</td>
              <td className="r">{a.gain === null && h.fromReport ? '—' : zl(a.cost)}</td><td className="r">{zl(a.value)}</td>
              <td className={'r ' + sign(a.gain)}>{a.gain === null ? <span className="muted small">{a.parts.some(x => x.value === null) ? <a href="#brakujace-ceny">brak ceny – uzupełnij</a> : <a href="#brakujacy-koszt">koszt nieznany – uzupełnij</a>}</span> : <>{zl(a.gain)}{a.parts.some(x => x.costNominal) && <div className="small muted">koszt: liczba × 100 zł</div>}</>}</td>
              <td className={'r ' + sign(a.gain)} data-col="zysk-pc">{a.gain === null ? <span className="muted">—</span> : <>{pct(a.gainPct)}{a.parts.every(isBond) && a.annualPct !== null && <div className="small">śr. {pct(a.annualPct)}/rok</div>}</>}</td>
              {(() => { const b = back.get(a.key)!; return <td className="r" data-col="zwrot-dywidendy">{b.pct === null || Math.abs(b.net) < 0.005 ? <span className="muted">—</span>
                : <>{pc1(b.pct)}<div className="muted small">{b.pct >= 100 ? 'koszt odzyskany · ' : ''}{zl(b.net)}</div></>}</td> })()}</tr>) })}
          {cash.length > 0 && <tr id="wolne-srodki"><td><b>Wolne środki</b>{cash.length > 1 && <div><button className="small" aria-expanded={cashOpen} onClick={() => setCashOpen(o => !o)}>{cashOpen ? 'Zwiń' : `Szczegóły (${cash.length})`}</button></div>}</td>
            <td className="small l">{cash.length === 1 ? `${m.engine.label(cash[0].account)} · ${m.engine.wrapper(cash[0].account)}` : `${new Set(cash.map(c => c.account)).size} ${new Set(cash.map(c => c.account)).size === 1 ? 'rachunek' : 'rachunki'}`}</td>
            <td className="r">{cash.length === 1 && cash[0].currency !== 'PLN' ? `${n2(cash[0].amount)} ${cash[0].currency}` : ''}</td><td></td><td></td><td className="r">{zl(cashTotal)}</td>
            <td className="r">{cash.length === 1 && <CashEdit account={cash[0].account} currency={cash[0].currency} amount={cash[0].amount} />}</td><td></td><td></td></tr>}
          {cash.length > 1 && cashOpen && cash.map(c => (
            <tr key={c.account + c.currency} className="sub"><td className="small">{c.currency}{c.fromReport && <div className="muted small">z raportu {date(c.fromReport)}</div>}</td>
              <td className="small l">{m.engine.label(c.account)} · {m.engine.wrapper(c.account)}</td>
              <td className="r small">{c.currency !== 'PLN' ? `${n2(c.amount)} ${c.currency}` : ''}</td><td></td><td></td><td className="r small">{zl(c.pln)}</td>
              <td className="r"><CashEdit account={c.account} currency={c.currency} amount={c.amount} /></td><td></td><td></td></tr>))}
        </tbody>
        <tfoot><tr><th>Razem</th><th></th><th></th><th></th><th className="r">{zl(tot.cost)}</th><th className="r">{zl(tot.value + cashTotal)}</th>
          <th className={'r ' + sign(tot.gain)}>{zl(tot.gain)}</th><th className={'r ' + sign(tot.gain)}>{pct(tot.cost ? (tot.gain / tot.cost) * 100 : null)}</th>
          <th className="r" data-col="zwrot-dywidendy">{backTot.cost > 0.005 && Math.abs(backTot.net) > 0.005 ? <>{pc1((backTot.net / backTot.cost) * 100)}<div className="muted small" style={{ fontWeight: 400 }}>{zl(backTot.net)}</div></> : '—'}</th></tr></tfoot>
      </table></div>
      <p className="small muted">Zysk potencjalny = wartość dziś − koszt zakupu z prowizją (w zł, kurs NBP z dnia przed zakupem); Zysk % = zysk potencjalny ÷ koszt. Pojawi się w wyniku dopiero po sprzedaży. Suma zysku bez pozycji o nieznanym koszcie. Wolne środki (gotówka na rachunkach) to ostatni wiersz tabeli: wchodzą do wartości, bez kosztu i zysku. „% zwrotu kosztu akcji w dywidendach” = dywidendy po podatku u źródła, otrzymane od najstarszego zakupu pozostającego w pozycji, ÷ koszt zakupu; pod procentem kwota w zł. Podatek od przyszłej sprzedaży nadal liczy się od pełnego kosztu. Kliknięcie nagłówka kolumny sortuje pozycje.</p>
    </div>)
}

/** Rachunki z importu, których rodzaju (zwykły, IKE, IKZE, OKI) użytkownik jeszcze nie potwierdził – od tego zależy podatek i limity. */
function WrapperCheck({ m }: { m: Model }) {
  const todo = [...m.accounts.values()].filter(a => !a.archived && !a.wrapperSet)
  if (!todo.length) return null
  return (
    <div className="card warn"><h3>Sprawdź rodzaj rachunków ({todo.length})</h3>
      <p className="small">Rodzaj rachunku decyduje o podatku (IKE, IKZE i OKI bez podatku Belki) i licznikach limitów. Aplikacja podpowiada go z pliku, ale decyzja należy do Ciebie. Zmienisz go też później w Więcej › Rachunki.</p>
      {todo.map(a => <div key={a.key} className="row">
        <span>{a.label}</span>
        <select aria-label={`Rodzaj rachunku ${a.label}`} value={a.wrapper} onChange={e => db.accounts.update(a.key, { wrapper: e.target.value as any, wrapperSet: true })}>{WRAPPERS.map(w => <option key={w}>{w}</option>)}</select>
        <button onClick={() => db.accounts.update(a.key, { wrapperSet: true })}>Potwierdź: {a.wrapper}</button>
      </div>)}
    </div>)
}

/** Poprawianie pozycji: każdy zapisany wpis edytowalny w wierszu (data, jednostki, cena, prowizja), dopisywanie zakupu/sprzedaży.
 *  Wpisy z XTB są odtwarzane przy imporcie, więc ich poprawki trzymamy osobno (meta txEdits) – przetrwają ponowny import. */
function PositionEditor({ m, parts, onDone }: { m: Model; parts: Holding[]; onDone: () => void }) {
  const [form, setForm] = useState<Tx | null>(null)
  if (form) return <TxForm m={m} init={form} onDone={() => setForm(null)} />
  return (
    <div className="card form" id="popraw-pozycje">
      <div className="row"><h3>Popraw pozycję</h3><button onClick={onDone}>Zamknij</button></div>
      <p className="small muted">Popraw dowolny wiersz i kliknij „Zapisz” w tym wierszu. Każdy zakup to osobna partia z własną datą i ceną – zysk i podatek liczą się według nich (FIFO).</p>
      {parts.some(h => h.fromReport) && <p className="small warn">Pozycje z raportu z {date(parts.find(h => h.fromReport)!.fromReport)} – bez historii zakupów. Możesz poprawić datę i koszt zakupu albo dopisać zakupy osobno (wtedy to, czego nie wpiszesz, zostanie w bilansie otwarcia na dzień raportu – nic się nie podwoi).</p>}
      {parts.map(h => {
        const txs = m.tx.filter(t => t.account === h.account && t.symbol === h.symbol && (t.type === 'BUY' || t.type === 'SELL')).sort((a, b) => a.date.localeCompare(b.date))
        const ccy = h.priceCurrency ?? m.accounts.get(h.account)?.currency ?? 'PLN'
        return (
          <div key={h.account + h.symbol} className="held">
            <h4>{symLabel(h.symbol)}{h.name && h.name !== h.symbol ? ` · ${h.name}` : ''} <span className="muted small">{h.label} · {h.wrapper}</span></h4>
            <p className="small">{qty(h.quantity)} szt. · koszt {h.gain === null && h.fromReport ? 'nieznany' : zl(h.cost)} · wartość {zl(h.value)}</p>
            {h.fromReport && <ReportPositionEdit h={h} />}
            {txs.length > 0 && <div className="scroll"><table className="t small edit"><thead><tr><th className="l">Typ</th><th className="l">Data</th><th>Jednostki</th><th>Cena</th><th>Prowizja</th><th className="l">Źródło</th><th></th></tr></thead><tbody>
              {txs.map(t => <TxEditRow key={(t.id ?? 0) + (t.extId ?? '')} t={t} />)}
            </tbody></table></div>}
            <button onClick={() => setForm({ ...blank(h.account), symbol: h.symbol, name: h.name, currency: ccy, note: 'zakup dopisany ręcznie' })}>+ Dodaj zakup</button>{' '}
            <button onClick={() => setForm({ ...blank(h.account), type: 'SELL', symbol: h.symbol, name: h.name, currency: ccy, note: 'sprzedaż dopisana ręcznie' })}>+ Dodaj sprzedaż</button>
          </div>)
      })}
    </div>)
}

const numIn = (v: string) => { const x = +v.replace(',', '.').replace(/\s/g, ''); return v.trim() === '' || !isFinite(x) ? null : x }

/** Jeden wpis kupna/sprzedaży do poprawy w wierszu. */
function TxEditRow({ t }: { t: Tx }) {
  const init = { date: t.date.slice(0, 10), quantity: String(t.quantity), price: String(t.price), fee: String(t.fee) }
  const [v, setV] = useState(init)
  const [msg, setMsg] = useState<string | null>(null)
  const dirty = JSON.stringify(v) !== JSON.stringify(init)
  const save = async () => {
    const q = numIn(v.quantity), p = numIn(v.price), f = numIn(v.fee)
    if (!v.date || q === null || q <= 0 || p === null || p < 0 || f === null) { setMsg('Sprawdź datę, jednostki (> 0), cenę i prowizję.'); return }
    // zachowaj godzinę, gdy dzień się nie zmienił (kolejność operacji w tym samym dniu)
    // #52: bez zmiany dnia zostaje zapis z bazy (t.at), nie czas przeliczony przez model – inaczej każdy zapis przesuwałby godzinę
    const iso = v.date === t.date.slice(0, 10) ? (t.at ?? t.date) : new Date(`${v.date}T12:00:00Z`).toISOString()
    const ch = { date: iso, quantity: q, price: p, fee: f }
    if (t.source === 'xtb' && t.extId) {
      const all = await getMeta<Record<string, TxEdit>>('txEdits', {})
      await setMeta('txEdits', { ...all, [t.extId]: { ...all[t.extId], ...ch } })
    } else await db.tx.update(t.id!, ch)
    setMsg('Zapisano')
  }
  const undo = async () => { const all = await getMeta<Record<string, TxEdit>>('txEdits', {}); delete all[t.extId!]; await setMeta('txEdits', all) }
  return (
    <tr>
      <td className="l">{TX_PL[t.type]}</td>
      <td><input type="date" aria-label="Data" value={v.date} onChange={e => setV({ ...v, date: e.target.value })} /></td>
      <td><input inputMode="decimal" aria-label="Jednostki" value={v.quantity} onChange={e => setV({ ...v, quantity: e.target.value })} style={{ width: 80 }} /></td>
      <td><input inputMode="decimal" aria-label="Cena" value={v.price} onChange={e => setV({ ...v, price: e.target.value })} style={{ width: 90 }} /> {t.currency}</td>
      <td><input inputMode="decimal" aria-label="Prowizja" value={v.fee} onChange={e => setV({ ...v, fee: e.target.value })} style={{ width: 70 }} /></td>
      <td className="l">{t.source === 'opening' ? 'bilans otwarcia' : t.source}{t.edited && <div className="muted">poprawione przez Ciebie</div>}</td>
      <td><button className="small primary" disabled={!dirty} onClick={save}>Zapisz</button>
        {t.edited && <button className="small" onClick={undo} title="Przywróć dane z eksportu XTB">Cofnij poprawkę</button>}
        {t.source !== 'xtb' && <button className="small" onClick={() => deleteTx(t.id!)}>Usuń</button>}
        {msg && <div className="muted">{msg}</div>}</td>
    </tr>)
}

/** Pozycja z raportu: data i koszt zakupu do poprawy (raport ich nie podaje albo podaje szacunek). */
function ReportPositionEdit({ h }: { h: Holding }) {
  const init = { date: h.firstLot.slice(0, 10), cost: h.gain === null ? '' : h.cost.toFixed(2) }
  const [v, setV] = useState(init)
  const save = async () => {
    const k = costKey(h.account, h.symbol)
    const dates = await getMeta<Record<string, string>>('reportDates', {})
    await setMeta('reportDates', { ...dates, [k]: v.date })
    const c = numIn(v.cost)
    if (c !== null && c >= 0) await saveReportCost(h.account, h.symbol, c)
  }
  const reset = async () => {
    const k = costKey(h.account, h.symbol)
    const dates = await getMeta<Record<string, string>>('reportDates', {}); delete dates[k]; await setMeta('reportDates', dates)
    await saveReportCost(h.account, h.symbol, null)
  }
  return (
    <div className="three small">
      <label>Data zakupu<input type="date" value={v.date} onChange={e => setV({ ...v, date: e.target.value })} /></label>
      <label>Koszt łączny (zł){h.costNominal && ' – teraz liczba × 100 zł'}<input inputMode="decimal" placeholder="nieznany" value={v.cost} onChange={e => setV({ ...v, cost: e.target.value })} /></label>
      <span><button className="primary" disabled={JSON.stringify(v) === JSON.stringify(init)} onClick={save}>Zapisz</button>{' '}
        {(h.costManual || h.firstLot !== (h.fromReport ?? '')) && <button onClick={reset} title="Wróć do wartości z raportu (obligacje: 100 zł i data z serii)">Przywróć z raportu</button>}</span>
    </div>)
}

/** Ręczna zmiana wolnych środków: zapisuje korektę jako wpłatę/wypłatę z dzisiejszą datą (widoczna i do usunięcia w Transakcjach). */
function CashEdit({ account, currency, amount }: { account: string; currency: string; amount: number }) {
  const [v, setV] = useState<string | null>(null)
  if (v === null) return <button className="small" onClick={() => setV(amount.toFixed(2))} title="Ustaw rzeczywiste saldo wolnych środków">Zmień</button>
  const save = async () => {
    const target = Number(v.replace(',', '.'))
    if (!isFinite(target)) return
    const diff = Math.round((target - amount) * 100) / 100
    if (Math.abs(diff) >= 0.005) await db.tx.add({ account, date: new Date().toISOString(), type: diff > 0 ? 'DEPOSIT' : 'WITHDRAWAL', quantity: 0, price: 0, currency, fee: 0,
      amount: diff, source: 'manual', note: `korekta wolnych środków (ręcznie): było ${n2(amount)}, jest ${n2(target)} ${currency}` })
    setV(null)
  }
  return (
    <span className="cash-edit"><input inputMode="decimal" aria-label={`Wolne środki ${currency}`} value={v} onChange={e => setV(e.target.value)} onKeyDown={e => e.key === 'Enter' && save()} />
      <button className="small primary" onClick={save}>Zapisz</button><button className="small" onClick={() => setV(null)}>Anuluj</button>
      <div className="muted small">Różnica zapisze się jako wpłata lub wypłata z dzisiejszą datą – nie jako zysk.</div></span>)
}

function ClosedPositions({ m, keep, hs }: { m: Model; keep: (a: string) => boolean; hs: Model['holdings'] }) {
  const [all, setAll] = useState(false)
  const [year, setYear] = useState<number | 'all'>('all')
  const years = [...new Set(m.engine.sales.filter(s => keep(s.account)).map(s => s.year))].sort((a, b) => b - a)
  const rows = closedPositions(m.engine, keep, new Set(hs.map(h => `${h.account}§${symLabel(h.symbol)}`)), year === 'all' ? undefined : year)
  const srt = useSort(rows, { walor: r => symLabel(r.symbol), rachunek: r => r.label, okres: r => r.first, sprzedano: r => r.quantity, przychod: r => r.revenue, koszt: r => r.cost,
    waluta: r => r.currency && r.currency !== 'PLN' ? r.incomeCcy : null, zysk: r => r.income, dyw: r => r.dividends })
  const shown = all ? srt.rows : srt.rows.slice(0, 15)
  const sum = (k: 'revenue' | 'cost' | 'income' | 'dividends') => rows.reduce((s, r) => s + r[k], 0)
  return (
    <div className="card">
      <h3>Zamknięte pozycje <span className="muted small">– zysk zrealizowany</span></h3>
      {years.length > 0 && <div className="seg" role="group" aria-label="Okres zamkniętych pozycji">
        <button className={year === 'all' ? 'on' : ''} onClick={() => setYear('all')}>Cały okres</button>
        {years.map(y => <button key={y} className={year === y ? 'on' : ''} onClick={() => setYear(y)}>{y}</button>)}</div>}
      {rows.length === 0 ? <p className="small muted">Brak sprzedaży w tym widoku{year === 'all' ? '' : ` w ${year} r.`}.</p> : <>
        <div className="scroll"><table className="t">
          <thead><tr>{srt.th('walor', 'Walor')}{srt.th('rachunek', 'Rachunek', 'l')}{srt.th('okres', 'Okres', 'l')}{srt.th('sprzedano', 'Sprzedano', 'r')}{srt.th('przychod', 'Przychód', 'r')}{srt.th('koszt', 'Koszt', 'r')}{srt.th('waluta', 'Zysk w walucie', 'r')}{srt.th('zysk', 'Zysk zrealizowany (zł, PIT-38)', 'r')}{srt.th('dyw', 'Dywidendy sprzedanej części', 'r', 'Dywidendy netto przypadające na sprzedane sztuki')}</tr></thead>
          <tbody>{shown.map(r => (
            <tr key={r.key}><td><b>{symLabel(r.symbol)}</b>{r.partial && <div className="muted small">część nadal w portfelu</div>}</td>
              <td className="small l">{r.label}</td><td className="small l">{date(r.first)} – {date(r.last)}</td>
              <td className="r">{qty(r.quantity)}<div className="muted small">{r.sales} {r.sales === 1 ? 'sprzedaż' : 'sprzedaży'}</div></td>
              <td className="r">{zl(r.revenue)}</td><td className="r">{zl(r.cost)}</td>
              <td className={'r ' + (r.incomeCcy === null ? '' : sign(r.incomeCcy))}>{r.currency && r.currency !== 'PLN' ? r.incomeCcy === null ? <span className="muted small">—</span> : <>
                {n2(r.incomeCcy)} {r.currency}
                <details className="small"><summary title="Średni kurs NBP z dnia roboczego przed każdą sprzedażą">× kurs NBP = {zl(r.incomeAtSaleRate!)}</summary>
                  {r.detail.map((d, i) => <div key={i} className="muted">{date(d.date)}: {qty(d.quantity)} szt. {d.incomeCcy === null ? '—' : `${n2(d.incomeCcy)} ${r.currency}`} × {d.rate.toFixed(4).replace('.', ',')}{d.incomeCcy !== null && ` = ${zl(d.incomeCcy * d.rate)}`} (PIT {zl(d.income)})</div>)}
                </details></> : <span className="muted small">w zł</span>}</td>
              <td className={'r ' + sign(r.income)}>{zl(r.income)}<div className="small">{pct(r.incomePct)}</div>
                {r.incomeAtSaleRate !== null && r.currency !== 'PLN' && Math.abs(r.income - r.incomeAtSaleRate) >= 0.01 && <div className="small muted" title="Różnica między zyskiem w zł według PIT-38 (koszt po kursie z dnia przed zakupem) a zyskiem w walucie przeliczonym po kursie z dnia przed sprzedażą">w tym kurs walut {r.income - r.incomeAtSaleRate > 0 ? '+' : '−'}{zl(Math.abs(r.income - r.incomeAtSaleRate))}</div>}</td>
              <td className="r">{r.dividends ? zl(r.dividends) : ''}</td></tr>))}</tbody>
          <tfoot><tr><th>Razem ({rows.length})</th><th></th><th></th><th></th><th className="r">{zl(sum('revenue'))}</th><th className="r">{zl(sum('cost'))}</th>
            <th className="r small">{[...rows.reduce((m, r) => r.currency && r.currency !== 'PLN' && r.incomeCcy !== null ? m.set(r.currency, (m.get(r.currency) ?? 0) + r.incomeCcy) : m, new Map<string, number>())].map(([c, v]) => <div key={c}>{n2(v)} {c}</div>)}</th>
            <th className={'r ' + sign(sum('income'))}>{zl(sum('income'))}</th><th className="r">{zl(sum('dividends'))}</th></tr></tfoot>
        </table></div>
        {rows.length > 15 && <button onClick={() => setAll(!all)}>{all ? 'Pokaż mniej' : `Pokaż wszystkie (${rows.length})`}</button>}
      </>}
      <p className="small muted">Zysk w walucie = przychód − koszt FIFO z prowizjami w walucie transakcji; „× kurs NBP” przelicza go po średnim kursie NBP z dnia przed każdą sprzedażą. Zysk zrealizowany (zł) = jak w PIT-38: przychód po kursie z dnia przed sprzedażą, koszt po kursie z dnia przed zakupem – różnica między nimi to wpływ zmiany kursu waluty. Dywidendy netto (po podatku u źródła) pokazane osobno – tylko część przypadająca na sprzedane sztuki: każda wypłata jest dzielona proporcjonalnie między sztuki trzymane w dniu wypłaty, a część sztuk, które nadal masz, tu nie wchodzi.{year !== 'all' && ` Rok ${year}: tylko sprzedaże i dywidendy z tego roku; koszt to koszt sprzedanych jednostek, także kupionych wcześniej.`}</p>
    </div>)
}

function FxExposure({ m, keep, cash }: { m: Model; keep: (a: string) => boolean; cash: Performance['cash'] }) {
  const [shock, setShock] = useState(-10)
  const rows = currencyExposure(m.engine, m.holdings, cash, m.fx, keep)
  const srt = useSort(rows, { waluta: r => r.currency, wartosc: r => r.value, udzial: r => r.share, szok: r => r.currency === 'PLN' ? null : r.value * shock / 100, od: r => r.sinceBuy })
  const foreign = rows.filter(r => r.currency !== 'PLN')
  const total = rows.reduce((s, r) => s + r.value, 0)
  const hit = foreign.reduce((s, r) => s + r.value * shock / 100, 0)
  const since = foreign.reduce((s, r) => s + (r.sinceBuy ?? 0), 0)
  return (
    <div className="card">
      <h3>Waluty i wpływ kursów</h3>
      <div className="scroll"><table className="t">
        <thead><tr>{srt.th('waluta', 'Waluta')}{srt.th('wartosc', 'Wartość', 'r')}{srt.th('udzial', 'Udział', 'r')}{srt.th('szok', <>Gdy kurs zmieni się o {shock > 0 ? '+' : ''}{shock}%</>, 'r')}{srt.th('od', 'Wpływ kursu od zakupu', 'r')}</tr></thead>
        <tbody>{srt.rows.map(r => (
          <tr key={r.currency}><td><b>{r.currency}</b></td><td className="r">{zl(r.value)}</td><td className="r">{r.share.toFixed(2).replace('.', ',')}%</td>
            <td className={'r ' + sign(r.currency === 'PLN' ? 0 : r.value * shock / 100)}>{r.currency === 'PLN' ? '—' : zl(r.value * shock / 100)}</td>
            <td className={'r ' + sign(r.sinceBuy)}>{r.sinceBuy === null ? '—' : zl(r.sinceBuy)}</td></tr>))}</tbody>
        <tfoot><tr><th>Razem</th><th className="r">{zl(total)}</th><th></th><th className={'r ' + sign(hit)}>{zl(hit)}</th><th className={'r ' + sign(since)}>{zl(since)}</th></tr></tfoot>
      </table></div>
      <label>Scenariusz: zmiana kursów walut obcych do złotego ({shock > 0 ? '+' : ''}{shock}%)
        <input type="range" min={-30} max={30} step={5} value={shock} onChange={e => setShock(+e.target.value)} /></label>
      <p className="small muted">Wartość według ekspozycji ekonomicznej: ETF na S&P 500 kupiony za złote to nadal ekspozycja na USD. Scenariusz zakłada, że ceny w walutach się nie zmieniają.
        „Wpływ kursu od zakupu” liczymy dla pozycji kupionych w walucie obcej: koszt w walucie × (kurs dziś − kurs z dnia zakupu). Dla wolnych środków w walutach go nie liczymy.</p>
    </div>)
}

/** Dzisiejszy kurs waluty użyty do wyceny; null, gdy brak kursów tej waluty. */
function rateNow(m: Model, ccy: string): number | null { try { return m.fx.rate(ccy, new Date().toISOString().slice(0, 10), false) } catch { return null } }

/** Wypłaty z rachunku razem z przelewami własnymi na zewnątrz widoku (liczba dodatnia). */
const paidOut = (p: Performance) => Math.max(0, -p.withdrawals - Math.min(0, p.transfersIn))

function Result({ m, p, keep }: { m: Model; p: Performance; keep: (a: string) => boolean }) {
  const row = (label: string, v: number, hint?: string, flow = false) => <div className="row"><span>{label}{hint && <span className="muted small"> · {hint}</span>}</span><b className={flow ? '' : sign(v)}>{zl(v)}</b></div>
  const tracked = p.endValue - p.untracked
  const accs = [...m.accounts.keys()].filter(keep)
  const ccy = viewCurrency(m.accounts.values(), m.tx, keep), ccyRate = ccy ? rateNow(m, ccy) : null
  const per = accs.length > 1 ? accs.map(a => ({ a, p: performance(m.engine, m.tx, m.holdings, m.fx, x => x === a, undefined, m.reports, m.capital, m.capitalConfirmed) })) : []
  const perSort = useSort(per, { rachunek: x => m.engine.label(x.a), wplacono: x => x.p.paidIn, wyplacono: x => paidOut(x.p), netto: x => x.p.netInvested, wartosc: x => x.p.endValue - x.p.untracked,
    zysk: x => x.p.incomplete || !(x.p.paidIn > 0) ? null : x.p.result, stopa: x => x.p.xirr })
  if (p.untracked > 0 && tracked === 0 && p.netInvested === 0) return (
    <div className="card" id="wynik"><h3>Wynik od początku</h3>
      <p className="small warn">Ten portfel jest znany tylko z raportu brokera ({zl(p.untracked)}), bez historii operacji, więc nie znamy wpłat i nie da się policzyć wyniku ani XIRR. Zaimportuj historię operacji albo wpisz wpłaty w karcie <a href="#wplaty-bez-historii">„Wpłaty na rachunki bez historii”</a>.</p>
    </div>)
  return (
    <div className="card" id="wynik"><h3>Wynik od początku</h3>
      <div className="kpis">
        <div className="kpi"><span>Wpłaty netto</span><b>{zl(p.netInvested)}</b><span className="muted">wpłacono {zl(p.paidIn)} · wypłacono {zl(paidOut(p))}</span></div>
        <div className="kpi"><span>Wartość portfela</span><b>{zl(tracked)}</b><span className="muted">{ccy && ccyRate ? `= ${inCcy(tracked / ccyRate, ccy)} · ` : ''}{p.untracked > 0 ? 'bez rachunków z raportu' : `w tym gotówka ${zl(p.cashValue)}`}</span></div>
        {p.incomplete ? <div className="kpi hl"><span>Wynik</span><b>—</b><span className="muted">brak ceny {p.incomplete} poz.</span></div>
          : <div className="kpi hl"><span>Zysk{p.transfers.preliminary && ' (wstępny)'}</span><b className={sign(p.result)}>{zl(p.result)}</b><span className="muted">wartość minus wpłaty netto</span></div>}
        <div className="kpi"><span>Stopa roczna</span><b className={sign(p.xirr)}>{p.xirr === null ? '—' : pct(p.xirr * 100)}</b><span className="muted">XIRR: uwzględnia, kiedy wpłacałeś</span></div>
      </div>
      {p.untracked > 0 && <p className="small warn">Bez kosztu zakupu albo historii (gotówka i pozycje z raportu: {p.untrackedAccounts.map(a => m.engine.label(a)).join(', ')}) – {zl(p.untracked)}. Wchodzą do wartości portfela, ale nie do wyniku i XIRR. Uzupełnij koszt w tabeli <a href="#brakujacy-koszt">„Brak kosztu zakupu”</a>, dodaj zakupy albo wpisz wpłaty na cały rachunek w karcie <a href="#wplaty-bez-historii">„Wpłaty na rachunki bez historii”</a>.</p>}
      {p.capitalGaps.map(g => <p key={g.account} className="small warn">{m.engine.label(g.account)} – wpisane wpłaty nie wchodzą jeszcze do wyniku: {g.missing.join('; ')}. <a href="#wplaty-bez-historii">Wpłaty na rachunki bez historii</a></p>)}
      {p.xirrExcluded.length > 0 && <p className="small muted">XIRR nie obejmuje: {p.xirrExcluded.map(a => m.engine.label(a)).join(', ')} – wpłaty na te rachunki są wpisane bez dat operacji. Wynik w złotych je obejmuje.</p>}
      {per.length > 0 && <div className="scroll"><table className="t small"><thead><tr>{perSort.th('rachunek', 'Rachunek', 'l')}{perSort.th('wplacono', 'Wpłacono')}{perSort.th('wyplacono', 'Wypłacono')}{perSort.th('netto', 'Wpłaty netto')}{perSort.th('wartosc', 'Wartość')}{perSort.th('zysk', 'Zysk')}{perSort.th('stopa', 'Stopa roczna')}</tr></thead><tbody>
        {perSort.rows.map(({ a, p: q }) => { const tr = q.endValue - q.untracked; return <tr key={a}>
          <td className="l">{m.engine.label(a)} · {m.engine.wrapper(a)}</td><td className="r">{zl(q.paidIn)}</td><td className="r">{zl(paidOut(q))}</td><td className="r">{zl(q.netInvested)}</td>
          <td className="r">{zl(tr)}{(() => { const c = accountCurrency(m.accounts.get(a), m.tx), r = c && c !== 'PLN' ? rateNow(m, c) : null; return r ? <div className="muted">{inCcy(tr / r, c!)}</div> : null })()}{q.untracked > 0 && <div className="muted">+ {zl(q.untracked)} poza wynikiem</div>}</td>
          <td className={'r ' + (q.incomplete ? '' : sign(q.result))}>{q.incomplete ? <span className="muted" title="Bez ceny nie znamy wartości pozycji, więc wyniku nie da się policzyć">brak ceny {q.incomplete} poz.</span> : q.paidIn > 0 ? zl(q.result) : '—'}</td>
          <td className={'r ' + sign(q.xirr)}>{q.xirr === null ? '—' : pct(q.xirr * 100)}</td></tr> })}
      </tbody></table><p className="small muted">Przelew własny liczy się na rachunku jako wpłata lub wypłata. Gdy w widoku są obie strony, w sumie się znoszą.</p></div>}
      <details className="small" open={!p.incomplete}><summary>Skąd ten wynik{p.incomplete > 0 && ' (niepełny – bez pozycji bez ceny)'}</summary>
        {row('Wpłaty', p.deposits, undefined, true)}{row('Wypłaty', p.withdrawals, undefined, true)}
        {p.transfersIn !== 0 && row('Przelewy własne (saldo)', p.transfersIn, p.transfers.lone.length ? 'strony bez pary w tym widoku liczone jak wpłata lub wypłata' : 'różnice dat i kursów między stronami przelewów', true)}
        {p.openingInKind !== 0 && row('Papiery wniesione', p.openingInKind, 'bilans otwarcia i pozycje z raportu o znanym koszcie, np. obligacje po 100 zł', true)}
        <hr />
        {row('Zysk zrealizowany na sprzedaży', p.parts.realized, 'po prowizjach')}
        {row('Zysk niezrealizowany', p.parts.unrealized, 'bieżące ceny')}
        {row('Dywidendy', p.parts.dividends)}{row('Odsetki', p.parts.interest)}
        {row('Opłaty', p.parts.fees)}{row('Podatki pobrane (u źródła, od odsetek)', p.parts.taxes)}
        {row('Różnice kursowe i inne', p.parts.other, 'kurs gotówki walutowej, przewalutowania, braki danych')}
      </details>
      {p.incomplete > 0 ? <p className="small warn">{p.incomplete} {p.incomplete === 1 ? 'pozycja kupiona w historii nie ma' : 'pozycji kupionych w historii nie ma'} ceny, więc nie znamy {p.incomplete === 1 ? 'jej' : 'ich'} wartości. Wynik, procent i XIRR nie są pokazywane, bo brak ceny to nie strata. Uzupełnij ceny w tabeli <a href="#brakujace-ceny">„Brakujące ceny”</a> na górze.</p>
        : p.missingPrices > 0 && <p className="small warn">{p.missingPrices} pozycji z raportu bez ceny – nie wchodzą do wartości ani do wyniku. Uzupełnij je w tabeli <a href="#brakujace-ceny">„Brakujące ceny”</a> na górze.</p>}
      {p.transfers.preliminary && <div className="small warn" id="przelewy-bez-pary"><p><b>Wynik wstępny.</b> {p.transfers.lone.filter(l => !l.outside).length === 1 ? 'Jeden przelew własny nie ma' : 'Te przelewy własne nie mają'} drugiej strony w danych (np. zaimportowana tylko jedna strona). Liczę {p.transfers.lone.filter(l => !l.outside).length === 1 ? 'go' : 'je'} jak wpłatę lub wypłatę, więc nie tworzą zysku ani straty. Jeśli druga strona jest na innym rachunku – zaimportuj go; jeśli to była wpłata lub wypłata – zmień typ operacji w Transakcjach.</p>
        <ul>{p.transfers.lone.filter(l => !l.outside).slice(0, 8).map((l, i) => <li key={i}>{date(l.date)} · {m.engine.label(l.account)} · {l.amount >= 0 ? '+' : '−'}{Math.abs(l.amount).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {l.currency}</li>)}
          {p.transfers.lone.filter(l => !l.outside).length > 8 && <li>… i {p.transfers.lone.filter(l => !l.outside).length - 8} więcej</li>}</ul></div>}
      <p className="small muted">Od pierwszej transakcji. Wpłaty i wypłaty nie są zyskiem; XIRR uwzględnia terminy wpłat.</p>
    </div>
  )
}


function OpeningBanner({ m, rows }: { m: Model; rows: ReconRow[] }) {
  const [open, setOpen] = useState(false)
  const accounts = [...new Set(rows.map(r => r.account))]
  const what = (r: ReconRow) => r.symbol === null ? 'wolne środki (zł)' : r.symbol
  const fmt = (r: ReconRow, v: number) => r.symbol === null ? zl(v) : qty(v)
  return (
    <div className="card warn">
      <b>Raport brokera różni się od historii transakcji (na dzień raportu): {rows.length} {rows.length === 1 ? 'różnica' : 'różnic'}.</b>
      <p className="small">Najlepiej zaimportuj brakującą historię. Możesz też utworzyć bilans otwarcia dla jednego rachunku: papiery i wolne środki z raportu na dzień raportu,
        koszt z raportu, a gdy go brak – wycena. Bilans sam się zmniejszy, gdy później zaimportujesz historię, więc nic się nie podwoi.
        Na rachunku zwykłym popraw potem cenę i datę zakupu, inaczej podatek wyjdzie zaniżony.</p>
      {rows.some(r => r.gap) && <p className="small"><b>Sprzedaż bez zakupu:</b> historia zaczyna się od sprzedaży papieru, którego zakupu nie ma. Bilans doda zakup przed tą sprzedażą –
        sprawdź potem jego datę i koszt (Transakcje), bo od nich zależy podatek.</p>}
      <button onClick={() => setOpen(!open)}>{open ? 'Ukryj' : 'Pokaż różnice'}</button>
      {accounts.map(a => <span key={a}>{' '}<button className="primary" onClick={() => createOpening([a])}>Utwórz bilans: {m.engine.label(a)}</button></span>)}
      {open && <div className="scroll"><table className="t small"><thead><tr><th className="l">Rachunek</th><th className="l">Pozycja</th><th>Raport</th><th>Historia do dnia raportu</th><th className="l">Uwagi</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.account + (r.symbol ?? '$')}><td className="l">{r.label}</td><td className="l">{what(r)}</td><td className="r">{fmt(r, r.report)}</td><td className="r">{fmt(r, r.ledger)}</td>
          <td className="l">{r.gap ? 'sprzedaż bez zakupu – do potwierdzenia' : r.symbol !== null && r.diff < 0 ? 'historia ma więcej niż raport – bilans tego nie poprawi, sprawdź operacje' : ''}</td></tr>)}</tbody></table></div>}
    </div>
  )
}

/* ------------------------------------------------------------------ podatek */
function TaxView({ m }: { m: Model }) {
  const years = m.engine.taxYears(YEAR)
  const [sel, setY] = useState(YEAR)
  const y = years.includes(sel) ? sel : YEAR // po przywróceniu kopii albo usunięciu danych wybrany rok może zniknąć
  const p = m.engine.pit38(y)
  const issues = m.engine.dividendIssues(y)
  const divSource = useLive(() => getMeta<Record<string, 'PL' | 'zagranica'>>('dividendSource', {})) ?? {}
  const setSource = (symbol: string, v: string) => { const next = { ...divSource }; if (v) next[symbol] = v as 'PL' | 'zagranica'; else delete next[symbol]; return setMeta('dividendSource', next) }
  const sales = m.engine.sales.filter(s => s.year === y && s.wrapper === 'Zwykły')
  const bySym = groupSum(sales, s => `${m.engine.label(s.account)}§${symLabel(s.symbol)}`, s => s.income).sort((a, b) => a[1] - b[1])
  const dv = m.engine.dividends(y)
  const brokers = m.engine.byBroker(y)
  const brSort = useSort(brokers, { broker: b => b.broker, przychod: b => b.revenue, koszt: b => b.cost, dochod: b => b.income })
  const dvSort = useSort(dv, { symbol: d => symLabel(d.symbol), brutto: d => d.gross, pobrany: d => d.wht, doplata: d => d.due })
  return (
    <>
      <div className="card row"><span>Rok podatkowy</span>
        <select value={y} onChange={e => setY(+e.target.value)}>{years.map(x => <option key={x}>{x}</option>)}</select></div>
      <StaleRates rows={m.fx.staleSummary()} />
      <div className="kpis">
        <div className="kpi"><span>Przychód</span><b>{zl(p.revenue)}</b></div>
        <div className="kpi"><span>Koszty</span><b>{zl(p.cost)}</b></div>
        <div className="kpi"><span>Dochód</span><b className={sign(p.income)}>{zl(p.income)}</b></div>
        <div className="kpi hl"><span>Podatek</span><b>{zl(p.taxTotal)}</b></div>
      </div>
      <div className="card small">
        <div className="row"><span>Odliczenie strat z lat ubiegłych</span><b>{zl(p.lossDeduction)}</b></div>
        <div className="row"><span>Podstawa opodatkowania</span><b>{zl(p.base)}</b></div>
        <div className="row"><span>Podatek od zbycia (19%)</span><b>{zl(p.taxSales)}</b></div>
        <div className="row"><span>Dywidendy zagraniczne – do dopłaty{p.dividendsToVerify > 0 && <span className="warn"> (niepełne: {p.dividendsToVerify} do sprawdzenia)</span>}</span><b>{zl(p.taxDividends)}</b></div>
        {p.lossToCarry > 0 && <div className="row"><span>Strata do odliczenia w kolejnych 5 latach</span><b>{zl(p.lossToCarry)}</b></div>}
        <p className="muted">FIFO w ramach rachunku, kurs NBP z dnia roboczego przed transakcją, prowizje w kosztach, tylko rachunki zwykłe.
          PIT-8C brokera może się różnić (np. XTB pozwala wybrać zamykany lot). Szacunek, nie doradztwo podatkowe.</p>
      </div>
      <div className="card"><h3>Wg brokera (oczekiwany PIT-8C)</h3>
        <div className="scroll"><table className="t"><thead><tr>{brSort.th('broker', 'Broker')}{brSort.th('przychod', 'Przychód')}{brSort.th('koszt', 'Koszty')}{brSort.th('dochod', 'Dochód')}</tr></thead>
          <tbody>{brSort.rows.map(b => <tr key={b.broker}><td>{b.broker}</td><td>{zl(b.revenue)}</td><td>{zl(b.cost)}</td><td className={sign(b.income)}>{zl(b.income)}</td></tr>)}</tbody></table></div></div>
      <div className="card"><h3>Wynik wg instrumentu</h3>
        <div className="list">{bySym.map(([k, v]) => { const [acc, sym] = k.split('§'); return (
          <div key={k} className="row"><div><b>{sym}</b> <span className="muted small">{acc}</span></div><b className={sign(v)}>{zl(v)}</b></div>) })}</div></div>
      {(dv.length > 0 || issues.length > 0) && <div className="card"><h3>Dywidendy</h3>
        {issues.length > 0 && <div className="small warn"><b>⚠ Szacunek dywidend jest niepełny – {issues.length} do sprawdzenia.</b> Tych kwot nie doliczam do podatku, dopóki nie potwierdzisz źródła albo nie poprawisz wpisu w zakładce Transakcje:
          <ul>{issues.map((i, k) => <li key={k}>{i.symbol ?? 'bez symbolu'} <span className="muted">({i.label})</span>: {i.kind}, {zl(i.amount)}</li>)}</ul></div>}
        {dv.length > 0 && <div className="scroll"><table className="t small"><thead><tr>{dvSort.th('symbol', 'Symbol')}{dvSort.th('brutto', 'Brutto')}{dvSort.th('pobrany', 'Pobrany')}<th>Źródło</th>{dvSort.th('doplata', 'Dopłata')}</tr></thead>
          <tbody>{dvSort.rows.map(d => <tr key={d.account + d.symbol}><td>{symLabel(d.symbol)}</td><td>{n2(d.gross)}</td><td>{n2(d.wht)}</td>
            <td>{d.symbol === '?' ? '—' : <select aria-label={`Źródło dywidendy ${symLabel(d.symbol)}`} value={divSource[d.symbol] ?? ''} onChange={e => setSource(d.symbol, e.target.value)}>
              <option value="">{d.source === null ? 'do potwierdzenia' : `${d.source === 'PL' ? 'Polska' : 'zagranica'} – propozycja (${d.basis})`}</option>
              <option value="PL">Polska</option><option value="zagranica">zagranica</option></select>}</td>
            <td>{d.due === null ? '?' : n2(d.due)}</td></tr>)}</tbody></table></div>}
        <p className="small muted">Źródło dywidendy nie wynika z waluty wypłaty: broker może wypłacić zagraniczną dywidendę w zł. Propozycję możesz zmienić; wybór dotyczy symbolu we wszystkich latach.
          Dopłata = 19% kwoty brutto minus podatek pobrany dla tego samego waloru i rachunku. Nie sprawdzam limitu odliczenia z umowy o unikaniu podwójnego opodatkowania.</p></div>}
      <button onClick={() => download(`pit38_${y}_sprzedaze.csv`, csvFile(['data', 'rachunek', 'symbol', 'ilosc', 'przychod_pln', 'koszt_pln', 'dochod_pln'],
        sales.map(s => [date(s.date), m.engine.label(s.account), s.symbol, s.quantity, n2(s.revenue), n2(s.cost), n2(s.income)])), 'text/csv')}>Pobierz zestawienie CSV</button>
    </>
  )
}

/* ------------------------------------------------------------------ optymalizacja */
function Optimize({ m }: { m: Model }) {
  const p = m.engine.pit38(YEAR)
  const taxed = m.holdings.filter(h => h.wrapper === 'Zwykły' && h.gain !== null && !h.fromReport).sort((a, b) => a.gain! - b.gain!)
  const losses = taxed.filter(h => h.gain! < 0)
  const room = Math.max(0, p.income - p.lossDeduction)
  const usable = Math.min(-losses.reduce((s, h) => s + h.gain!, 0), room)
  const [sel, setSel] = useState(0)
  const h = m.holdings[sel]
  const [q, setQ] = useState<number | ''>('')
  const [price, setPrice] = useState<number | ''>('')
  useEffect(() => { setQ(h?.quantity ?? ''); setPrice(h?.price ?? '') }, [sel, h?.symbol])
  // #74: pozycja znana tylko z raportu nie ma partii zakupu – zamiast „brakuje sztuk w rejestrze” wyjaśniamy to przed symulacją
  const reportOnly = !!h?.fromReport
  const sim = h && !reportOnly && q !== '' && price !== '' ? m.engine.simulateSale(h.account, h.symbol, +q, +price, h.priceCurrency ?? 'PLN') : null
  return (
    <>
      <div className="card"><p><b>{YEAR}:</b> dochód ze zbycia {zl(p.income)}, podatek {zl(p.taxTotal)}.</p>
        <div className="kpis">
          <div className="kpi"><span>Straty do realizacji</span><b className="neg">{zl(losses.reduce((s, h) => s + h.gain!, 0))}</b></div>
          <div className="kpi hl"><span>Maks. oszczędność</span><b>{zl(usable * 0.19)}</b></div>
        </div>
        <p className="small muted">Realizacja straty przed końcem roku obniża podatek do wysokości tegorocznego dochodu. W Polsce nie ma reguły wash-sale – można sprzedać i odkupić
          (uwaga na prowizje i spread). Wycena po bieżących kursach.</p></div>
      <div className="card"><h3>Pozycje na rachunkach zwykłych</h3>
        <div className="list">{taxed.map(x => (
          <div key={x.account + x.symbol} className="row"><div><b>{symLabel(x.symbol)}</b><div className="muted small">{x.label} · od {date(x.firstLot)}</div></div>
            <div className="right"><b className={sign(x.gain)}>{zl(x.gain)}</b><div className="small muted">podatek {zl(x.gain! * 0.19)}</div></div></div>))}</div></div>
      <div className="card"><h3>Co jeśli sprzedam?</h3>
        <label>Pozycja<select value={sel} onChange={e => setSel(+e.target.value)}>
          {m.holdings.map((x, i) => <option key={i} value={i}>{symLabel(x.symbol)} – {x.label} ({qty(x.quantity)})</option>)}</select></label>
        <div className="two">
          <label>Ilość<input type="number" inputMode="decimal" value={q} max={h?.quantity} onChange={e => setQ(e.target.value === '' ? '' : +e.target.value)} /></label>
          <label>Cena ({h?.priceCurrency ?? '?'})<input type="number" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value === '' ? '' : +e.target.value)} /></label>
        </div>
        {reportOnly && h && <div className="held small" id="symulacja-raport">
          <p><b>Tej pozycji nie da się zasymulować.</b> „{symLabel(h.symbol)}” na rachunku {h.label} jest znana tylko z raportu stanu z {date(h.fromReport!)}. Aplikacja nie ma historii jej zakupu, więc nie zna dat ani kosztu partii, od których zależą dochód i podatek.</p>
          <p className="muted">Żeby policzyć sprzedaż, zaimportuj historię operacji tego rachunku albo dopisz zakup w zakładce Transakcje (data, liczba sztuk, cena, prowizja).</p>
        </div>}
        {sim && <div className="kpis">
          <div className="kpi"><span>Przychód</span><b>{zl(sim.revenue)}</b></div>
          <div className="kpi"><span>Dochód</span><b className={sign(sim.gain)}>{zl(sim.gain)}</b></div>
          <div className="kpi hl"><span>Zmiana podatku</span><b className={sim.taxDelta > 0 ? 'neg' : 'pos'}>{sim.taxDelta > 0 ? '+' : ''}{zl(sim.taxDelta)}</b></div>
        </div>}
        {sim && sim.wrapper !== 'Zwykły' && <p className="small">Rachunek {sim.wrapper}: sprzedaż nie wchodzi do PIT-38.</p>}
        {sim && sim.short > 1e-9 && <p className="small warn">Brakuje {qty(sim.short)} szt. w rejestrze – uzupełnij historię.</p>}
        {sim && sim.used.length > 0 && <p className="small muted">Loty wg FIFO: {sim.used.map(u => `${qty(u.qty)} z ${date(u.date)}`).join(', ')}</p>}
      </div>
    </>
  )
}

/* ------------------------------------------------------------------ opakowania */
/** Oszczędność z opakowań rok po roku – osobny komponent, bo sortowanie ma własny stan. */
function SavingsYears({ years }: { years: ReturnType<typeof savings>['years'] }) {
  const svSort = useSort([...years].reverse(), { rok: r => r.year, sprzedaze: r => r.sales, dochod: r => r.income, ikze: r => r.ikzeRefund, razem: r => r.total })
  return (<div className="scroll"><table className="t small"><thead><tr>{svSort.th('rok', 'Rok')}{svSort.th('sprzedaze', 'Sprzedaże')}{svSort.th('dochod', 'Dywidendy PL i odsetki')}{svSort.th('ikze', 'Zwrot IKZE')}{svSort.th('razem', 'Razem')}</tr></thead>
          <tbody>{svSort.rows.map(r => <tr key={r.year}><td>{r.year}</td><td>{zl(r.sales)}</td><td>{zl(r.income)}</td><td>{zl(r.ikzeRefund)}</td><td><b>{zl(r.total)}</b></td></tr>)}</tbody></table></div>)
}

function Wrappers({ m }: { m: Model }) {
  const jdg = useLive(() => getMeta('jdg', false))
  const pitRate = useLive(() => getMeta<number>('pitRate', 0.19))
  const years = [...new Set([YEAR, YEAR + 1, ...Object.keys(LIMITS).map(Number)])].filter(y => LIMITS[y]).sort((a, b) => b - a)
  const [y, setY] = useState(YEAR)
  const manual = useLive(() => getMeta<ManualPaid>('wrapperPaid', {}))
  const [edit, setEdit] = useState<Record<string, string>>({})
  if (jdg === undefined || pitRate === undefined || manual === undefined) return null
  const wrapped = [...m.accounts.values()].filter(a => a.wrapper !== 'Zwykły')
  const rows = contributions(m.engine, y, jdg, manual)
  const sv = savings(m.engine, m.hypo, pitRate, m.holdings, manual, !!jdg)
  const savePaid = async (w: Wrapper, v: string | null) => {
    const next = { ...manual }, k = paidKey(w, y)
    if (v === null || v.trim() === '') delete next[k]
    else { const x = +v.replace(',', '.').replace(/\s/g, ''); if (!isFinite(x) || x < 0) return; next[k] = Math.round(x * 100) / 100 }
    await setMeta('wrapperPaid', next); setEdit({ ...edit, [k]: '' })
  }
  const okiValue = m.holdings.filter(h => h.wrapper === 'OKI').reduce((s, h) => s + (h.value ?? 0), 0)
  return (
    <>
      {wrapped.length === 0 && <div className="card warn small">Żaden rachunek nie jest oznaczony jako IKE, IKZE ani OKI. Ustaw opakowanie w zakładce Więcej → Rachunki.</div>}
      <div className="card"><h3>Ile dały Ci opakowania</h3>
        <div className="kpis">
          <div className="kpi hl"><span>Razem, netto</span><b className={sign(sv.net)}>{zl(sv.net)}</b></div>
          <div className="kpi"><span>Podatek niezapłacony od sprzedaży, dywidend i odsetek</span><b>{zl(sv.realized)}</b></div>
          <div className="kpi"><span title="Najwyżej tyle, przy wystarczającym dochodzie do odliczenia; tylko od wpłat do rocznego limitu">Zwrot podatku z wpłat na IKZE (maks.)</span><b>{zl(sv.ikzeRefund)}</b></div>
          <div className="kpi"><span>Belka, której nie zapłacisz od obecnych zysków IKE/OKI</span><b>{zl(sv.unrealized)}</b></div>
          <div className="kpi"><span>Minus {IKZE_EXIT * 100}% przy wypłacie z IKZE</span><b className="neg">{zl(-sv.ikzeExit)}</b></div>
        </div>
        {sv.years.length > 0 && <SavingsYears years={sv.years} />}
        <p className="small muted">Porównanie z sytuacją, w której te same transakcje byłyby na zwykłym rachunku: FIFO, kursy NBP, 19%.
          Zwrot z IKZE liczony po Twojej stawce podatku (niżej), tylko od wpłat do rocznego limitu i przy założeniu, że masz dochód do odliczenia – to górna granica, nie pewna kwota.
          {sv.years.some(r => r.ikzePaid > r.ikzeDeductible + 0.005) && <b> Wpłaty ponad limit ({sv.years.filter(r => r.ikzePaid > r.ikzeDeductible + 0.005).map(r => r.year).join(', ')}) nie dają odliczenia.</b>}
          {' '}Limit ({jdg ? 'dla działalności' : 'zwykły'}) stosuję do wszystkich lat według obecnego ustawienia. Wartość niezrealizowana według bieżących cen. Szacunek, nie doradztwo podatkowe.</p>
      </div>
      <div className="card"><h3>Limity wpłat</h3>
        <div className="row"><span>Rok</span><select value={y} onChange={e => setY(+e.target.value)}>{years.map(x => <option key={x}>{x}</option>)}</select></div>
        <div className="scroll"><table className="t"><thead><tr><th>Opakowanie</th><th>Wpłacono</th><th>Limit</th><th>Zostało</th><th>Wpłaty w {y} wpisane przez Ciebie</th></tr></thead>
          <tbody>{rows.map(r => { const k = paidKey(r.wrapper, y); return <tr key={r.wrapper}><td>{r.wrapper}</td>
            <td>{zl(r.paid)}<div className="small muted">{r.manual !== undefined ? `wpisane ręcznie · z historii ${zl(r.imported)}` : 'z historii operacji'}</div></td>
            <td>{r.limit === null ? 'brak' : zl(r.limit)}</td>
            <td className={r.over > 0 ? 'neg' : ''}>{r.limit === null ? '—' : r.over > 0 ? `przekroczono o ${zl(r.over)}` : zl(r.left)}</td>
            <td><input inputMode="decimal" aria-label={`Wpłaty ${r.wrapper} ${y}`} placeholder={r.manual !== undefined ? String(r.manual) : 'kwota w zł'} value={edit[k] ?? ''}
              onChange={e => setEdit({ ...edit, [k]: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') savePaid(r.wrapper, edit[k] ?? '') }} style={{ width: 110 }} />
              <button className="small" disabled={!(edit[k] ?? '').trim()} onClick={() => savePaid(r.wrapper, edit[k] ?? '')}>Zapisz</button>
              {r.manual !== undefined && <button className="small" onClick={() => savePaid(r.wrapper, null)} title="Wróć do wpłat z historii operacji">Usuń</button>}</td></tr> })}</tbody></table></div>
        {rows.some(r => r.over > 0) && <p className="small warn">Nadwyżkę ponad limit instytucja powinna zwrócić. Sprawdź, czy któraś wpłata nie była przeniesieniem z innej instytucji.</p>}
        {y >= OKI.from && <p className="small">OKI nie ma limitu wpłat. Zwolnienie obejmuje średnią roczną wartość do {zl(OKI.exemptAvg)} (w tym {zl(OKI.safeAvg)} w lokatach i obligacjach oszczędnościowych).
          Obecna wartość OKI: {zl(okiValue)}. Ponad limit podatek {String((OKI.assetTax[y] ?? OKI.assetTax[OKI.from]) * 100).replace('.', ',')}% wartości rocznie.</p>}
        <p className="small muted">Wpłaty = operacje „Wpłata” na rachunkach oznaczonych jako dane opakowanie (bez bilansu otwarcia). Gdy historia nie jest zaimportowana albo jest niepełna, wpisz łączną kwotę wpłat w roku – zastąpi tę z historii (także w zwrocie podatku z IKZE). Wypłata nie przywraca limitu.</p>
      </div>
      <Calculator m={m} pitRate={pitRate} jdg={!!jdg} />
      <Allocator m={m} jdg={jdg} />
      <OkiCard m={m} />
      <div className="card"><h3>Twoje ustawienia</h3>
        <div className="row"><span>Prowadzę działalność (wyższy limit IKZE)</span><input type="checkbox" checked={jdg} onChange={e => setMeta('jdg', e.target.checked)} /></div>
        <div className="row"><span>Moja stawka podatku (zwrot z IKZE)</span>
          <select value={PIT_RATES.some(([, r]) => r === pitRate) ? pitRate : 'inna'} onChange={e => e.target.value !== 'inna' && setMeta('pitRate', +e.target.value)}>
            {PIT_RATES.map(([l, r]) => <option key={l} value={r}>{l}</option>)}<option value="inna">Inna stawka…</option></select></div>
        <div className="row"><span>Stawka w % (możesz wpisać własną)</span>
          <input type="number" inputMode="decimal" min={0} max={50} step={0.5} value={+(pitRate * 100).toFixed(2)} onChange={e => e.target.value !== '' && setMeta('pitRate', +e.target.value / 100)} /></div>
        <p className="small muted">Na ryczałcie wpłatę na IKZE odliczasz od przychodu, więc zwrot to stawka ryczałtu. Na skali liczy się Twój najwyższy próg.</p>
      </div>
      <div className="card small muted">Limity i stawki zweryfikowane {VERIFIED}. Źródła: {SOURCES.map(([t, u], i) => <span key={u}>{i > 0 && ', '}<a href={u} target="_blank" rel="noreferrer">{t}</a></span>)}.</div>
    </>
  )
}

const OKI_KINDS: [OkiKind, string][] = [['inwestycyjne', 'Kwalifikowane'], ['bezpieczne', 'Część bezpieczna'], ['niekwalifikowane', 'Niekwalifikowane']]
function useOkiOverrides() { return useLive(() => getMeta<Record<string, OkiKind>>('okiOverrides', {})) ?? {} }

function Calculator({ m, pitRate, jdg }: { m: Model; pitRate: number; jdg: boolean }) {
  const ov = useOkiOverrides()
  const taxed = m.holdings.filter(h => h.wrapper === 'Zwykły' && h.value !== null && !h.fromReport)
  const [src, setSrc] = useState(-1)
  const [amount, setAmount] = useState(10000), [yearly, setYearly] = useState(0), [years, setYears] = useState(20)
  const [ret, setRet] = useState(6), [div, setDiv] = useState(0), [qual, setQual] = useState(false)
  const h = src >= 0 ? taxed[src] : null
  useEffect(() => { if (h) { setAmount(Math.round(h.value!)); setQual(okiKind(h, ov[h.symbol]) !== 'niekwalifikowane') } }, [src])
  const exitTaxNow = h ? 0.19 * Math.max(0, h.gain ?? 0) * (amount / (h.value || 1)) : 0
  const rows = simulate({ amount, yearly, years, ret: ret / 100, div: div / 100, pitRate, okiQualified: qual, exitTaxNow })
  const z = rows.find(r => r.wrapper === 'Zwykły')!.net
  const num = (v: number, set: (x: number) => void, step = 1) => <input type="number" inputMode="decimal" step={step} value={v} onChange={e => set(e.target.value === '' ? 0 : +e.target.value)} />
  const over = (['IKE', 'IKZE'] as const).filter(w => amount > (limitFor(w, YEAR, jdg) ?? Infinity))
  return (
    <div className="card"><h3>Co jeśli zainwestuję w opakowaniu?</h3>
      <label>Skąd pieniądze<select value={src} onChange={e => setSrc(+e.target.value)}>
        <option value={-1}>Nowa kwota</option>
        {taxed.map((x, i) => <option key={i} value={i}>Przeniesienie: {symLabel(x.symbol)} – {x.label} ({zl(x.value)})</option>)}</select></label>
      <div className="three"><label>Kwota dziś (zł){num(amount, setAmount, 100)}</label><label>Dopłata co rok (zł){num(yearly, setYearly, 100)}</label><label>Lata{num(years, setYears)}</label></div>
      <div className="three"><label>Wzrost ceny % rocznie{num(ret, setRet, 0.5)}</label><label>Dywidenda % rocznie{num(div, setDiv, 0.5)}</label>
        <label>Kwalifikuje się do OKI<select value={qual ? '1' : '0'} onChange={e => setQual(e.target.value === '1')}><option value="1">Tak (aktywa PL w PLN)</option><option value="0">Nie</option></select></label></div>
      {h && <p className="small">Przeniesienie wymaga sprzedaży: podatek teraz ok. {zl(exitTaxNow)}, bo papierów nie przeniesiesz w naturze.</p>}
      <div className="scroll"><table className="t"><thead><tr><th>Opakowanie</th><th>Netto po {years} latach</th><th>vs zwykły</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.wrapper}><td>{r.wrapper}<div className="muted small">{r.note}</div></td><td><b>{zl(r.net)}</b></td>
          <td className={sign(r.net - z)}>{r.wrapper === 'Zwykły' ? '—' : (r.net - z > 0 ? '+' : '') + zl(r.net - z)}</td></tr>)}</tbody></table></div>
      {over.length > 0 && <p className="small warn">Kwota przekracza roczny limit {over.join(' i ')} – w praktyce rozłożysz ją na kilka lat.</p>}
      <p className="small muted">Model uproszczony: stały zwrot, bez prowizji i inflacji, wypłata na końcu okresu (IKE po 60., IKZE po 65. roku życia).
        Zwrot z IKZE wg stawki z ustawień. Stawka podatku OKI jest potwierdzona tylko dla 2027 r. – dla kolejnych lat to założenie. Wynik zależy od Twoich założeń – to nie prognoza.</p>
    </div>
  )
}

function Allocator({ m, jdg }: { m: Model; jdg: boolean }) {
  const [y, setY] = useState(new Date().getMonth() === 11 ? YEAR + 1 : YEAR)
  const [total, setTotal] = useState(60000), [pl, setPl] = useState(30)
  const manual = useLive(() => getMeta<ManualPaid>('wrapperPaid', {})) ?? {}
  const paid = Object.fromEntries(contributions(m.engine, y, jdg, manual).map(r => [r.wrapper, r.paid]))
  const okiValue = m.holdings.filter(h => h.wrapper === 'OKI').reduce((s, h) => s + (h.value ?? 0), 0)
  const a = allocate(total, y, jdg, paid, pl / 100, okiValue)
  return (
    <div className="card"><h3>Gdzie wpłacać w {y}?</h3>
      <div className="three"><label>Rok<select value={y} onChange={e => setY(+e.target.value)}>{[YEAR, YEAR + 1].filter(x => LIMITS[x]).map(x => <option key={x}>{x}</option>)}</select></label>
        <label>Kwota na rok (zł)<input type="number" step={1000} value={total} onChange={e => setTotal(+e.target.value)} /></label>
        <label>Część polska %<input type="number" min={0} max={100} value={pl} onChange={e => setPl(+e.target.value)} /></label></div>
      <div className="list">{a.map((x, i) => <div key={x.wrapper} className="row"><div><b>{i + 1}. {x.wrapper}</b><div className="muted small">{x.why}</div></div><b>{zl(x.amount)}</b></div>)}</div>
      <p className="small muted">Kolejność według korzyści podatkowej, po odjęciu tego, co już wpłaciłeś w {y}. Do OKI trafia tylko część polska, do wolnego limitu {zl(OKI.exemptAvg)}.
        IKE i IKZE blokują środki do emerytury – zostaw poza nimi poduszkę finansową.</p>
    </div>
  )
}

function OkiCard({ m }: { m: Model }) {
  const ov = useOkiOverrides()
  const rows = m.holdings.filter(h => h.value !== null).map(h => ({ h, kind: okiKind(h, ov[h.symbol]) }))
  const sum = (k: OkiKind, onOki = false) => rows.filter(r => r.kind === k && (!onOki || r.h.wrapper === 'OKI')).reduce((s, r) => s + r.h.value!, 0)
  const onOki = { inwestycyjne: sum('inwestycyjne', true), bezpieczne: sum('bezpieczne', true), niekwalifikowane: sum('niekwalifikowane', true) }
  const t = okiTax(onOki)
  const syms = [...new Map(rows.map(r => [r.h.symbol, r])).values()]
  return (
    <div className="card"><h3>OKI: co się kwalifikuje</h3>
      <div className="kpis">
        <div className="kpi"><span>Kwalifikowane (wszystkie rachunki)</span><b>{zl(sum('inwestycyjne'))}</b></div>
        <div className="kpi"><span>Część bezpieczna</span><b>{zl(sum('bezpieczne'))}</b></div>
        <div className="kpi"><span>Niekwalifikowane</span><b>{zl(sum('niekwalifikowane'))}</b></div>
        <div className="kpi hl"><span title="Symulacja: bieżąca wartość zamiast średniej rocznej, stawka z 2027 r.">Podatek OKI rocznie – symulacja (obecne OKI)</span><b>{zl(t.tax)}</b></div>
      </div>
      <details className="small"><summary>Ustaw kwalifikację instrumentów ({syms.length})</summary>
        {syms.map(({ h, kind }) => <div key={h.symbol} className="row"><span>{symLabel(h.symbol)} <span className="muted">{h.region} · {h.exposure}</span></span>
          <select value={kind} onChange={e => setMeta('okiOverrides', { ...ov, [h.symbol]: e.target.value })}>{OKI_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>)}
      </details>
      <p className="small muted">Propozycja: polskie papiery w PLN = kwalifikowane, obligacje skarbowe = część bezpieczna. Ustawa wymaga spółki z kapitałem w PLN
        albo funduszu z co najmniej 70% takich aktywów – sprawdź i popraw. Podatek liczony od bieżącej wartości zamiast średniej rocznej; niekwalifikowane od całej wartości (założenie ostrożne).</p>
    </div>
  )
}

/* ------------------------------------------------------------------ transakcje */
const blank = (account: string): Tx => ({ account, date: new Date().toISOString(), type: 'BUY', symbol: '', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' })

/** A08: usuwa operację i przez kilka sekund pozwala ją przywrócić (z tym samym identyfikatorem). */
async function deleteTx(id: number) {
  const row = await db.tx.get(id)
  if (!row) return
  await db.tx.delete(id)
  offerUndo(`Usunięto: ${TX_PL[row.type]}${row.symbol ? ' ' + row.symbol : ''} z ${row.date.slice(0, 10).split('-').reverse().join('.')}`, () => db.tx.put(row))
}
async function deleteLoss(year: number) {
  const row = await db.losses.get(year)
  if (!row) return
  await db.losses.delete(year)
  offerUndo(`Usunięto stratę za ${year} r.`, () => db.losses.put(row))
}

function TxForm({ m, init, onDone, onSaved }: { m: Model; init: Tx; onDone: () => void; onSaved?: (id: number, row: Tx, isNew: boolean) => void }) {
  const stored = init.at ?? init.date // #52: formularz pracuje na zapisie z bazy, nie na czasie przeliczonym przez model
  const [t, setT] = useState<Tx>(() => ({ ...init, at: undefined, date: toLocalInput(stored), ...(!init.id && m.accounts.get(init.account)?.currency && init.currency === 'PLN' ? { currency: m.accounts.get(init.account)!.currency! } : {}) }))
  // zalecenie 01: waluta nowej operacji podąża za rachunkiem, dopóki użytkownik nie zmieni jej ręcznie
  const [ccyTouched, setCcyTouched] = useState(false)
  const set = (k: keyof Tx, v: any) => { if (k === 'currency') setCcyTouched(true); setT(k === 'account' && !t.id && !ccyTouched && m.accounts.get(v)?.currency ? { ...t, account: v, currency: m.accounts.get(v)!.currency! } : { ...t, [k]: v }) }
  const target = m.accounts.get(t.account)
  const cashType = !['BUY', 'SELL', 'SPLIT'].includes(t.type), split = t.type === 'SPLIT'
  const [err, setErr] = useState<string | null>(null)
  // A01: kwotę wpisuje się zawsze bez znaku – znak wynika z typu; „zwrot lub korekta” odwraca go tam, gdzie to dozwolone, przelew ma kierunek
  const flippable = FLIPPABLE.includes(t.type), transfer = t.type === 'TRANSFER'
  const [flip, setFlip] = useState(() => FLIPPABLE.includes(init.type) && oppositeSign(init))
  const [out, setOut] = useState(() => init.amount < 0)
  const amountOf = (v: number) => transfer ? Math.abs(v) * (out ? -1 : 1) : signedAmount(t.type, v, flip)
  const effect = amountOf(t.amount || 1) < 0 ? 'zmniejszy gotówkę na rachunku' : 'zwiększy gotówkę na rachunku'
  // #107: podział nie przechowuje kwoty, ceny ani prowizji – zanim zapis je wyzeruje, pokazujemy, co zniknie
  const zeroed = split ? splitCashFields(t as unknown as Record<string, unknown>) : []
  const save = async () => {
    try {
      // #52: bez zmiany czasu zostaje oryginalny znacznik; #51: ta sama walidacja co przy imporcie i w kopii
      const { at: _at, ...clean } = t
      const row = { ...clean, date: fromLocalInput(t.date, stored), symbol: t.symbol?.trim() || undefined, name: t.name || t.symbol?.trim(), ...(split ? { price: 0, fee: 0, amount: 0 } : cashType ? { amount: amountOf(t.amount) } : {}) }
      const probs = txProblems(row as unknown as Record<string, unknown>)
      if (probs.length) throw new Error(`Nie zapisano: ${probs.join(', ')}.`)
      if (!t.id && m.accounts.get(t.account)?.archived) throw new Error('Rachunek jest w archiwum – przywróć go w Więcej › Rachunki, żeby dodać operację.')
      const id = t.id ? (await db.tx.update(t.id, row), t.id) : await db.tx.add({ ...row, source: 'manual' })
      onSaved?.(id, { ...row, id } as Tx, !t.id)
      onDone()
    } catch (e: any) { setErr(e.message) }
  }
  return (
    <div className="card form">
      <h3>{t.id ? 'Edytuj transakcję' : target ? `Nowa transakcja na: ${target.label}` : 'Nowa transakcja'}</h3>
      <label>Rachunek<select value={t.account} onChange={e => set('account', e.target.value)}>
        {!target && <option value="">— Wybierz rachunek —</option>}
        {[...m.accounts.values()].filter(a => !a.archived || a.key === t.account).map(a => <option key={a.key} value={a.key}>{a.label}{a.archived ? ' (archiwum)' : ''}</option>)}</select></label>
      {m.accounts.get(t.account)?.archived && <p className="small warn">Rachunek jest w archiwum. Zmiana jego historii zmienia też podatek i wyniki z przeszłości.</p>}
      <div className="two">
        <label>Typ<select value={t.type} onChange={e => set('type', e.target.value as TxType)}>{TX_TYPES.map(x => <option key={x} value={x}>{TX_PL[x]}</option>)}</select></label>
        <label>Data<input type="datetime-local" value={t.date} onChange={e => set('date', e.target.value)} /></label>
      </div>
      <div className="two">
        <label>Symbol<input value={t.symbol ?? ''} onChange={e => set('symbol', e.target.value)} placeholder="np. CDR.PL, IUSA" /></label>
        <label>Waluta<select value={t.currency} onChange={e => set('currency', e.target.value)}>{['PLN', 'EUR', 'USD', 'GBP', 'CHF'].map(c => <option key={c}>{c}</option>)}</select></label>
      </div>
      {split ? <label>Ile nowych akcji za 1 starą (podział 1:10 = 10, scalenie 10:1 = 0,1)<input type="number" inputMode="decimal" value={t.quantity} onChange={e => set('quantity', +e.target.value)} />
        <span className="small muted">Podział zmienia liczbę sztuk we wszystkich partiach kupionych wcześniej na tym rachunku; koszt i daty zakupu zostają. Wpisz datę pierwszego dnia notowań po podziale.</span></label>
      : !cashType ? <div className="three">
        <label>Ilość<input type="number" inputMode="decimal" value={t.quantity} onChange={e => set('quantity', +e.target.value)} /></label>
        <label>Cena<input type="number" inputMode="decimal" value={t.price} onChange={e => set('price', +e.target.value)} /></label>
        <label>Prowizja<input type="number" inputMode="decimal" value={t.fee} onChange={e => set('fee', +e.target.value)} /></label>
      </div> : <><label>Kwota (bez znaku – {effect})<input type="number" inputMode="decimal" min={0} value={Math.abs(t.amount)} onChange={e => set('amount', Math.abs(+e.target.value))} /></label>
        {flippable && <label className="check"><input type="checkbox" checked={flip} onChange={e => setFlip(e.target.checked)} /> Zwrot lub korekta (odwraca znak kwoty)</label>}
        {transfer && <label>Kierunek przelewu<select value={out ? 'out' : 'in'} onChange={e => setOut(e.target.value === 'out')}><option value="in">przychodzący (środki przyszły na rachunek)</option><option value="out">wychodzący (środki wyszły z rachunku)</option></select></label>}</>}
      <label>Notatka<input value={t.note ?? ''} onChange={e => set('note', e.target.value)} /></label>
      {zeroed.length > 0 && <p className="small warn">⚠ Zapis wyzeruje: {zeroed.map(z => `${z.label} ${n2(z.value)} ${t.currency}`).join(', ')}. Podział zmienia tylko liczbę sztuk, więc te wartości już teraz nie wchodzą do wyliczeń. Jeśli to była osobna operacja pieniężna (np. wypłata za ułamki akcji), zanotuj kwotę i dodaj ją osobną operacją – po zapisie nie będzie jej tutaj widać.</p>}
      {err && <p className="small warn">⚠ {err}</p>}
      <div className="row">
        {t.id && t.source !== 'xtb' && <button className="danger push" onClick={async () => { await deleteTx(t.id!); onDone() }}>Usuń</button>}
        <button className={t.id && t.source !== 'xtb' ? '' : 'push'} onClick={onDone}>Anuluj</button>
        <button className="primary" onClick={save} disabled={!target} title={target ? '' : 'Najpierw wybierz rachunek'}>{t.id || !target ? 'Zapisz' : `Zapisz na ${target.label}`}</button></div>
    </div>
  )
}

const LEVEL_PL: Record<ImportIssue['level'], string> = { error: 'nie zaimportowano', warning: 'zaimportowano – sprawdź', mismatch: 'niezgodność z raportem' }
const STATUS_PL: Record<ImportIssue['status'], string> = { open: 'otwarte', fixed: 'poprawione', ignored: 'pominięte' }
const setStatus = (i: ImportIssue, status: ImportIssue['status'], why: string) =>
  db.issues.update(i.id!, { status, history: [...(i.history ?? []), { at: new Date().toISOString(), status, why }] })

/** Rejestr problemów importu: co nie weszło albo nie zgadza się z raportem, i gdzie tego szukać w pliku. */
function Issues({ m, onFix }: { m: Model; onFix: (i: ImportIssue) => void }) {
  const all = useLive(() => db.issues.toArray()) ?? []
  const [show, setShow] = useState<'open' | 'all'>('open')
  if (!all.length) return null
  const open = all.filter(i => i.status === 'open')
  const list = (show === 'open' ? open : all).sort((a, b) => (a.file + a.where).localeCompare(b.file + b.where, 'pl', { numeric: true }))
  const exportCsv = () => download('rejestr_importu.csv', csvFile(['plik', 'broker', 'rachunek', 'miejsce w pliku', 'data', 'papier', 'kwota', 'waluta', 'rodzaj', 'powód', 'treść wiersza', 'status', 'import'],
    all.map(i => [i.file, i.broker, i.account ? m.engine.label(i.account) : '', i.where, i.date?.slice(0, 10), i.symbol, i.amount, i.currency, LEVEL_PL[i.level], i.reason, i.raw, STATUS_PL[i.status], i.at.slice(0, 16)])), 'text/csv')
  return (
    <div className={`card${open.length ? ' warn' : ''}`}>
      <div className="row"><h3>Do poprawy ({open.length})</h3>
        <select value={show} onChange={e => setShow(e.target.value as any)}><option value="open">otwarte</option><option value="all">wszystkie ({all.length})</option></select>
        <button onClick={exportCsv}>Eksport CSV</button></div>
      {!list.length && <p className="small muted">Brak otwartych problemów.</p>}
      {list.slice(0, 100).map(i => (
        <div key={i.id} className="issue small">
          <div><b>{LEVEL_PL[i.level]}</b>{i.status !== 'open' && <> · {STATUS_PL[i.status]}</>} · {i.reason}</div>
          <div className="muted">{i.file} · {i.where}{i.date ? ` · ${date(i.date)}` : ''}{i.symbol ? ` · ${symLabel(i.symbol)}` : ''}{i.amount !== undefined ? ` · ${n2(i.amount)} ${i.currency ?? ''}` : ''}</div>
          <code className="raw">{i.raw}</code>
          {i.proposal && i.status === 'open' && <div className="small">Propozycja: {TX_PL[i.proposal.type]} {['BUY', 'SELL'].includes(i.proposal.type) ? <>{i.proposal.quantity ? `${qty(i.proposal.quantity)} × ` : ''}{i.proposal.symbol}{i.proposal.quantity ? ` po ${n2(i.proposal.price)} ${i.proposal.currency}` : ' (ilość i cena do uzupełnienia)'}</> : <>{n2(i.proposal.amount)} {i.proposal.currency}</>} z {date(i.proposal.date)}. Nic nie jest dodawane bez Twojej akceptacji – sprawdź datę w formularzu i zapisz.</div>}
          <div className="row">
            {i.status === 'open' ? <>
              {i.account && i.proposal && <button className="primary" onClick={() => onFix(i)}>{i.proposal.label}…</button>}
              {i.account && !i.proposal && <button onClick={() => onFix(i)}>{i.level === 'warning' ? 'Dodaj korektę' : 'Dodaj transakcję'}</button>}
              <button onClick={() => setStatus(i, 'fixed', 'oznaczone przez Ciebie jako poprawione')}>Poprawione</button>
              <button onClick={() => setStatus(i, 'ignored', 'pominięte przez Ciebie')}>Pomiń</button>
            </> : <button onClick={() => setStatus(i, 'open', 'otwarte ponownie przez Ciebie')}>Otwórz ponownie</button>}
            {(i.history?.length ?? 0) > 1 && <details className="small"><summary>Historia ({i.history!.length})</summary>{i.history!.map((h, j) => <div key={j}>{date(h.at)} · {STATUS_PL[h.status]} · {h.why}</div>)}</details>}
          </div>
        </div>))}
    </div>
  )
}

/** Zalecenie 01: jak długo widać potwierdzenie zapisu i wyróżnienie pokazanego wpisu. */
const SAVED_MS = 8000, HIGHLIGHT_MS = 2000
function Transactions({ m }: { m: Model }) {
  const [edit, setEdit] = useState<Tx | null>(null)
  const [fixing, setFixing] = useState<ImportIssue | null>(null)
  const [f, setF] = useState('')
  const [acc, setAcc] = useState('')
  const list = useMemo(() => [...m.tx].sort((a, b) => b.date.localeCompare(a.date))
    .filter(t => (!acc || t.account === acc) && (!f || (t.symbol ?? '').toLowerCase().includes(f.toLowerCase()))), [m.tx, f, acc])
  // zalecenie 01: nowa operacja trafia na rachunek z filtra listy; przy wielu rachunkach bez filtra formularz prosi o wybór
  const first = defaultAccount({ filter: acc, accounts: m.accounts.values() })
  const anyActive = activeAccounts(m.accounts.values()).length > 0
  const [saved, setSaved] = useState<{ id: number; text: string; account: string } | null>(null)
  const [pin, setPin] = useState<number | null>(null), [flash, setFlash] = useState(false)
  const scrollBack = useRef<number | null>(null)
  const open = (t: Tx) => { scrollBack.current = window.scrollY; setEdit(t) }
  const show = () => {
    if (!saved) return
    // wpis musi być na liście: filtr rachunku i wyszukiwarka nie mogą go ukrywać
    if (acc && acc !== saved.account) setAcc(saved.account)
    setF(''); setPin(saved.id); scrollBack.current = null
  }
  // powrót z formularza (Zapisz albo Anuluj) w to samo miejsce listy
  useEffect(() => { if (!edit && scrollBack.current !== null) { window.scrollTo(0, scrollBack.current); scrollBack.current = null } }, [edit])
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(s => s && s.id === saved.id && pin === null ? null : s), SAVED_MS); return () => clearTimeout(t) }, [saved, pin])
  // wyróżnienie gaśnie po chwili od wskazania wpisu; kolejne przeliczenia danych go nie przedłużają
  useEffect(() => {
    if (pin === null) return
    setFlash(true); setSaved(null)
    const t = setTimeout(() => setFlash(false), HIGHLIGHT_MS) // wpis zostaje na liście, gaśnie tylko wyróżnienie
    return () => clearTimeout(t)
  }, [pin])
  // przewinięcie do wskazanego wpisu RAZ – gdy tylko pojawi się na liście; późniejsze przeliczenia modelu nie zabierają już ekranu
  const scrolled = useRef<number | null>(null)
  useEffect(() => {
    if (pin === null) { scrolled.current = null; return }
    if (scrolled.current === pin) return
    const el = document.getElementById(`tx-${pin}`)
    if (el) { el.scrollIntoView({ block: 'center' }); el.focus({ preventScroll: true }); scrolled.current = pin }
  }, [pin, acc, f, m.tx])
  if (edit) return <TxForm m={m} init={edit} onDone={() => { setEdit(null); setFixing(null) }}
    onSaved={(id, row, isNew) => {
      setPin(null)
      setSaved({ id, account: row.account, text: `Zapisano: ${TX_PL[row.type]}${row.symbol ? ' ' + row.symbol : ''} · ${['BUY', 'SELL'].includes(row.type) ? `${qty(row.quantity)} × ${n2(row.price)} ${row.currency}` : row.type === 'SPLIT' ? '' : `${n2(row.amount)} ${row.currency}`} na ${m.accounts.get(row.account)?.label ?? row.account}` })
      if (fixing) db.issues.update(fixing.id!, { status: 'fixed', fixTxId: id, history: [...(fixing.history ?? []), { at: new Date().toISOString(), status: 'fixed', why: 'poprawione transakcją z propozycji' }] }) }} />
  const fix = (i: ImportIssue) => {
    setFixing(i)
    if (i.proposal) { const { label, ...p } = i.proposal; open({ ...p, account: i.account!, note: p.note?.includes(i.file) ? p.note : `${p.note} · ${i.file}` }); return }
    open({ ...blank(i.account && m.accounts.has(i.account) ? i.account : first ?? ''), type: i.amount !== undefined && !i.symbol ? (i.amount < 0 ? 'FEE' : 'DEPOSIT') : 'BUY',
      date: i.date ?? new Date().toISOString(), symbol: i.symbol ?? '', amount: i.amount ?? 0, currency: i.currency ?? 'PLN',
      note: `korekta importu: ${i.file}, ${i.where}` })
  }
  return (
    <>
      <SignCheckCard m={m} keep={() => true} />
      <Issues m={m} onFix={fix} />
      <YearEdgeCard m={m} onShow={t => { if (acc && acc !== t.account) setAcc(t.account); setF(''); setSaved(null); setPin(t.id!); scrollBack.current = null }} />
      {saved && <div className="card row saved" role="status"><span>{saved.text}</span>
        <span><button className="small primary" onClick={show}>Pokaż wpis</button>{' '}<button className="small" aria-label="Zamknij potwierdzenie" onClick={() => { setSaved(null); setPin(null) }}>×</button></span></div>}
      <div className="card row">
        <input placeholder="Szukaj symbolu" value={f} onChange={e => setF(e.target.value)} />
        <select value={acc} onChange={e => setAcc(e.target.value)}><option value="">Wszystkie rachunki</option>
          {[...m.accounts.values()].map(a => <option key={a.key} value={a.key}>{a.label}{a.archived ? ' (archiwum)' : ''}</option>)}</select>
        <button className="primary" disabled={!anyActive} title={!anyActive ? 'Najpierw dodaj rachunek w zakładce Więcej' : first ? `Nowa operacja na rachunku ${m.accounts.get(first)?.label ?? ''}` : 'Rachunek wybierzesz w formularzu'} onClick={() => open(blank(first ?? ''))}>+ Dodaj</button>
      </div>
      <p className="small muted">{list.length} transakcji. Transakcje z XTB odtwarzane są z eksportów (tylko podgląd).</p>
      {acc && m.accounts.get(acc)?.archived && <p className="small warn">Rachunek „{m.accounts.get(acc)!.label}” jest w archiwum – nowy wpis {first ? `trafi na ${m.accounts.get(first)?.label}` : 'wymaga wyboru innego rachunku w formularzu'}.</p>}
      <div className="card list">
        {(pin !== null && !list.slice(0, 300).some(t => t.id === pin) ? [...list.filter(t => t.id === pin), ...list.slice(0, 300)] : list.slice(0, 300)).map(t => (
          <div key={t.id} id={`tx-${t.id}`} tabIndex={t.id === pin ? -1 : undefined} className={'row tap' + (t.id === pin && flash ? ' pinned' : '')} onClick={() => t.source !== 'xtb' && open(t)}>
            <div><b>{TX_PL[t.type]} {t.symbol ?? ''}</b><div className="muted small">{date(t.date)} · {m.engine.label(t.account)} · {t.source === 'opening' ? 'bilans otwarcia' : t.source}</div></div>
            <div className="right">{t.type === 'SPLIT' ? <>{t.quantity >= 1 ? `1 : ${+t.quantity.toFixed(4)}` : `${+(1 / t.quantity).toFixed(4)} : 1`}</> : ['BUY', 'SELL'].includes(t.type) ? <>{qty(t.quantity)} × {n2(t.price)} {t.currency}</> : <>{n2(t.amount)} {t.currency}</>}
              {t.note?.includes('KOSZT = WYCENA') && <div className="small warn">uzupełnij koszt</div>}</div>
          </div>
        ))}
      </div>
    </>
  )
}

/* ------------------------------------------------------------------ więcej */
function FxCard() {
  const fb = useLive(() => getMeta<Record<string, number>>('fxFallback', {})) ?? {}
  return (
    <div className="card"><h3>Kursy walut</h3>
      <p className="small muted">Kursy średnie NBP pobierane są automatycznie (api.nbp.pl). Kursy zapasowe są używane tylko wtedy, gdy NBP jest niedostępny – wynik będzie wtedy przybliżony.</p>
      <div className="three">{['EUR', 'USD', 'GBP'].map(c => (
        <label key={c}>{c}/PLN<input type="number" inputMode="decimal" value={fb[c] ?? ''} placeholder="brak"
          onChange={e => setMeta('fxFallback', { ...fb, [c]: e.target.value === '' ? undefined : +e.target.value })} /></label>))}</div>
    </div>
  )
}

/** Ręczna klasyfikacja walorów: rynek/indeks, branża, klasa, region i waluta ekspozycji. */
function ClassCard({ m }: { m: Model }) {
  const ov = useLive(() => getMeta<Record<string, Partial<Cls>>>('classOverrides', {})) ?? {}
  const syms = [...new Map(m.holdings.map(h => [h.symbol, h])).values()].sort((a, b) => a.symbol.localeCompare(b.symbol))
  const opts = (k: keyof Cls) => [...new Set(m.holdings.map(h => h[k]).filter(Boolean) as string[])].sort()
  const set = (symbol: string, k: keyof Cls, v: string) => {
    const cur = { ...ov[symbol] }
    if (v.trim()) cur[k] = v.trim(); else delete cur[k]
    setMeta('classOverrides', { ...ov, [symbol]: cur })
  }
  const fields: [keyof Cls, string][] = [['market', 'Rynek / indeks'], ['sector', 'Branża'], ['assetClass', 'Klasa'], ['exposure', 'Waluta ekspozycji']]
  return (
    <div className="card"><details><summary><b>Klasyfikacja walorów</b> <span className="small muted">rynek, branża, klasa, waluta – do ekspozycji na pulpicie</span></summary>
      {fields.map(([k]) => <datalist key={k} id={'dl-' + k}>{opts(k).map(o => <option key={o} value={o} />)}</datalist>)}
      <div className="scroll"><table className="t small"><thead><tr><th>Walor</th>{fields.map(([k, l]) => <th key={k} className="l">{l}</th>)}<th></th></tr></thead>
        <tbody>{syms.map(h => { const auto = classify(h.symbol, h.broker, h.priceCurrency ?? 'PLN'); return (
          <tr key={h.symbol}><td><b>{symLabel(h.symbol)}</b></td>
            {fields.map(([k]) => <td key={k} className="l"><input list={'dl-' + k} defaultValue={ov[h.symbol]?.[k] ?? ''} placeholder={auto[k] ?? ''}
              onBlur={e => set(h.symbol, k, e.target.value)} /></td>)}
            <td>{ov[h.symbol] && Object.keys(ov[h.symbol]).length > 0 && <button onClick={() => { const { [h.symbol]: _, ...rest } = ov; setMeta('classOverrides', rest) }}>Przywróć</button>}</td></tr>) })}</tbody></table></div>
      <p className="small muted">Szare podpowiedzi to klasyfikacja automatyczna (skład WIG20 i branże z wbudowanej listy, stan {CLS_VERIFIED}). Wpisz własną wartość, aby ją zastąpić; puste pole przywraca automat.</p>
    </details></div>)
}

function More({ m, newVersion }: { m: Model | null; newVersion: string | null }) {
  const accounts = useLive(() => db.accounts.toArray()) ?? []
  const losses = useLive(() => db.losses.toArray()) ?? []
  const prices = useLive(() => db.prices.toArray()) ?? []
  const [ly, setLy] = useState(YEAR - 1), [la, setLa] = useState(0), [lu, setLu] = useState(0)
  const [restore, setRestore] = useState<Restore | null>(null)
  const [restored, setRestored] = useState<string[] | null>(null)
  return (
    <>
      <VersionCard next={newVersion} />
      <ImportBox />
      <AccountsCard accounts={accounts} m={m} />
      <div className="card"><h3>Straty z lat ubiegłych</h3>
        {losses.map(l => <div key={l.year} className="row"><span>{l.year}: {zl(l.amount)} (odliczono {zl(l.usedBefore)})</span><button onClick={() => deleteLoss(l.year)}>Usuń</button></div>)}
        <div className="three"><label>Rok<input type="number" value={ly} onChange={e => setLy(+e.target.value)} /></label>
          <label>Strata<input type="number" value={la} onChange={e => setLa(+e.target.value)} /></label>
          <label>Już odliczone<input type="number" value={lu} onChange={e => setLu(+e.target.value)} /></label></div>
        <button onClick={() => db.losses.put({ year: ly, amount: la, usedBefore: lu })}>Zapisz stratę</button>
        <p className="small muted">Stratę odliczasz przez 5 kolejnych lat, maks. 50% w jednym roku (albo jednorazowo do 5 mln zł – wpisz wtedy, ile już odliczono).</p>
      </div>
      <div className="card"><h3>Ceny</h3>
        <p className="small muted">Ceny pochodzą z pliku notowań i ostatnich raportów brokerów. Możesz je nadpisać; nowsze notowanie zastępuje starszą cenę.</p>
        {m && <MissingPrices holdings={m.holdings} title="Do uzupełnienia" />}
        {m && <AmbiguousPrices holdings={m.holdings} conflicts={m.conflicts} pinned={m.accountPrices} />}
        {m && <SuspectPrices rows={m.suspectPrices} label={a => m.engine.label(a)} />}
        {m && <MissingCosts holdings={m.holdings} />}
        <PriceList prices={prices} />
      </div>
      <FxCard />
      {m && <ClassCard m={m} />}
      {restore && <RestorePreview r={restore} onClose={notes => { setRestore(null); setRestored(notes ?? null) }} />}
      {restored && <div className="card" id="kopia-przywrocona" role="status"><b>Kopia przywrócona.</b> Przed zapisem została odtworzona i przeliczona na osobnych danych.
        {restored.length > 0 && <><p className="small">Uwagi, które nie są wadą pliku:</p><ul className="small">{restored.map((n, i) => <li key={i}>{n}</li>)}</ul></>}
        <button className="small" onClick={() => setRestored(null)}>Zamknij</button></div>}
      <div className="card"><h3>Kopia zapasowa i inne urządzenia</h3>
        <p className="small muted">Dane są tylko na tym urządzeniu. Aby przenieść je na telefon, wyeksportuj plik i zaimportuj go tam.</p>
        <BackupInfo dep={m} hasData={!!m && (m.tx.length > 0 || m.snapshots.length > 0)} />
        <button onClick={async () => downloadBackup('portfel')}>Eksportuj dane</button>{' '}
        <label className="btn">Importuj kopię<input type="file" accept=".json" hidden onChange={async e => {
          const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
          let d: unknown
          try { d = JSON.parse(await f.text()) } catch { alert('Plik nie jest poprawną kopią (uszkodzony JSON). Dane na urządzeniu bez zmian.'); return }
          try { setRestore({ name: f.name, data: d, check: checkBackup(d), local: await localCounts() }) } catch (x: any) { alert(x.message + ' Dane na urządzeniu bez zmian.') }
        }} /></label>{' '}
        <button className="danger" onClick={() => confirm('Usunąć wszystkie dane z tego urządzenia? Tej operacji nie da się cofnąć.') && wipe()}>Usuń wszystkie dane</button>
      </div>
      {m && m.engine.warnings.length > 0 && <div className="card small">{[...new Set(m.engine.warnings)].slice(0, 15).map((w, i) => <div key={i}>⚠ {w}</div>)}</div>}
      <div className="card small muted"><p>Portfel – wersja 0.1. Szacunki podatkowe według stanu prawnego na 2026 r.: FIFO, kursy NBP D-1, 19%.
        Aplikacja nie jest doradztwem podatkowym ani inwestycyjnym. Dane nie opuszczają urządzenia.</p></div>
    </>
  )
}

const TABLE_LABEL: Record<TableName, string> = {
  tx: 'transakcje', accounts: 'rachunki', raw: 'dane źródłowe XTB', snapshots: 'raporty stanu', prices: 'ceny',
  losses: 'straty z lat ubiegłych', issues: 'rejestr problemów importu', valuations: 'dzienne wyceny',
}
interface Restore { name: string; data: unknown; check: BackupCheck; local: Record<TableName, number> }

/** Podgląd przed przywróceniem kopii (audyt #20 A): co się zmieni, wybór przy brakach starszej kopii. */
function RestorePreview({ r, onClose }: { r: Restore; onClose: (notes?: string[]) => void }) {
  const { check: c, local } = r
  const current = useLive(async () => Object.fromEntries((await db.meta.bulkGet(SETTINGS_KEYS)).filter(Boolean).map(m => [m!.key, m!.value])))
  const [v1, setV1] = useState<'keep' | 'defaults'>('keep')
  const [miss, setMiss] = useState<'clear' | 'keep'>('clear')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lostMissing = c.missing.filter(t => local[t] > 0)
  const show = (v: unknown) => v === undefined ? 'domyślne' : typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? 'tak' : 'nie') : `${Object.keys(v as object).length} poz.`
  return (
    <div className="card warn"><h3>Przywrócić kopię?</h3>
      <p className="small">Plik {r.name}{c.exportedAt && <>, z dnia {date(c.exportedAt)}</>} (wersja {c.version}). Zastąpi dane na tym urządzeniu:</p>
      <div className="scroll"><table className="t small"><thead><tr><th className="l">Dane</th><th>Na urządzeniu</th><th>W kopii</th></tr></thead><tbody>
        {(Object.keys(TABLE_LABEL) as TableName[]).map(t => <tr key={t}><td className="l">{TABLE_LABEL[t]}</td><td className="r">{local[t]}</td><td className="r">{c.missing.includes(t) ? 'brak sekcji' : c.counts[t]}</td></tr>)}
      </tbody></table></div>
      {c.settings ? <>
        <p className="small">Ustawienia wpływające na wyniki zostaną wzięte z kopii (brak w kopii = wartość domyślna):</p>
        <div className="scroll"><table className="t small"><tbody>{SETTINGS_KEYS.filter(k => k !== 'settingsUnconfirmed').map(k => <tr key={k}><td className="l">{SETTING_LABEL[k]}</td><td>{show(current?.[k])} → {show(c.settings![k])}</td></tr>)}</tbody></table></div>
      </> : <>
        <p className="small"><b>Starsza kopia bez ustawień</b> (stawka podatku, JDG, OKI, ręczne klasyfikacje, kursy zapasowe). Nie da się ich odczytać z pliku. Wyniki zostaną oznaczone do sprawdzenia, dopóki nie potwierdzisz ustawień.</p>
        <label className="check small"><input type="radio" checked={v1 === 'keep'} onChange={() => setV1('keep')} /> zostaw ustawienia z tego urządzenia</label>
        <label className="check small"><input type="radio" checked={v1 === 'defaults'} onChange={() => setV1('defaults')} /> przywróć wartości domyślne</label>
      </>}
      {lostMissing.length > 0 && <>
        <p className="small">Kopia nie zawiera sekcji: {lostMissing.map(t => `${TABLE_LABEL[t]} (${local[t]} na urządzeniu)`).join(', ')}. Brak sekcji to nie to samo co pusta lista.</p>
        <label className="check small"><input type="radio" checked={miss === 'clear'} onChange={() => setMiss('clear')} /> usuń je (urządzenie = dokładnie kopia)</label>
        <label className="check small"><input type="radio" checked={miss === 'keep'} onChange={() => setMiss('keep')} /> zostaw lokalne (uwaga: mogą dotyczyć innych transakcji)</label>
      </>}
      {c.orphanEdits.length > 0 && <div className="small" id="osierocone-korekty">
        <p className="small">⚠ <b>Korekty bez wpisu w kopii: {c.orphanEdits.length}.</b> Kopia zawiera poprawki wpisów z importu, ale nie zawiera samych wpisów, których dotyczą. Korekty zostaną zachowane i nic nie zmienią, dopóki nie zaimportujesz ponownie pliku źródłowego z tymi wpisami.</p>
        <details><summary>Identyfikatory wpisów</summary>{c.orphanEdits.slice(0, 50).map(id => <div key={id}>{id}</div>)}{c.orphanEdits.length > 50 && <div>… i {c.orphanEdits.length - 50} kolejnych</div>}</details>
      </div>}
      <p className="small muted">Po kliknięciu „Przywróć” kopia jest najpierw odtwarzana i przeliczana na osobnych, tymczasowych danych. Dopiero gdy to się uda, zastępuje dane na urządzeniu. Przed przywróceniem możesz wyeksportować obecne dane jako drogę powrotu.</p>
      {err && <p className="small">⚠ {err} Dane na urządzeniu bez zmian.</p>}
      <button onClick={async () => downloadBackup('portfel_przed_przywroceniem')}>Eksportuj obecne dane</button>{' '}
      <button className="danger" disabled={busy} onClick={async () => {
        setBusy(true); setErr(null)
        try { const t = await restoreBackup(r.data, { v1Settings: v1, missing: miss }); onClose(t.notes) } catch (x: any) { setErr(x.message); setBusy(false) }
      }}>{busy ? 'Sprawdzam kopię na osobnych danych…' : 'Przywróć'}</button>{' '}
      <button disabled={busy} onClick={() => onClose()}>Anuluj</button>
    </div>
  )
}

/** Po przywróceniu kopii bez ustawień: wyniki zależne od parametrów wymagają sprawdzenia. */
function SettingsCheckBanner() {
  const flag = useLive(() => getMeta('settingsUnconfirmed', false))
  if (!flag) return null
  return (
    <div className="card warn small">⚠ Przywrócona kopia nie zawierała ustawień. Wyniki zależne od stawki podatku, JDG, kwalifikacji OKI, klasyfikacji i kursów zapasowych wymagają sprawdzenia (zakładki IKE/IKZE i Więcej).{' '}
      <button onClick={() => db.meta.delete('settingsUnconfirmed')}>Sprawdziłem, ustawienia są poprawne</button></div>
  )
}
const CURRENCIES = ['PLN', 'EUR', 'USD', 'GBP', 'CHF']

/** Rachunki: ręczne dodanie, zmiana nazwy i opakowania, archiwum (plan B1). */
function AccountsCard({ accounts, m }: { accounts: Account[]; m: Model | null }) {
  // #74: wejście z pierwszego widoku („Dodaj rachunek ręcznie”) otwiera formularz od razu i przewija do niego
  const [adding, setAdding] = useState(() => { const v = openAccountForm; openAccountForm = false; return v })
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => { if (adding) card.current?.scrollIntoView({ block: 'start' }) }, [])
  const [f, setF] = useState({ broker: '', label: '', number: '', currency: 'PLN', wrapper: 'Zwykły' as Account['wrapper'] })
  const [err, setErr] = useState<string | null>(null)
  const [asking, setAsking] = useState<{ a: Account; left: AccountState } | null>(null)
  const [stateFor, setStateFor] = useState<string | null>(null)
  const active = accounts.filter(a => !a.archived), archived = accounts.filter(a => a.archived)
  const add = async () => {
    try {
      const k = newAccountKey(f.broker, f.number, new Set(accounts.map(a => a.key)))
      await db.accounts.add({ ...k, label: f.label.trim() || `${k.broker} ${f.currency}`, wrapper: f.wrapper, wrapperSet: true, currency: f.currency, manual: true })
      setAdding(false); setErr(null); setF({ ...f, broker: '', label: '', number: '' })
    } catch (e: any) { setErr(e.message) }
  }
  const [stateDirty, setStateDirty] = useState(false)
  /** Przejście do innego rachunku (albo zamknięcie) przy niezapisanych zmianach wymaga zgody użytkownika. */
  const openState = (key: string | null) => {
    if (stateFor && stateDirty && !confirm('W formularzu stanu są niezapisane zmiany. Porzucić je?')) return
    setStateDirty(false); setStateFor(key)
  }
  const archive = async (a: Account) => {
    if (!m) return // model jeszcze się liczy – bez stanu rachunku nie archiwizujemy na ślepo
    // #27 B: ten sam stan rachunku co na pulpicie (także pozycje i saldo z raportu, bilans otwarcia w papierach)
    const left = accountState(m, a.key)
    if (!left.empty) setAsking({ a, left })
    else await db.accounts.update(a.key, { archived: new Date().toISOString().slice(0, 10) })
  }
  return (
    <div className="card" id="rachunki" ref={card}><h3>Rachunki</h3>
      {active.map(a => (
        <div key={a.key} className="row">
          <input value={a.label} onChange={e => db.accounts.update(a.key, { label: e.target.value })} />
          <select aria-label={`Rodzaj rachunku ${a.label}`} value={a.wrapper} onChange={e => db.accounts.update(a.key, { wrapper: e.target.value as any, wrapperSet: true })}>{WRAPPERS.map(w => <option key={w}>{w}</option>)}</select>
          <button onClick={() => openState(stateFor === a.key ? null : a.key)} title="Wpisz papiery, aktywa i gotówkę na wybrany dzień">Stan na dzień</button>
          <button disabled={!m} onClick={() => archive(a)} title="Przenieś do archiwum – historia zostaje">Archiwizuj</button>
        </div>))}
      {/* #49: osobna instancja formularza dla każdego rachunku (key) – stan pól nie przechodzi z rachunku na rachunek */}
      {stateFor && accounts.find(a => a.key === stateFor) && <ManualReportForm key={stateFor} a={accounts.find(a => a.key === stateFor)!} onDirty={setStateDirty} onDone={() => { setStateDirty(false); setStateFor(null) }} />}
      {!active.length && <p className="small muted">Brak rachunków. Zaimportuj plik od brokera albo dodaj rachunek ręcznie.</p>}
      {asking && <div className="held small">
        <p>Na rachunku <b>{asking.a.label}</b> coś jeszcze zostało{asking.left.report ? ` (stan z ${date(asking.left.report.asOf)}, ${asking.left.report.source})` : ' (według historii operacji)'}:</p>
        <ul>
          {asking.left.positions.map((p, i) => <li key={i}>{p.name} × {p.quantity}{p.value === null ? ' – wartość nieznana (brak ceny)' : ` – ${zl(p.value)}`}</li>)}
          {asking.left.cash.map(c => <li key={c.currency}>gotówka: {c.amount.toLocaleString('pl-PL', { minimumFractionDigits: 2 })} {c.currency}</li>)}
          {asking.left.cashUnknown && <li>gotówka nieznana – raport nie podaje salda</li>}
        </ul>
        <p className="muted">Po archiwizacji ta wartość dalej liczy się w sumie portfela, ale rachunek nie przyjmuje nowych operacji. Zwykle lepiej najpierw dopisać sprzedaż lub wypłatę.</p>
        <button onClick={() => setAsking(null)}>Anuluj</button>{' '}
        <button className="danger" onClick={async () => { await db.accounts.update(asking.a.key, { archived: new Date().toISOString().slice(0, 10) }); setAsking(null) }}>Archiwizuj mimo to</button>
      </div>}
      {!adding ? <button onClick={() => setAdding(true)}>+ Dodaj rachunek</button> : <div className="form">
        <div className="two">
          <label>Instytucja<input value={f.broker} onChange={e => setF({ ...f, broker: e.target.value })} placeholder="np. Bossa, Revolut, bank" /></label>
          <label>Nazwa<input value={f.label} onChange={e => setF({ ...f, label: e.target.value })} placeholder="np. Konto emerytalne" /></label>
        </div>
        <div className="three">
          <label>Numer (opcjonalnie)<input value={f.number} onChange={e => setF({ ...f, number: e.target.value })} placeholder="końcówka wystarczy" /></label>
          <label>Waluta<select value={f.currency} onChange={e => setF({ ...f, currency: e.target.value })}>{CURRENCIES.map(c => <option key={c}>{c}</option>)}</select></label>
          <label>Opakowanie<select value={f.wrapper} onChange={e => setF({ ...f, wrapper: e.target.value as any })}>{WRAPPERS.map(w => <option key={w}>{w}</option>)}</select></label>
        </div>
        {err && <p className="small">⚠ {err}</p>}
        <button className="primary" onClick={add}>Zapisz rachunek</button>{' '}<button onClick={() => { setAdding(false); setErr(null) }}>Anuluj</button>
        <p className="small muted">Numer jest potrzebny tylko po to, żeby późniejszy import od tego brokera trafił na ten sam rachunek (wpisz pełny numer z wyciągu).</p>
      </div>}
      {archived.length > 0 && <details className="small"><summary>Archiwum ({archived.length})</summary>
        {archived.map(a => <div key={a.key} className="row"><span>{a.label} · od {a.archived}</span><button onClick={() => db.accounts.update(a.key, { archived: undefined })}>Przywróć</button></div>)}
        <p className="muted">Historia rachunków z archiwum zostaje w podatku, wynikach i wykresach. Nie można dodawać na nich nowych operacji.</p>
      </details>}
      <p className="small muted">Opakowanie decyduje o podatku: IKE/IKZE/OKI nie wchodzą do PIT-38.</p>
    </div>
  )
}

/** Ręczny stan rachunku na dzień (plan B2): papiery wg jednostek, aktywa wg kwoty, wolne środki. */
function ManualReportForm({ a, onDone, onDirty }: { a: Account; onDone: () => void; onDirty?: (dirty: boolean) => void }) {
  const cur = useLive(async () => (await db.snapshots.get(a.key)) ?? null, [a.key])
  const [asOf, setAsOfRaw] = useState(new Date().toISOString().slice(0, 10))
  const [rows, setRowsRaw] = useState<ManualRow[] | null>(null)
  const [cash, setCashRaw] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const touch = () => onDirty?.(true)
  const setRows = (r: ManualRow[]) => { setRowsRaw(r); touch() }
  const setCash = (v: string) => { setCashRaw(v); touch() }
  const setAsOf = (v: string) => { setAsOfRaw(v); touch() }
  useEffect(() => {
    if (cur === undefined || rows) return
    if (cur && cur.account !== a.key) return // nigdy nie wypełniaj formularza stanem innego rachunku
    setRowsRaw(rowsFrom(cur ?? undefined)); if (cur?.cash !== undefined) setCashRaw(String(cur.cash))
  }, [cur])
  if (!rows) return <p className="small muted">Wczytuję stan rachunku {a.label}…</p>
  const ccy = a.currency ?? 'PLN'
  const blankRow = (kind: ManualRow['kind']): ManualRow => ({ kind, symbol: '', name: '', quantity: kind === 'amount' ? 1 : 0, price: null, currency: ccy, cost: null })
  const upd = (i: number, k: keyof ManualRow, v: any) => setRows(rows.map((r, j) => j === i ? { ...r, [k]: v } : r))
  const num = (v: string) => v.trim() === '' ? null : +v.replace(',', '.')
  const prevForeign = foreignPrevious(cur)
  const save = async () => {
    try {
      await db.transaction('rw', db.snapshots, db.prices, async () => {
        // stan czytany w tej samej transakcji co zapis: poprzednik zawsze należy do tego rachunku
        const now = (await db.snapshots.get(a.key)) ?? undefined
        if (now && now.account !== a.key) throw new Error('Zapisany stan należy do innego rachunku – przerwano bez zmian.')
        const s = buildManualReport(a, asOf, rows, num(cash), now && foreignPrevious(now) ? { ...now, previous: undefined } : now)
        if (s.account !== a.key || (s.previous && s.previous.account !== a.key)) throw new Error('Niezgodny rachunek stanu – przerwano bez zmian.')
        await db.snapshots.put(s)
        for (const p of snapshotPrices(s)) {
          const old = await db.prices.get(p.symbol)
          if (!old || old.asOf <= s.asOf || old.source === 'ręcznie') await db.prices.put({ symbol: p.symbol, price: p.price, currency: p.currency, asOf: s.asOf, source: 'ręcznie' })
        }
      })
      onDone()
    } catch (e: any) { setErr(e.message) }
  }
  const restore = async () => {
    try {
      await db.transaction('rw', db.snapshots, db.prices, async () => {
        const now = await db.snapshots.get(a.key)
        const p = now?.previous
        if (!p) throw new Error('Brak poprzedniego stanu.')
        if (p.account !== a.key) throw new Error('Poprzedni stan należy do innego rachunku – nie można go przywrócić.')
        await db.snapshots.put(p)
        for (const x of snapshotPrices(p)) {
          const old = await db.prices.get(x.symbol)
          // nie cofamy ceny nowszej niż przywracany stan, jeśli pochodzi z innego źródła niż cofany zapis
          if (!old || old.asOf <= p.asOf || (old.source === 'ręcznie' && old.asOf === now!.asOf)) await db.prices.put({ symbol: x.symbol, price: x.price, currency: x.currency, asOf: p.asOf, source: p.manual ? 'ręcznie' : p.broker })
        }
      })
      onDone()
    } catch (e: any) { setErr(e.message) }
  }
  return (
    <div className="held form">
      <h3>Stan rachunku {a.label} na dzień</h3>
      {cur && <p className="small muted">Obecny stan: {date(cur.asOf)}{cur.manual ? ' (wpisany ręcznie)' : ` (raport ${cur.broker})`}. Zapis zastąpi go nowym{cur.previous && !prevForeign ? '; poprzedni można przywrócić' : ''}.</p>}
      <label>Dzień<input type="date" value={asOf} onChange={e => setAsOf(e.target.value)} /></label>
      <div className="scroll"><table className="t small"><thead><tr><th className="l">Rodzaj</th><th className="l">Symbol</th><th className="l">Nazwa</th><th>Jednostki</th><th>Cena / kwota</th><th>Waluta</th><th>Koszt (zł)</th><th></th></tr></thead><tbody>
        {rows.map((r, i) => <tr key={i}>
          <td className="l">{r.kind === 'amount' ? 'kwota' : 'jednostki'}</td>
          <td>{r.kind === 'amount' ? <span className="muted" title="Aktywo wyceniane kwotą ma własny identyfikator – nie łączy się z papierem o podobnej nazwie">{r.symbol && !isAssetId(r.symbol) ? r.symbol : '—'}</span>
            : <input value={r.symbol} onChange={e => upd(i, 'symbol', e.target.value)} placeholder="np. CDR.PL" />}</td>
          <td><input value={r.name} onChange={e => upd(i, 'name', e.target.value)} placeholder={r.kind === 'amount' ? 'np. Lokata 6M' : ''} /></td>
          <td>{r.kind === 'units' ? <input type="number" value={r.quantity || ''} onChange={e => upd(i, 'quantity', +e.target.value)} /> : '—'}</td>
          <td><input type="number" value={r.price ?? ''} placeholder="brak ceny" onChange={e => upd(i, 'price', num(e.target.value))} /></td>
          <td><select value={r.currency} onChange={e => upd(i, 'currency', e.target.value)}>{CURRENCIES.map(c => <option key={c}>{c}</option>)}</select></td>
          <td><input type="number" value={r.cost ?? ''} placeholder="nieznany" onChange={e => upd(i, 'cost', num(e.target.value))} /></td>
          <td><button onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button></td>
        </tr>)}
      </tbody></table></div>
      <button onClick={() => setRows([...rows, blankRow('units')])}>+ Papier (jednostki × cena)</button>{' '}
      <button onClick={() => setRows([...rows, blankRow('amount')])}>+ Aktywo (kwota)</button>
      <label>Wolne środki w zł (puste = nie wiem)<input type="number" value={cash} onChange={e => setCash(e.target.value)} /></label>
      {ccy !== 'PLN' && <p className="small muted">Gotówkę w {ccy} wpisz jako aktywo (kwota) w walucie {ccy}.</p>}
      <p className="small muted">Bez ceny wartość pozycji jest nieznana (nie zero). Bez kosztu wynik na pozycji jest nieznany. Gdy później dopiszesz operacje, aplikacja uzgodni je z tym stanem na wskazany dzień.</p>
      {err && <p className="small">⚠ {err}</p>}
      <button className="primary" onClick={save}>Zapisz stan</button>{' '}
      {cur?.previous && !prevForeign && <button onClick={restore}>Przywróć poprzedni ({date(cur.previous.asOf)})</button>}{' '}
      <button onClick={onDone}>Anuluj</button>
      {prevForeign && <p className="small warn">⚠ Zapisany „poprzedni stan” tego rachunku pochodzi z innego rachunku (skutek naprawionego już błędu formularza) i nie można go przywrócić. Sprawdź obecny stan obu rachunków; właściwe wartości odzyskasz z wcześniejszej kopii zapasowej albo wpisując je ponownie.</p>}
    </div>
  )
}

/** #9 B: bieżąca wycena rachunku obok ostatniego stanu z raportu (data, źródło, papiery + gotówka). Do kontroli – nie sumujemy. */
function ReportStates({ m, keep, perf }: { m: Model; keep: (a: string) => boolean; perf: Performance }) {
  const rows = m.snapshots.filter(s => keep(s.account) && m.accounts.has(s.account)).map(s => {
    const r = reportState(s, m.engine, m.fx)
    const hs = m.holdings.filter(h => h.account === s.account)
    const now = hs.reduce((t, h) => t + (h.value ?? 0), 0) + perf.cash.filter(c => c.account === s.account).reduce((t, c) => t + c.pln, 0)
    return { s, r, now, missing: hs.filter(h => h.value === null).length }
  })
  const srt = useSort(rows, { rachunek: x => m.engine.label(x.s.account), raport: x => x.s.asOf, papiery: x => x.r.securities ?? x.r.securitiesKnown, gotowka: x => x.r.cash, razem: x => x.r.total, teraz: x => x.now })
  if (!rows.length) return null
  return (
    <details className="card"><summary><b>Stan z ostatnich raportów</b> <span className="small muted">– do porównania z bieżącą wyceną, nie dodaje się do sumy</span></summary>
      <div className="scroll"><table className="t small"><thead><tr>{srt.th('rachunek', 'Rachunek', 'l')}{srt.th('raport', 'Raport', 'l')}{srt.th('papiery', 'Papiery')}{srt.th('gotowka', 'Gotówka')}{srt.th('razem', 'Razem z raportu')}{srt.th('teraz', 'Wycena bieżąca')}</tr></thead>
        <tbody>{srt.rows.map(({ s, r, now, missing }) => <tr key={s.account}>
          <td className="l">{m.engine.label(s.account)}</td>
          <td className="l">{s.manual ? 'stan ręczny' : s.broker} · {date(s.asOf)}</td>
          <td className="r">{r.securities === null ? `${zl(r.securitiesKnown)} + brak ceny` : zl(r.securities)}</td>
          <td className="r">{r.cash === null ? 'nieznana' : zl(r.cash)}</td>
          <td className="r">{r.total === null ? '—' : zl(r.total)}</td>
          <td className="r">{zl(now)}{missing > 0 && <div className="muted">bez {missing} poz.</div>}</td>
        </tr>)}</tbody></table></div>
      <p className="small muted">Wartości z raportu w zł po kursie NBP z dnia raportu. Różnica między raportem a bieżącą wyceną to nie tylko zmiana cen – także wpłaty, wypłaty i transakcje po dacie raportu.</p>
    </details>
  )
}
