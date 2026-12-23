import { useEffect, useRef, useState } from 'react'
import { db, getMeta } from './db'
import { cleanupTrials } from './restore'
import { BackupOutcome, BackupReminder, usePersist } from './ui/Backup'
import { buildModel, modelInputs, syncOpenings, useLive, type Model } from './model'
import { n2, qty, date } from './fmt'
import { useQuotes } from './ui/Quotes'
import { UpdateBar, useNewVersion } from './ui/Update'
import { UndoBar } from './ui/Undo'
import { useTabHistory } from './ui/nav'
import { ImportLog, Welcome } from './views/Start'
import { Begin, NoOperations } from './views/Begin'
import { Portfolio } from './views/Portfolio'
import { TaxView } from './views/Tax'
import { Optimize } from './views/Optimize'
import { Wrappers } from './views/Wrappers'
import { Transactions } from './views/Transactions'
import { More, SettingsCheckBanner } from './views/More'
import { downloadBackup } from './views/shared'
import { useExtHost } from './ext'

type Tab = 'portfel' | 'podatek' | 'optymalizacja' | 'opakowania' | 'transakcje' | 'wiecej'
const TABS: [Tab, string, string][] = [['portfel', 'Portfel', '◔'], ['podatek', 'Podatek', '%'], ['optymalizacja', 'Optymalizuj', '⇅'], ['opakowania', 'IKE/IKZE', '☂'], ['transakcje', 'Transakcje', '≡'], ['wiecej', 'Więcej', '⋯']]
let buildSeq = 0  // tylko najnowsze przeliczenie trafia na ekran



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
/** #04: zakładki, które nie słuchają wyboru portfela, mówią to w nagłówku. */
const SCOPE: Partial<Record<Tab, string>> = { podatek: 'Zakres: wszystkie rachunki zwykłe.', opakowania: 'Zakres: wszystkie rachunki IKE, IKZE i OKI.' }

export default function App() {
  const [tab, setTab] = useTabHistory<Tab>('portfel', TABS.map(t => t[0]))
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

  // moduł dodatkowy (jeśli jest): dostaje każde przeliczenie; bez modułu to wywołanie nic nie robi
  useExtHost(model, () => setTab('wiecej'))
  const empty = model && model.tx.length === 0 && model.snapshots.length === 0 && model.accounts.size === 0
  // A04: gdy są już dane (po pierwszym imporcie albo wpisie), prosimy przeglądarkę o trwałe przechowywanie
  usePersist(!!model && !empty)
  if (accepted === undefined) return null
  if (!accepted) return <Welcome />

  return (
    <div className={'app' + (newVersion ? ' has-update' : '')}>
      <UpdateBar next={newVersion} />
      <div ref={setTopbar} style={{ display: 'contents' }} />
      <header><h1>{empty ? 'Portfel' : TABS.find(([k]) => k === tab)![1]}</h1>{busy && <span className="muted small">liczę…</span>}</header>
      {!empty && SCOPE[tab] && <p className="small muted" data-scope>{SCOPE[tab]}</p>}
      {err && <div className="card warn">{err}{err.includes('Brak kursu') && <p className="small">Nie udało się pobrać kursów NBP. Sprawdź internet albo ustaw kursy zapasowe w zakładce Więcej.</p>}
        {stale && model && built && <p className="small"><b>Widzisz ostatnie udane wyliczenie z {date(built)}, godz. {new Date(built).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}.</b> Dane zmieniły się od tego czasu – kwoty poniżej mogą być nieaktualne.</p>}</div>}
      <main>
        <ImportLog />
        <SettingsCheckBanner />
        {model && !empty && <BackupReminder dep={model} onBackup={async () => { await downloadBackup() }} />}
        <BackupOutcome />
        {model && <UnpricedCard m={model} />}
        {/* #03: stan startowy jest w jednym stałym miejscu, więc kreator i podgląd kopii nie znikają, gdy pojawi się pierwszy rachunek */}
        {tab === 'portfel' && <Begin empty={!!empty} />}
        {tab === 'wiecej' || (empty && tab === 'portfel') ? null : empty ? <div className="card"><p>Najpierw dodaj dane.</p><button className="primary" onClick={() => setTab('portfel')}>Zacznij</button></div>
          : !model ? <p className="muted">Wczytuję…</p> : tab === 'portfel' && model.tx.length === 0 && model.snapshots.length === 0 && model.unpriced.length === 0 ? <NoOperations onAdd={() => setTab('transakcje')} onState={() => setTab('wiecej')} /> : (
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
          <button key={k} className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)} title={k === 'wiecej' && newVersion ? 'Jest nowa wersja aplikacji – zobacz kafelek „Wersja aplikacji”' : undefined}>
            <span className="ico">{icon}{k === 'wiecej' && newVersion && <i className="badge" aria-label="nowa wersja aplikacji" />}</span>{label}</button>
        ))}
      </nav>
    </div>
  )
}
