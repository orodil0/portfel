import { useEffect, useRef, useState, useMemo } from 'react'
import { db, getMeta } from './db'
import { cleanupTrials } from './restore'
import { ensureCostBasis } from './costBasis'
import { BackupOutcome, BackupReminder, usePersist } from './ui/Backup'
import { buildModel, modelInputs, syncOpenings, useLive, type Model } from './model'
import { n2, qty, date } from './fmt'
import { useQuotes } from './ui/Quotes'
import { UpdateBar, useNewVersion } from './ui/Update'
import { UndoBar } from './ui/Undo'
import { SHOW_EVENT, useTabHistory } from './ui/nav'
import { readStore, writeStore } from './ui/viewStore'
import { ImportLog, Welcome } from './views/Start'
import { Begin, NoOperations } from './views/Begin'
import { NetWorthCard } from './views/NetWorth'
import { Portfolio, type PortfolioView } from './views/Portfolio'
import { TaxView } from './views/Tax'
import { Optimize } from './views/Optimize'
import { Wrappers } from './views/Wrappers'
import { Transactions } from './views/Transactions'
import { More, SettingsCheckBanner } from './views/More'
import { downloadBackup } from './views/shared'
import { WealthSection } from './views/Wealth'
import { useExtHost } from './ext'

/** 06: pięć miejsc w pasku; „Dane i ustawienia” (import, kopia, rachunki) otwiera ⚙ w nagłówku. */
type Tab = 'pulpit' | 'pozycje' | 'analizy' | 'podatki' | 'historia' | 'dane'
const TABS: [Tab, string, string][] = [['pulpit', 'Pulpit', '◔'], ['pozycje', 'Pozycje', '▤'], ['analizy', 'Analizy', '↗'], ['podatki', 'Podatki', '%'], ['historia', 'Historia', '≡']]
const TITLE: Record<Tab, string> = { ...Object.fromEntries(TABS.map(([k, label]) => [k, label])) as Record<Tab, string>, dane: 'Dane i ustawienia' }
const ALL_TABS: Tab[] = [...TABS.map(t => t[0]), 'dane']
const PORTFOLIO_VIEWS: readonly Tab[] = ['pulpit', 'pozycje', 'analizy'] satisfies PortfolioView[]
/** Części zakładki „Podatki”: dawne zakładki Podatek, Optymalizuj i IKE/IKZE. */
type TaxPart = 'pit' | 'sprzedaz' | 'ike'
const TAX_PARTS: [TaxPart, string][] = [['pit', 'PIT-38'], ['sprzedaz', 'Co jeśli sprzedam'], ['ike', 'IKE/IKZE/OKI']]
const TAX_PART_KEY = 'portfel:podatki'
/** Części zakładki „Pozycje”: inwestycje (rachunki) oraz majątek poza nimi – oszczędności, nieruchomości, zobowiązania. */
type PosPart = 'inwestycje' | 'majatek'
const POS_PARTS: [PosPart, string][] = [['inwestycje', 'Inwestycje'], ['majatek', 'Majątek']]
const POS_PART_KEY = 'portfel:pozycje'
/** Cele odnośników, które leżą w innym widoku niż odnośnik: kliknięcie przełącza widok i przewija do celu. */
const ANCHOR_VIEW: Record<string, [Tab, (TaxPart | PosPart)?]> = {
  'brakujace-ceny': ['pulpit'], 'brakujacy-koszt': ['pulpit'], 'ceny-do-sprawdzenia': ['pulpit'], 'niejednoznaczne-ceny': ['pulpit'], 'kursy-nieaktualne': ['pulpit'],
  pozycje: ['pozycje', 'inwestycje'], 'wolne-srodki': ['pozycje', 'inwestycje'],
  oszczednosci: ['pozycje', 'majatek'], nieruchomosci: ['pozycje', 'majatek'], zobowiazania: ['pozycje', 'majatek'],
  wynik: ['analizy'], 'przelewy-bez-pary': ['analizy'], 'wplaty-bez-historii': ['analizy'], 'sprzedaz-bez-zakupu': ['analizy'],
  straty: ['podatki', 'pit'], oplaty: ['podatki', 'pit'], 'przelewy-ike': ['podatki', 'ike'],
  rachunki: ['dane'],
}
let buildSeq = 0  // tylko najnowsze przeliczenie trafia na ekran



/** Rachunki bez kursu waluty (#57): pokazujemy to, co wiemy, w walucie źródłowej – bez przeliczenia na zł. */
function UnpricedCard({ m }: { m: Model }) {
  if (!m.unpriced.length) return null
  return (
    <div className="card warn">
      <b>Bez przeliczenia na zł: {m.unpriced.map(u => u.label).join(', ')}</b>
      <p className="small">Brakuje kursu waluty, więc te rachunki nie wchodzą do wartości, wyniku ani podatku poniżej. Pozostałe rachunki są policzone normalnie.
        Gdy kurs wróci (internet albo kurs zapasowy w „Dane i ustawienia”, ⚙), kwoty przeliczą się same – bez ponownego importu.</p>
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
const SCOPE: Record<TaxPart, string | undefined> = { pit: 'Zakres: wszystkie rachunki zwykłe.', sprzedaz: undefined, ike: 'Zakres: wszystkie rachunki IKE, IKZE i OKI.' }

export default function App() {
  const [tab, setTab] = useTabHistory<Tab>('pulpit', ALL_TABS)
  const [taxPart, setTaxPartState] = useState<TaxPart>(() => { const v = readStore('sessionStorage', TAX_PART_KEY) as TaxPart | null; return v && TAX_PARTS.some(p => p[0] === v) ? v : 'pit' })
  const setTaxPart = (p: TaxPart) => { writeStore('sessionStorage', TAX_PART_KEY, p); setTaxPartState(p) }
  const [posPart, setPosPartState] = useState<PosPart>(() => readStore('sessionStorage', POS_PART_KEY) === 'majatek' ? 'majatek' : 'inwestycje')
  const setPosPart = (p: PosPart) => { writeStore('sessionStorage', POS_PART_KEY, p); setPosPartState(p) }
  const wealth = tab === 'pozycje' && posPart === 'majatek'
  // odnośnik do celu w innym widoku: przełączamy widok, a po ustawieniu jego pozycji strony przewijamy do celu
  const [anchor, setAnchor] = useState<{ id: string } | null>(null)
  useEffect(() => {
    const show = (e: Event) => {
      const id = (e as CustomEvent<string>).detail, to = ANCHOR_VIEW[id]
      if (!to) return
      if (to[0] === 'podatki' && to[1]) setTaxPart(to[1] as TaxPart)
      if (to[0] === 'pozycje' && to[1]) setPosPart(to[1] as PosPart)
      setTab(to[0]); setAnchor({ id })
    }
    window.addEventListener(SHOW_EVENT, show)
    return () => window.removeEventListener(SHOW_EVENT, show)
  }, [])
  useEffect(() => {
    if (!anchor) return
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => document.getElementById(anchor.id)?.scrollIntoView()) })
    return () => cancelAnimationFrame(frame)
  }, [anchor])
  const [model, setModel] = useState<Model | null>(null)
  const [busy, setBusy] = useState(false)
  /** Miejsce na pasek widoku na samej górze strony (nad nagłówkiem i komunikatami). */
  const [topbar, setTopbar] = useState<HTMLElement | null>(null)
  const [err, setErr] = useState<string | null>(null)
  // nowa wersja interfejsu: belka na samej górze, kropka przy ⚙ w nagłówku, szczegóły w kafelku „Wersja aplikacji”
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
  useEffect(() => { if (model) syncOpenings().then(ensureCostBasis).catch(e => setErr(String(e))) }, [model])

  // moduł dodatkowy (jeśli jest): dostaje każde przeliczenie; bez modułu to wywołanie nic nie robi
  useExtHost(model, () => setTab('dane'))
  const empty = model && model.tx.length === 0 && model.snapshots.length === 0 && model.accounts.size === 0
  // majątek poza rachunkami to też dane do zabezpieczenia, choć model inwestycji go nie czyta
  const wealthRows = useLive(() => db.wealth.toArray())
  const hasWealth = !!wealthRows?.length
  const backupDep = useMemo(() => [model, wealthRows], [model, wealthRows])
  // A04: gdy są już dane (po pierwszym imporcie albo wpisie), prosimy przeglądarkę o trwałe przechowywanie
  usePersist(!!model && (!empty || hasWealth))
  if (accepted === undefined) return null
  if (!accepted) return <Welcome />

  return (
    <div className={'app' + (newVersion ? ' has-update' : '')}>
      <UpdateBar next={newVersion} />
      {/* 17b: na telefonie pasek jest przypięty do dołu ekranu, na szerokim ekranie stoi na górze nad paskiem widoku */}
      <nav className="tabbar">
        {TABS.map(([k, label, icon]) => (
          <button key={k} className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}><span className="ico" aria-hidden="true">{icon}</span>{label}</button>
        ))}
      </nav>
      <div ref={setTopbar} style={{ display: 'contents' }} />
      <header><h1>{empty && !hasWealth ? 'Portfel' : TITLE[tab]}</h1>{busy && <span className="muted small">liczę…</span>}
        <button className={'gear' + (tab === 'dane' ? ' on' : '')} aria-label="Dane i ustawienia" aria-current={tab === 'dane' ? 'page' : undefined} onClick={() => setTab('dane')}
          title={newVersion ? 'Jest nowa wersja aplikacji – zobacz kafelek „Wersja aplikacji”' : 'Dane i ustawienia: import, kopia zapasowa, rachunki'}>
          <span className="ico" aria-hidden="true">⚙{newVersion && <i className="badge" />}</span>{newVersion && <span className="sr">nowa wersja aplikacji</span>}</button></header>
      {tab === 'pozycje' && <div className="seg" role="group" aria-label="Część pozycji" data-pos-parts>{POS_PARTS.map(([k, label]) => <button key={k} className={posPart === k ? 'on' : ''} aria-pressed={posPart === k} onClick={() => setPosPart(k)}>{label}</button>)}</div>}
      {!empty && tab === 'podatki' && <div className="seg" role="group" aria-label="Część podatków" data-tax-parts>{TAX_PARTS.map(([k, label]) => <button key={k} className={taxPart === k ? 'on' : ''} aria-pressed={taxPart === k} onClick={() => setTaxPart(k)}>{label}</button>)}</div>}
      {!empty && tab === 'podatki' && SCOPE[taxPart] && <p className="small muted" data-scope>{SCOPE[taxPart]}</p>}
      {err && <div className="card warn">{err}{err.includes('Brak kursu') && <p className="small">Nie udało się pobrać kursów NBP. Sprawdź internet albo ustaw kursy zapasowe w „Dane i ustawienia” (⚙).</p>}
        {stale && model && built && <p className="small"><b>Widzisz ostatnie udane wyliczenie z {date(built)}, godz. {new Date(built).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}.</b> Dane zmieniły się od tego czasu – kwoty poniżej mogą być nieaktualne.</p>}</div>}
      <main>
        <ImportLog />
        <SettingsCheckBanner />
        {model && (!empty || hasWealth) && <BackupReminder dep={backupDep} onBackup={async () => { await downloadBackup() }} />}
        <BackupOutcome />
        {model && <UnpricedCard m={model} />}
        {/* #03: stan startowy jest w jednym stałym miejscu, więc kreator i podgląd kopii nie znikają, gdy pojawi się pierwszy rachunek */}
        {/* bez operacji inwestycyjnych pulpit nie ma Portfolio, więc kartę majątku netto pokazujemy tutaj */}
        {tab === 'pulpit' && model && hasWealth && model.tx.length === 0 && model.snapshots.length === 0 && model.unpriced.length === 0 && <NetWorthCard m={model} />}
        {tab === 'pulpit' && <Begin empty={!!empty} />}
        {/* majątek poza rachunkami nie zależy od modelu inwestycji: dostępny także bez żadnego rachunku */}
        {wealth && <WealthSection />}
        {tab === 'dane' || wealth || (empty && tab === 'pulpit') ? null : empty ? <div className="card"><p>Najpierw dodaj dane.</p><button className="primary" onClick={() => setTab('pulpit')}>Zacznij</button></div>
          : !model ? <p className="muted">Wczytuję…</p> : tab === 'pulpit' && model.tx.length === 0 && model.snapshots.length === 0 && model.unpriced.length === 0 ? <NoOperations onAdd={() => setTab('historia')} onState={() => setTab('dane')} /> : (
          <>
            {/* jedna instancja dla trzech widoków: wybrany portfel, okres i układ nie giną przy przejściu Pulpit ↔ Pozycje ↔ Analizy */}
            {PORTFOLIO_VIEWS.includes(tab) && <Portfolio m={model} topbar={topbar} view={tab as PortfolioView} />}
            {tab === 'podatki' && taxPart === 'pit' && <TaxView m={model} />}
            {tab === 'podatki' && taxPart === 'sprzedaz' && <Optimize m={model} />}
            {tab === 'podatki' && taxPart === 'ike' && <Wrappers m={model} />}
            {tab === 'historia' && <Transactions m={model} />}
          </>
        )}
        {/* jedno stałe miejsce w drzewie: widok nie jest montowany od nowa, gdy model skończy się liczyć (podgląd kopii i wpisane pola zostają) */}
        {tab === 'dane' && <More m={model ?? null} newVersion={newVersion} />}
      </main>
      <UndoBar />
    </div>
  )
}
