import { withoutPrices } from '../core/dataGaps'
import { IsinQuestions } from '../ui/IsinQuestions'
import { SplitPending } from '../ui/SymbolSplits'
import { handMark } from '../core/validate'
import { MEASURES } from '../ui/labels'
import { symLabel } from '../core/assetId'
import { AssetIdsCard } from '../ui/AssetIds'
import { createPortal } from 'react-dom'
import { dividendPayback } from '../core/dividendPayback'
import { splitItems, cents, type SplitItem } from '../core/resultSplit'
import { UncostedSales } from '../ui/Uncosted'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { accountCurrency, viewCurrency } from '../core/accounts'
import { db, getMeta, setMeta, updateMeta, setMetaEntry } from '../db'
import { useSort } from '../ui/sort'
import { createOpening, reconcile, reconIssues, useLive, type Model, type ReconRow, type TxEdit } from '../model'
import { TX_PL, WRAPPERS, type Tx } from '../core/types'
import { zl, n2, qty, pct, date, sign, inCcy, zlSigned } from '../fmt'
import { performance } from '../core/performance'
import type { Holding } from '../core/tax'
import { QuotesStatus } from '../ui/Quotes'
import { Dividends } from '../ui/Dividends'
import { Dashboard } from '../ui/Dashboard'
import { ExtSlot } from '../ext'
import { CapitalCard } from '../ui/Capital'
import { AmbiguousPrices, MissingCosts, MissingPrices, saveReportCost, StaleRates, SuspectPrices } from '../ui/Prices'
import { UncheckedNote } from '../ui/Unchecked'
import { costKey } from '../core/reports'
import { assets, isBond, scopeKeep, scopeOptions } from '../core/view'
import { closedPositions, currencyExposure } from '../core/exposure'
import { CLS_VERIFIED } from '../core/classify'
import type { Performance, XirrReason } from '../core/performance'
import { type ManualPaid } from '../core/wrappers'
import { downloadBackup } from './shared'
import { ExpandRow } from '../ui/ExpandRow'
import { useWide } from '../ui/useWide'
import { Todo } from '../ui/Todo'
import { topPositions } from '../core/topPositions'
import { GOTO_POSITION } from '../ui/ResultMap'
import { SHOW_EVENT } from '../ui/nav'
import { TxForm, blank, deleteTx } from './Transactions'
import { ReportStates } from './More'
import { localDay } from '../core/day'
import { NetWorthCard } from './NetWorth'

/* ------------------------------------------------------------------ portfel */
/** Paski struktury: szerokość = udział w podstawie (nie w największej kategorii), kwota i udział zawsze widoczne; dotknięcie pokazuje skład. */
function Bars({ title, items, group, basis }: { title: string; items: { name: string; value: number }[]; group: (i: number) => string; basis: string }) {
  const [open, setOpen] = useState<string | null>(null)
  const total = items.reduce((s, x) => s + x.value, 0)
  const rows = new Map<string, Map<string, number>>()
  items.forEach((x, i) => { const g = rows.get(group(i)) ?? rows.set(group(i), new Map()).get(group(i))!; g.set(x.name, (g.get(x.name) ?? 0) + x.value) })
  const sum = (m: Map<string, number>) => [...m.values()].reduce((s, v) => s + v, 0)
  const share = (v: number) => total > 0 ? ((v / total) * 100).toFixed(2).replace('.', ',') + '%' : '—'
  return (
    <div className="card">
      <h3>{title}</h3>
      <p className="small muted" data-basis>Podstawa: {zl(total)} · {basis}</p>
      {[...rows].sort((a, b) => sum(b[1]) - sum(a[1])).map(([k, m]) => { const v = sum(m); return (
        <div key={k}>
          <button type="button" className="bar struct" aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)}>
            <span className="bl">{k}</span><span className="bv">{zl(v)} · {share(v)}</span>
            <span className="bt"><span style={{ width: `${total > 0 ? Math.max(0, v / total) * 100 : 0}%` }} /></span>
          </button>
          {open === k && <ul className="small barparts">{[...m].sort((a, b) => b[1] - a[1]).map(([n, val]) => <li key={n}><span>{n}</span><span className="num">{zl(val)}</span></li>)}</ul>}
        </div>) })}
    </div>
  )
}

function useStored(key: string, def: string): [string, (v: string) => void] {
  const [v, setV] = useState(() => localStorage.getItem(key) ?? def)
  return [v, (x: string) => { localStorage.setItem(key, x); setV(x) }]
}

/** Sekcje pulpitu, które użytkownik może ukryć i przestawić. Wartość portfela (góra) jest zawsze widoczna. */
const SECTIONS: [string, string][] = [
  ['tiles', 'Kafelki (benchmark, podatek, najlepsza/najsłabsza)'], ['networth', 'Majątek netto i dostępne środki'], ['trend', 'Porównanie z indeksem (stopa zwrotu w okresie)'], ['value', 'Wartość portfela w czasie (wpłaty, wypłaty, waluta)'], ['top', 'Największe pozycje'], ['map', 'Mapa wyników'],
  ['open', 'Aktualne pozycje (zysk niezrealizowany)'], ['closed', 'Sprzedaże i wynik zrealizowany'], ['dividends', 'Dywidendy (wypłaty, udział walorów)'], ['result', 'Wynik od początku'],
  ['leaders', 'Największe wzrosty i spadki'], ['stocks', 'Ekspozycja akcji: rynek/indeks i branża'], ['fx', 'Waluty i wpływ kursów'], ['structure', 'Struktura portfela'],
]
type Layout = { id: string; on: boolean }[]
/** 06: sekcje dawnej zakładki „Portfel” rozdzielone na trzy widoki; zapisany układ (kolejność, ukrycie) jest wspólny i bez zmian. */
export type PortfolioView = 'pulpit' | 'pozycje' | 'analizy'
const VIEW_OF: Record<string, PortfolioView> = { tiles: 'pulpit', networth: 'pulpit', trend: 'pulpit', value: 'pulpit', top: 'pulpit', map: 'pozycje', open: 'pozycje', closed: 'pozycje',
  dividends: 'analizy', result: 'analizy', leaders: 'analizy', stocks: 'analizy', fx: 'analizy', structure: 'analizy' }
type PosMode = 'lista' | 'mapa'
const POS_MODES: [PosMode, string][] = [['lista', 'Lista'], ['mapa', 'Mapa']]
const POS_MODE_KEY = 'portfel:pozycje-widok'
/** Cele odnośników w Pozycjach: która część przełącznika Lista | Mapa je zawiera. */
const ANCHOR_POS_MODE: Record<string, PosMode> = { pozycje: 'lista', 'wolne-srodki': 'lista', 'popraw-pozycje': 'lista', 'mapa-rachunkow': 'mapa', 'mapa-pozostale': 'mapa' }
const VIEW_LABEL: Record<PortfolioView, string> = { pulpit: 'Pulpit', pozycje: 'Pozycje', analizy: 'Analizy' }
/** Cele odnośników, które leżą w sekcjach możliwych do ukrycia. */
const ANCHOR_SECTION: Record<string, string> = { pozycje: 'open', 'wolne-srodki': 'open', wynik: 'result', 'przelewy-bez-pary': 'result', 'wplaty-bez-historii': 'result', 'sprzedaz-bez-zakupu': 'result' }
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

function LayoutEditor({ layout, view, onDone }: { layout: Layout; view: PortfolioView; onDone: () => void }) {
  // zmiana liczona od układu w bazie (#310)
  const save = (change: (l: Layout) => Layout) => updateMeta<Layout | null>('layout', null, cur => change(mergeLayout(cur)))
  const toggle = (id: string, on: boolean) => save(l => l.map(y => y.id === id ? { ...y, on } : y))
  // edytor pokazuje sekcje bieżącego widoku; zamiana miejsc dotyczy sąsiadów z tego widoku w zapisanym układzie
  const mine = layout.filter(x => VIEW_OF[x.id] === view)
  const move = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= mine.length) return; void save(cur => { const a = cur.findIndex(x => x.id === mine[i].id), b = cur.findIndex(x => x.id === mine[j].id); const l = [...cur]; [l[a], l[b]] = [l[b], l[a]]; return l }) }
  return (
    <div className="card"><div className="row"><h3>Układ widoku: {VIEW_LABEL[view]}</h3><button onClick={onDone}>Gotowe</button></div>
      <p className="small muted">Zaznacz sekcje, które chcesz widzieć w tym widoku, i ustaw ich kolejność. Zapisuje się od razu na tym urządzeniu.</p>
      <div className="list">{mine.map((x, i) => (
        <div key={x.id} className="row">
          <label className="check"><input type="checkbox" checked={x.on} onChange={e => toggle(x.id, e.target.checked)} />
            <span style={{ color: 'var(--text)' }}>{SECTIONS.find(s => s[0] === x.id)?.[1]}</span></label>
          <span><button aria-label="W górę" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>{' '}<button aria-label="W dół" disabled={i === mine.length - 1} onClick={() => move(i, 1)}>↓</button></span>
        </div>))}</div>
      <button onClick={() => save(() => DEFAULT_LAYOUT)}>Przywróć domyślny układ</button>
    </div>)
}

export function Portfolio({ m, topbar, view }: { m: Model; topbar: HTMLElement | null; view: PortfolioView }) {
  const [scopeRaw, setScope] = useStored('portfel:widok', '*')
  const options = scopeOptions(m.accounts.values())
  const scope = options.some(o => o.value === scopeRaw) ? scopeRaw : '*'
  const keep = useMemo(() => scopeKeep(scope, m.accounts), [scope, m.accounts])
  const bondsApart = useLive(() => getMeta('bondsApart', false)) ?? false
  const layout = mergeLayout(useLive(() => getMeta<Layout | null>('layout', null)) ?? null)
  const [editing, setEditing] = useState(false)
  const setBonds = (together: boolean) => setMeta('bondsApart', !together)
  // #04: odnośnik do sekcji ukrytej w układzie pokazuje ją na żądanie, bez zmiany zapisanego układu
  const [peek, setPeek] = useState<{ section: string; target: string } | null>(null)
  // podgląd dotyczy tylko sekcji ukrytej w chwili kliknięcia: odnośnik z innego widoku do widocznej sekcji niczego nie zapamiętuje
  const hidden = useRef<(section: string) => boolean>(() => false)
  hidden.current = section => !layout.some(x => x.id === section && x.on)
  useEffect(() => {
    const show = (e: Event) => { const target = (e as CustomEvent<string>).detail, section = ANCHOR_SECTION[target]; if (section && hidden.current(section)) setPeek({ section, target }) }
    window.addEventListener(SHOW_EVENT, show)
    return () => window.removeEventListener(SHOW_EVENT, show)
  }, [])
  // Pozycje: przełącznik Lista | Mapa – lista (pozycje, sprzedaże) albo mapy (rachunków i wyników); wybór do zamknięcia karty przeglądarki
  const [posModeRaw, setPosModeRaw] = useState(() => sessionStorage.getItem(POS_MODE_KEY) ?? 'lista')
  const setPosMode = (v: PosMode) => { sessionStorage.setItem(POS_MODE_KEY, v); setPosModeRaw(v) }
  const isOn = (id: string) => layout.some(x => x.id === id && x.on)
  const posSwitch = isOn('map') && (isOn('open') || isOn('closed'))
  const posMode: PosMode = !posSwitch ? (isOn('map') && !isOn('open') && !isOn('closed') ? 'mapa' : 'lista') : posModeRaw === 'mapa' ? 'mapa' : 'lista'
  useEffect(() => {
    // odnośnik do listy albo do mapy przełącza na właściwą część
    const show = (e: Event) => { const part = ANCHOR_POS_MODE[(e as CustomEvent<string>).detail]; if (part) setPosMode(part) }
    window.addEventListener(SHOW_EVENT, show)
    return () => window.removeEventListener(SHOW_EVENT, show)
  }, [])
  const shown = peek && VIEW_OF[peek.section] === view && !layout.some(x => x.id === peek.section && x.on) ? peek : null
  useEffect(() => { if (shown) (document.getElementById(shown.target) ?? document.getElementById('ukryta-sekcja'))?.scrollIntoView() }, [shown?.target])
  const enable = () => { const id = shown!.section; void updateMeta<Layout | null>('layout', null, cur => mergeLayout(cur).map(x => x.id === id ? { ...x, on: true } : x)); setPeek(null) }
  // mapa wyników: przejście do pozycji (nazwa waloru; null = cała tabela); ukryta sekcja pokazuje się jako podgląd
  const [goto, setGoto] = useState<{ name: string | null } | null>(null)
  useEffect(() => {
    const on = (e: Event) => { setPosMode('lista'); setGoto({ name: (e as CustomEvent<string | null>).detail }); setPeek({ section: 'open', target: 'pozycje' }) }
    window.addEventListener(GOTO_POSITION, on)
    return () => window.removeEventListener(GOTO_POSITION, on)
  }, [])
  useEffect(() => {
    if (!goto) return
    const rows = goto.name === null ? [] : [...document.querySelectorAll<HTMLElement>(`tr[data-walor="${CSS.escape(goto.name)}"]`)]
    const el = rows[0] ?? document.getElementById('pozycje')
    if (!el) return
    el.scrollIntoView({ block: rows.length ? 'center' : 'start' })
    for (const r of rows) r.classList.add('flash')
    const t = setTimeout(() => { for (const r of rows) r.classList.remove('flash'); setGoto(null) }, 2500)
    return () => clearTimeout(t)
  }, [goto, shown?.section, posMode])
  const capManual = useLive(() => getMeta<ManualPaid>('wrapperPaid', {})), capJdg = useLive(() => getMeta('jdg', false))
  const p = performance(m.engine, m.tx, m.holdings, m.fx, keep, undefined, m.reports, m.capital, m.capitalConfirmed)
  const hs = m.holdings.filter(h => keep(h.account))
  const hv = hs.filter(h => h.value !== null)
  const missing = reconIssues(reconcile(m)).filter(r => keep(r.account))
  // do struktury portfela wliczamy wolne środki
  const items = [...hv.map(h => ({ name: symLabel(h.symbol), cls: h.assetClass, wrapper: h.wrapper, region: h.region, exposure: h.exposure, label: h.label, value: h.value! })),
    ...p.cash.filter(c => c.pln > 0).map(c => ({ name: `Wolne środki ${c.currency}`, cls: 'Gotówka', wrapper: m.engine.wrapper(c.account), region: 'Gotówka', exposure: c.currency, label: m.engine.label(c.account), value: c.pln }))]
  const equity = hv.filter(h => h.assetClass !== 'Obligacje skarbowe PL')
  const extra: Record<string, ReactNode> = {
    ukryta: shown && <div key="ukryta" className="card warn" id="ukryta-sekcja" role="status"><p>Sekcja „{SECTIONS.find(s => s[0] === shown.section)?.[1]}” jest ukryta w układzie widoku. Poniżej jej podgląd.</p>
      <button className="primary" onClick={enable}>Włącz</button> <button onClick={() => setPeek(null)}>Zamknij podgląd</button></div>,
    posmode: <div key="posmode" className="seg" role="group" aria-label="Sposób pokazania pozycji" data-pos-mode>{POS_MODES.map(([k, label]) => <button key={k} className={posMode === k ? 'on' : ''} aria-pressed={posMode === k} onClick={() => setPosMode(k)}>{label}</button>)}</div>,
    networth: <NetWorthCard key="networth" m={m} />,
    result: <div key="result" style={{ display: 'contents' }}><Result m={m} p={p} keep={keep} /><CapitalCard m={m} keep={keep} manual={capManual ?? {}} jdg={!!capJdg} /></div>,
    top: <TopPositionsCard hs={hs} bondsApart={bondsApart} />,
    open: <OpenPositions m={m} hs={hs} cash={p.cash} bondsApart={bondsApart} setBonds={setBonds} />,
    closed: <ClosedPositions m={m} keep={keep} hs={hs} />,
    dividends: <Dividends m={m} keep={keep} />,
    stocks: <><div className="grid">
      {(() => { const eq = equity.map(h => ({ name: symLabel(h.symbol), value: h.value! })), basis = 'akcje i ETF, bez obligacji i gotówki'; return <>
        <Bars title="Rynek / indeks" items={eq} group={i => equity[i].market ?? 'Nieznany'} basis={basis} />
        <Bars title="Branża" items={eq} group={i => equity[i].sector ?? 'Nieznana'} basis={basis} /></> })()}
      </div><p className="small muted">Ekspozycja akcji i ETF-ów: bez obligacji skarbowych i gotówki. Rynek i branżę rozpoznajemy z wbudowanej listy (skład WIG20 według stanu z {CLS_VERIFIED}); ETF liczony jako indeks, który naśladuje. Popraw w Dane i ustawienia › Klasyfikacja walorów.</p></>,
    fx: <FxExposure m={m} keep={keep} cash={p.cash} />,
    structure: <div className="grid">
      {([['Klasa aktywów', 'cls'], ['Typ rachunku', 'wrapper'], ['Region', 'region'], ['Rachunek', 'label']] as const).map(([title, k]) => <Bars key={k} title={title} items={items} group={i => items[i][k]} basis="całość z gotówką" />)}
    </div>,
  }
  return (
    <>
      {/* Pasek narzędzi przyklejony do góry ekranu: wybór portfela; miejsce na kolejne przełączniki */}
      {topbar && createPortal(
      <div className="toolbar" role="toolbar" aria-label="Widok portfela">
        <label title="Dotyczy pulpitu, wyniku, struktury i pozycji. Podatek i IKE/IKZE liczą się zawsze dla wszystkich rachunków."><span className="lbl">Portfel</span>
          <select value={scope} onChange={e => setScope(e.target.value)}>{options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
        <span className="num toolbar-value" title={p.missingPrices > 0 ? 'Znana wartość wybranego portfela – bez pozycji, które nie mają ceny' : 'Wartość wybranego portfela'}>{zl(p.endValue)}{p.missingPrices > 0 && <span className="muted" data-partial> · {withoutPrices(p.missingPrices)}</span>}{(() => { const c = viewCurrency(m.accounts.values(), m.tx, keep), r = c ? rateNow(m, c) : null; return c && r ? <span className="muted"> · {inCcy(p.endValue / r, c)}</span> : null })()}</span>
        <span className="toolbar-actions"><button onClick={() => setEditing(!editing)} title="Które sekcje tego widoku widać i w jakiej kolejności" aria-label="Układ widoku"><span aria-hidden="true">⊞</span><span className="txt"> Układ</span></button></span>
      </div>,
      topbar)}
      {editing && <LayoutEditor layout={layout} view={view} onDone={() => setEditing(false)} />}
      {view === 'pulpit' && <>
        {/* jedna karta „Do zrobienia”: kolejność = pilność; widać pierwszą sprawę, reszta pod „+N inne” */}
        <Todo>
          <WrapperCheck m={m} />
          {missing.length > 0 && <OpeningBanner m={m} rows={missing} />}
          <MissingPrices holdings={hs} />
          <AmbiguousPrices holdings={hs} conflicts={m.conflicts} pinned={m.accountPrices} />
          <IsinQuestions />
          <SplitPending m={m} />
          <SuspectPrices rows={m.suspectPrices} label={a => m.engine.label(a)} />
          <MissingCosts holdings={hs} />
          <StaleRates rows={m.fx.staleSummary()} />
          <AssetIdsCard m={m} onBackup={async () => { await downloadBackup('portfel_przed_identyfikatorami') }} />
        </Todo>
        <QuotesStatus symbols={[...new Set(m.holdings.map(h => h.symbol))]} />
        <ExtSlot name="dashboardTile" scope={scope} />
      </>}
      <Dashboard m={m} keep={keep} summary={scope === '*'} perf={p} bondsTogether={!bondsApart} onBonds={setBonds}
        sections={[...(view === 'pozycje' && posSwitch ? ['posmode'] : []), ...layout.filter(x => x.on && VIEW_OF[x.id] === view && (view !== 'pozycje' || (x.id === 'map') === (posMode === 'mapa'))).map(x => x.id), ...(shown ? ['ukryta', shown.section] : [])]} extra={extra} />
      {view === 'pozycje' && posMode === 'lista' && <ReportStates m={m} keep={keep} perf={p} />}
      {view === 'pulpit' && m.fxErrors.length > 0 && <div className="card muted small">{m.fxErrors.map((e, i) => <div key={i}>⚠ {e}</div>)}</div>}
    </>
  )
}

/** Procent bez znaku, z jednym miejscem po przecinku (udział, nie zmiana). */
const pc1 = (v: number) => v.toFixed(1).replace('.', ',') + '%'

/** 18: pięć największych pozycji i „Pozostałe” – karta Pulpitu o stałej wysokości niezależnie od liczby pozycji. Pełna lista jest w Pozycjach. */
function TopPositionsCard({ hs, bondsApart }: { hs: Model['holdings']; bondsApart: boolean }) {
  const t = useMemo(() => topPositions(assets(hs, !bondsApart)), [hs, bondsApart])
  if (!hs.length) return null
  const share = (cents: number) => t.totalCents > 0 ? pc1((cents / t.totalCents) * 100) : '—'
  return (
    <div className="card" id="najwieksze-pozycje">
      <div className="row"><h3>Największe pozycje</h3><a className="small" href="#pozycje">Wszystkie pozycje ({t.top.length + (t.rest?.count ?? 0) + t.unpriced}) ›</a></div>
      <div className="list">
        {t.top.map(a => <div key={a.name} className="row" data-top={a.name}><b className="bl">{a.name}</b><span className="num right">{zl(a.cents / 100)} <span className="muted small">· {share(a.cents)}</span></span></div>)}
        {t.rest && <div className="row" data-top-rest><span>Pozostałe ({t.rest.count})</span><span className="num right">{zl(t.rest.cents / 100)} <span className="muted small">· {share(t.rest.cents)}</span></span></div>}
        <div className="row" data-top-total><b>Razem pozycje</b><b className="num">{zl(t.totalCents / 100)}</b></div>
      </div>
      {t.unpriced > 0 && <p className="small muted" data-top-unpriced>Bez {t.unpriced} poz. bez ceny – ich wartość jest nieznana. <a href="#brakujace-ceny">Uzupełnij ceny</a></p>}
      <p className="small muted">Udział liczony w wartości wycenionych pozycji, bez wolnych środków.</p>
    </div>)
}

function OpenPositions({ m, hs, cash, bondsApart, setBonds }: { m: Model; hs: Model['holdings']; cash: Performance['cash']; bondsApart: boolean; setBonds: (together: boolean) => void }) {
  const rows = assets(hs, !bondsApart, true)
  // zwrot kosztu w dywidendach: dywidendy netto od zakupu ÷ koszt; liczone raz na model i układ wierszy
  const back = useMemo(() => new Map(rows.map(a => [a.key, dividendPayback(a.parts, m.engine.cash, !(a.gain === null && !!a.parts[0].fromReport), m.engine.sales)])), [m, hs, bondsApart])
  const backTot = rows.reduce((t, a) => { const b = back.get(a.key)!; return b.pct === null ? t : { net: t.net + b.net, cost: t.cost + a.cost } }, { net: 0, cost: 0 })
  const known = rows.filter(a => a.gain !== null)
  // #161: znany koszt sumujemy niezależnie od tego, czy pozycja ma cenę; zysk i jego procent – tylko z pozycji o znanym zysku
  const costKnown = (a: typeof rows[number]) => !(a.gain === null && !!a.parts[0].fromReport)
  const tot = { value: rows.reduce((s, a) => s + (a.value ?? 0), 0), cost: rows.filter(costKnown).reduce((s, a) => s + a.cost, 0), gain: known.reduce((s, a) => s + a.gain!, 0), gainCost: known.reduce((s, a) => s + a.cost, 0) }
  const unpriced = rows.filter(a => a.value === null).length, noCost = rows.filter(a => !costKnown(a)).length, noGain = rows.length - known.length
  // gotówka nie jest pozycją: jeden wiersz „Wolne środki” na końcu tabeli, ze szczegółami per rachunek i waluta na żądanie
  const cashTotal = cash.reduce((s, c) => s + c.pln, 0)
  const [cashOpen, setCashOpen] = useState(false)
  // udział w wartości wybranego portfela (pozycje + wolne środki)
  const whole = tot.value + cashTotal
  const share = (v: number | null) => v === null || !(whole > 0.005) ? '—' : pc1((v / whole) * 100)
  const srt = useSort(rows, { walor: a => a.name, rachunek: a => a.labels.join(', '), ilosc: a => a.symbols.length > 1 ? null : a.quantity, kurs: a => a.symbols.length > 1 ? null : a.parts[0].price,
    koszt: a => a.gain === null && a.parts[0].fromReport ? null : a.cost, wartosc: a => a.value, udzial: a => a.value, zysk: a => a.gain, zyskpc: a => a.gain === null ? null : a.gainPct, dywidendy: a => { const b = back.get(a.key); return b && b.pct !== null && Math.abs(b.net) > 0.005 ? b.pct : null } })
  const prices = useLive(() => db.prices.toArray()) ?? []
  const source = (h: Holding) => h.fromReport && !prices.some(x => x.symbol === h.symbol) ? 'raport brokera' : prices.find(x => x.symbol === h.symbol)?.source ?? '—'
  const lots = (parts: Holding[]) => parts.flatMap(h => (m.engine.lots.get(`${h.account}§${h.symbol}`) ?? []).map(l => ({ ...l, label: parts.length > 1 ? `${symLabel(h.symbol)} · ${h.label}` : '' })))
    .sort((a, b) => a.date.localeCompare(b.date))
  const [editing, setEditing] = useState<string | null>(null)
  const open = rows.find(a => a.key === editing)
  // 18: przy wielu pozycjach – wyszukiwanie po nazwie i symbolu; sumy w stopce zawsze dotyczą wszystkich pozycji
  const [find, setFind] = useState('')
  const needle = find.trim().toLocaleLowerCase('pl')
  const match = (a: typeof rows[number]) => !needle || a.name.toLocaleLowerCase('pl').includes(needle) || a.symbols.some(s => s.toLocaleLowerCase('pl').includes(needle)) || a.parts.some(h => (h.name ?? '').toLocaleLowerCase('pl').includes(needle))
  const shownRows = srt.rows.filter(match)
  // 17b: na szerokim ekranie szczegóły wybranej pozycji stoją obok listy (lista zwęża się do najważniejszych kolumn, strona się nie przewija);
  // na wąskim zastępują listę. Wybór jest w stanie komponentu, więc zmiana szerokości i obrót go nie gubią.
  const wide = useWide()
  // otwarcie szczegółów zwęża listę (nagłówek karty i wiersze zmieniają wysokość) – kliknięty wiersz zostaje w tym samym miejscu ekranu
  const held = useRef<{ row: HTMLElement; top: number } | null>(null)
  const pick = (key: string, e: { currentTarget: HTMLElement }) => { const row = e.currentTarget.closest('tr'); held.current = row ? { row, top: row.getBoundingClientRect().top } : null; setEditing(key) }
  useLayoutEffect(() => {
    const h = held.current; held.current = null
    if (h && wide && h.row.isConnected) window.scrollBy({ top: h.row.getBoundingClientRect().top - h.top, behavior: 'instant' })
  }, [editing, wide])
  const detail = open ? <PositionEditor m={m} parts={open.parts} onDone={() => setEditing(null)} /> : null
  if (detail && !wide) return detail
  return (
    <div className={detail ? 'split' : undefined} data-split={detail ? '' : undefined}>
    <div className="card" id="pozycje">
      <div className="row"><h3>Aktualne pozycje <span className="muted small">– zysk niezrealizowany</span></h3>
        <label className="check small"><input type="checkbox" checked={bondsApart} onChange={e => setBonds(!e.target.checked)} /> obligacje skarbowe osobno</label></div>
      {rows.length > 5 && <div className="row" data-find><input type="search" aria-label="Szukaj waloru" placeholder="Szukaj waloru: nazwa albo symbol" value={find} onChange={e => setFind(e.target.value)} style={{ flex: '1 1 220px' }} />
        {needle && <span className="small muted" role="status">Pokazano {shownRows.length} z {rows.length}{shownRows.length === 0 ? ' – brak waloru o takiej nazwie' : ''}. Wiersz „Razem” dotyczy wszystkich pozycji.</span>}</div>}
      <div className="scroll"><table className={'t collapse positions' + (detail ? ' compact' : '')}>
        <thead><tr>{srt.th('walor', 'Walor')}{srt.th('rachunek', 'Rachunek', 'l')}{srt.th('ilosc', 'Ilość', 'r')}{srt.th('kurs', 'Kurs', 'r')}{srt.th('koszt', 'Koszt', 'r')}{srt.th('wartosc', 'Wartość', 'r')}{srt.th('udzial', 'Udział w portfelu', 'r', 'Wartość pozycji ÷ wartość wybranego portfela z wolnymi środkami')}{srt.th('zysk', MEASURES.unrealized, 'r')}{srt.th('zyskpc', 'Zysk %', 'r')}{srt.th('dywidendy', 'Dywidendy do kosztu zakupu', 'r', 'Licznik: dywidendy otrzymane od dnia najstarszego zakupu pozostającego w pozycji, po podatku zapisanym w operacjach. Mianownik: koszt zakupu akcji, które masz teraz. Po sprzedaży części akcji licznik może zawierać wypłaty od sprzedanych sztuk (aplikacja nie przypisuje dywidend do partii), więc to nie jest dowód odzyskania kosztu.')}</tr></thead>
        <tbody>
          {shownRows.map(a => { const h = a.parts[0]; const group = a.symbols.length > 1 || a.name !== symLabel(h.symbol); return (
            <ExpandRow key={a.key} data-walor={a.name} className={a.key === editing ? 'sel' : undefined} name={<>{a.name} · {zl(a.value)}</>}
              summary={<>{a.labels.join(', ')} · {a.gain === null ? (a.parts.some(x => x.value === null) ? 'brak ceny · uzupełnij' : 'koszt nieznany · uzupełnij') : <><span className={sign(a.gain)}>{zlSigned(a.gain)}{a.gainPct === null ? ' (koszt 0 zł)' : ` (${pct(a.gainPct)})`}</span> {MEASURES.unrealized.toLowerCase()}{a.parts.some(x => x.costUnchecked) && ' · koszt niesprawdzony'}{a.parts.every(isBond) && a.annualPct !== null && `, śr. ${pct(a.annualPct)}/rok`}</>}</>}
              desk={<><b>{a.name}</b>{h.fromReport && <div className="muted small">z raportu {date(h.fromReport)}</div>}
                <div><button className="small" onClick={e => pick(a.key, e)} title="Zakupy: daty, jednostki, ceny">Popraw</button></div></>}>
              <td className="small l" data-label="Rachunek">{a.labels.join(', ')} · {h.wrapper}</td>
              <td className="r" data-label="Ilość">{group ? `${a.symbols.length} ${a.symbols.length === 1 ? 'seria' : 'serii'}` : qty(a.quantity)}</td>
              <td className="r" data-label="Kurs">{group || h.price === null ? <span className="muted small">{h.price === null ? 'brak' : '—'}</span> : <>{n2(h.price)} {h.priceCurrency ?? ''}
                {h.priceAsOf && <div className="muted small" title="Data ceny użytej do wyceny">{date(h.priceAsOf)}</div>}</>}</td>
              <td className="r" data-label="Koszt">{a.gain === null && h.fromReport ? '—' : zl(a.cost)}</td><td className="r" data-label="Wartość">{zl(a.value)}</td><td className="r" data-col="udzial" data-label="Udział w portfelu">{share(a.value)}</td>
              <td className={'r ' + sign(a.gain)} data-label={MEASURES.unrealized}>{a.gain === null ? <span className="muted small">{a.parts.some(x => x.value === null) ? <a href="#brakujace-ceny">brak ceny – uzupełnij</a> : <a href="#brakujacy-koszt">koszt nieznany – uzupełnij</a>}</span> : <>{zl(a.gain)}{a.parts.some(x => x.costNominal) && <div className="small muted">koszt: liczba × 100 zł</div>}{a.parts.some(x => x.costUnchecked) && <div className="small muted" data-unchecked-mark>koszt niesprawdzony – <a href="#brakujacy-koszt">sprawdź</a></div>}</>}</td>
              <td className={'r ' + sign(a.gain)} data-col="zysk-pc" data-label="Zysk %">{a.gain === null ? <span className="muted">—</span> : <>{a.gainPct === null && !(a.cost > 0) ? <span className="muted" data-no-cost title="koszt 0 zł (przydział lub wydzielenie)">— <span className="small">koszt 0 zł</span></span> : pct(a.gainPct)}{a.parts.every(isBond) && a.annualPct !== null && <div className="small">śr. {pct(a.annualPct)}/rok</div>}</>}</td>
              {(() => { const b = back.get(a.key)!; return <td className="r" data-col="zwrot-dywidendy" data-label="Dywidendy do kosztu">{b.pct === null || Math.abs(b.net) < 0.005 ? <span className="muted">—</span>
                : <>{pc1(b.pct)}<div className="muted small">{b.mixed ? 'w tym wypłaty z dnia sprzedaży lub wcześniejsze · ' : b.pct >= 100 ? 'dywidendy ≥ koszt · ' : ''}{zl(b.net)}</div></>}</td> })()}
              <td className="phone-only small">
                <div>Źródło ceny: {a.parts.length === 1 ? source(h) : [...new Set(a.parts.map(source))].join(', ')}</div>
                {lots(a.parts).length > 0 && <div>Partie zakupu:{lots(a.parts).map((l, i) => <div key={i} className="muted">{date(l.date)} · {qty(l.qty)} szt.{l.label && ` · ${l.label}`}</div>)}</div>}
                <button className="small" onClick={e => pick(a.key, e)}>Popraw</button></td>
            </ExpandRow>) })}
          {cash.length > 0 && <ExpandRow id="wolne-srodki" name={<>Wolne środki · {zl(cashTotal)}</>} summary={share(cashTotal)}
            desk={<><b>Wolne środki</b>{cash.length > 1 && <div><button className="small" aria-expanded={cashOpen} onClick={() => setCashOpen(o => !o)}>{cashOpen ? 'Zwiń' : `Szczegóły (${cash.length})`}</button></div>}</>}>
            <td className="small l" data-label="Rachunek">{cash.length === 1 ? `${m.engine.label(cash[0].account)} · ${m.engine.wrapper(cash[0].account)}` : `${new Set(cash.map(c => c.account)).size} ${new Set(cash.map(c => c.account)).size === 1 ? 'rachunek' : 'rachunki'}`}</td>
            <td className="r" data-label="W walucie">{cash.length === 1 && cash[0].currency !== 'PLN' ? `${n2(cash[0].amount)} ${cash[0].currency}` : ''}</td><td></td><td></td><td className="r" data-label="Wartość">{zl(cashTotal)}</td><td className="r" data-col="udzial" data-label="Udział w portfelu">{share(cashTotal)}</td>
            <td className="r" data-label="Popraw stan">{cash.length === 1 && <CashEdit account={cash[0].account} currency={cash[0].currency} amount={cash[0].amount} />}</td><td></td><td></td>
            <td className="phone-only">{cash.length > 1 && <button className="small" aria-expanded={cashOpen} onClick={() => setCashOpen(o => !o)}>{cashOpen ? 'Zwiń rachunki' : `Rachunki (${cash.length})`}</button>}</td></ExpandRow>}
          {cash.length > 1 && cashOpen && cash.map(c => (
            <ExpandRow key={c.account + c.currency} className="sub" name={<>{m.engine.label(c.account)} · {zl(c.pln)}</>} summary={`${c.currency} · ${share(c.pln)}`}
              desk={<span className="small">{c.currency}{c.fromReport && <div className="muted small">z raportu {date(c.fromReport)}</div>}</span>}>
              <td className="small l" data-label="Rachunek">{m.engine.label(c.account)} · {m.engine.wrapper(c.account)}</td>
              <td className="r small" data-label="W walucie">{c.currency !== 'PLN' ? `${n2(c.amount)} ${c.currency}` : ''}</td><td></td><td></td><td className="r small" data-label="Wartość">{zl(c.pln)}</td><td className="r small" data-label="Udział w portfelu">{share(c.pln)}</td>
              <td className="r" data-label="Popraw stan"><CashEdit account={c.account} currency={c.currency} amount={c.amount} /></td><td></td><td></td></ExpandRow>))}
        </tbody>
        <tfoot><tr id="pozycje-razem"><th>Razem{unpriced > 0 && <div className="small muted" style={{ fontWeight: 400 }}>wartość i udziały: tylko część wyceniona (bez {unpriced} poz. bez ceny)</div>}</th><th></th><th></th><th></th>
          <th className="r" data-col="koszt" data-label="Koszt">{zl(tot.cost)}{noCost > 0 && <div className="small muted" style={{ fontWeight: 400 }}>bez {noCost} poz. o nieznanym koszcie</div>}</th>
          <th className="r" data-col="wartosc" data-label="Wartość">{zl(tot.value + cashTotal)}{unpriced > 0 && <div className="small muted" style={{ fontWeight: 400 }}>część wyceniona</div>}</th>
          <th className="r" data-col="udzial" data-label="Udział">{whole > 0.005 ? (unpriced > 0 ? '100% części wycenionej' : '100%') : '—'}</th>
          <th className={'r ' + sign(tot.gain)} data-col="zysk" data-label={MEASURES.unrealized}>{known.length ? zl(tot.gain) : '—'}{noGain > 0 && known.length > 0 && <div className="small muted" style={{ fontWeight: 400 }}>bez {noGain} poz. – <a href={unpriced ? '#brakujace-ceny' : '#brakujacy-koszt'}>uzupełnij</a></div>}<UncheckedNote show={known.some(a => a.parts.some(x => x.costUnchecked))} /></th>
          <th className={'r ' + sign(tot.gain)} data-col="zysk-pc" data-label="Zysk %">{pct(known.length && tot.gainCost ? (tot.gain / tot.gainCost) * 100 : null)}</th>
          <th className="r" data-col="zwrot-dywidendy" data-label="Dywidendy do kosztu">{backTot.cost > 0.005 && Math.abs(backTot.net) > 0.005 ? <>{pc1((backTot.net / backTot.cost) * 100)}<div className="muted small" style={{ fontWeight: 400 }}>{zl(backTot.net)}</div></> : '—'}</th></tr></tfoot>
      </table></div>
      {unpriced > 0 && <p className="small warn" data-unpriced-note>{unpriced} {unpriced === 1 ? 'pozycja nie ma' : 'pozycji nie ma'} ceny: {unpriced === 1 ? 'jej' : 'ich'} wartość jest nieznana, więc udziały odnoszą się tylko do wycenionej części portfela, a zysk tych pozycji to „—”, nie strata. Koszt zakupu w wierszu „Razem” obejmuje także te pozycje. <a href="#brakujace-ceny">Uzupełnij ceny</a>.</p>}
      <p className="small muted" data-note="dyw-pokrycie">Kwoty dywidend mogą się pokrywać. Nie sumuj ich. Podział według dnia wypłaty jest przybliżony.</p>
      <p className="small muted">Zysk niezrealizowany = wartość dziś − koszt zakupu z prowizją (w zł, kurs NBP z dnia przed zakupem); Zysk % = zysk niezrealizowany ÷ koszt. Zmiana wyceny niesprzedanych pozycji już wchodzi do wyniku portfela, a do PIT-38 trafia dopiero po sprzedaży. Udział w portfelu = wartość pozycji ÷ wartość wybranego portfela razem z wolnymi środkami. Suma zysku bez pozycji o nieznanym koszcie. Wolne środki (gotówka na rachunkach) to ostatni wiersz tabeli: wchodzą do wartości, bez kosztu i zysku. „Dywidendy do kosztu zakupu” = dywidendy faktycznie otrzymane od najstarszego zakupu pozostającego w pozycji (licznik) ÷ koszt zakupu akcji, które masz teraz (mianownik); pod procentem kwota w zł. Po sprzedaży części akcji w liczniku zostają wypłaty od sprzedanych sztuk – wtedy pod procentem jest o tym adnotacja, a wskaźnik nie oznacza zwrotu kosztu. Odejmowany jest tylko podatek zapisany w operacjach – na IKE, IKZE i OKI wypłata brutto jest wypłatą netto. Podatek od przyszłej sprzedaży nadal liczy się od pełnego kosztu. Kliknięcie nagłówka kolumny sortuje pozycje.</p>
    </div>
    {detail && <aside className="split-detail" aria-label="Szczegóły pozycji">{detail}</aside>}
    </div>)
}

/** Rachunki z importu, których rodzaju (zwykły, IKE, IKZE, OKI) użytkownik jeszcze nie potwierdził – od tego zależy podatek i limity. */
function WrapperCheck({ m }: { m: Model }) {
  const todo = [...m.accounts.values()].filter(a => !a.archived && !a.wrapperSet)
  if (!todo.length) return null
  return (
    <div className="card warn"><h3>Sprawdź rodzaj rachunków ({todo.length})</h3>
      <p className="small">Rodzaj rachunku decyduje o podatku (IKE, IKZE i OKI bez podatku Belki) i licznikach limitów. Aplikacja podpowiada go z pliku, ale decyzja należy do Ciebie. Zmienisz go też później w Dane i ustawienia › Rachunki.</p>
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
      const id = t.extId
      await updateMeta<Record<string, TxEdit>>('txEdits', {}, all => ({ ...all, [id]: { ...all[id], ...ch } }))
    } else await db.tx.update(t.id!, { ...ch, ...handMark(t) })
    setMsg('Zapisano')
  }
  const undo = () => setMetaEntry('txEdits', t.extId!, undefined)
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
    await setMetaEntry('reportDates', k, v.date)
    const c = v.cost === init.cost ? null : numIn(v.cost) // sama zmiana daty nie potwierdza kwoty
    if (c !== null && c >= 0) await saveReportCost(h.account, h.symbol, c)
  }
  const reset = async () => {
    const k = costKey(h.account, h.symbol)
    await setMetaEntry('reportDates', k, undefined)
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
  // częściowa sprzedaż: ile poszło i ile zostało; „z ilu” tylko dla całego okresu i bez podziału akcji (sztuki sprzed podziału nie sumują się)
  const soldNote = (r: (typeof rows)[number]) => {
    const left = hs.filter(h => h.account === r.account && symLabel(h.symbol) === r.symbol).reduce((s, h) => s + h.quantity, 0)
    const split = m.tx.some(t => t.type === 'SPLIT' && t.account === r.account && symLabel(t.symbol ?? '') === r.symbol)
    return `sprzedano ${qty(r.quantity)}${year === 'all' && !split ? ` z ${qty(r.quantity + left)}` : ''} szt.${year === 'all' ? '' : ` w ${year} r.`}, zostało ${qty(left)}`
  }
  const sum = (k: 'revenue' | 'cost' | 'income' | 'dividends') => rows.reduce((s, r) => s + r[k], 0)
  return (
    <div className="card">
      <h3>Sprzedaże i wynik zrealizowany</h3>
      {years.length > 0 && <div className="seg" role="group" aria-label="Okres sprzedaży">
        <button className={year === 'all' ? 'on' : ''} aria-pressed={year === 'all'} onClick={() => setYear('all')}>Cały okres</button>
        {years.map(y => <button key={y} className={year === y ? 'on' : ''} aria-pressed={year === y} onClick={() => setYear(y)}>{y}</button>)}</div>}
      {rows.length === 0 ? <p className="small muted">Brak sprzedaży w tym widoku{year === 'all' ? '' : ` w ${year} r.`}.</p> : <>
        <div className="scroll"><table className="t">
          <thead><tr>{srt.th('walor', 'Walor')}{srt.th('rachunek', 'Rachunek', 'l')}{srt.th('okres', 'Okres', 'l')}{srt.th('sprzedano', 'Sprzedano', 'r')}{srt.th('przychod', 'Przychód', 'r')}{srt.th('koszt', 'Koszt', 'r')}{srt.th('waluta', 'Zysk w walucie', 'r')}{srt.th('zysk', 'Zysk zrealizowany (zł, PIT-38)', 'r')}{srt.th('dyw', 'Dywidendy sprzedanej części', 'r', 'Dywidendy netto przypadające na sprzedane sztuki')}</tr></thead>
          <tbody>{shown.map(r => (
            <tr key={r.key}><td><b>{symLabel(r.symbol)}</b>{r.partial && <div className="muted small" data-partial>{soldNote(r)}</div>}</td>
              <td className="small l">{r.label}</td><td className="small l">{date(r.first)} – {date(r.last)}</td>
              <td className="r">{qty(r.quantity)}<div className="muted small">{r.sales} {r.sales === 1 ? 'sprzedaż' : 'sprzedaży'}</div></td>
              <td className="r">{zl(r.revenue)}</td><td className="r">{zl(r.cost)}</td>
              <td className={'r ' + (r.incomeCcy === null ? '' : sign(r.incomeCcy))}>{r.currency && r.currency !== 'PLN' ? r.incomeCcy === null ? <span className="muted small">—</span> : <>
                {n2(r.incomeCcy)} {r.currency}
                <details className="small"><summary title="Średni kurs NBP z dnia roboczego przed każdą sprzedażą (rachunki zwykłe: przed dniem rozrachunku)">× kurs NBP = {zl(r.incomeAtSaleRate!)}</summary>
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
      <p className="small muted" data-note="dyw-pokrycie">Kwoty dywidend mogą się pokrywać. Nie sumuj ich. Podział według dnia wypłaty jest przybliżony.</p>
      <p className="small muted">Zysk w walucie = przychód − koszt partii (FIFO, a w XTB – według wskazanej pozycji) z prowizjami w walucie transakcji; „× kurs NBP” przelicza go po średnim kursie NBP z dnia przed każdą sprzedażą. Zysk zrealizowany (zł) = jak w PIT-38: przychód po kursie z dnia przed sprzedażą, koszt po kursie z dnia przed zakupem – różnica między nimi to wpływ zmiany kursu waluty. Dywidendy netto (po podatku u źródła) pokazane osobno – tylko część przypadająca na sprzedane sztuki: każda wypłata jest dzielona proporcjonalnie między sztuki trzymane w dniu wypłaty, a część sztuk, które nadal masz, tu nie wchodzi.{year !== 'all' && ` Rok ${year}: tylko sprzedaże i dywidendy z tego roku; koszt to koszt sprzedanych jednostek, także kupionych wcześniej.`}</p>
    </div>)
}

function FxExposure({ m, keep, cash }: { m: Model; keep: (a: string) => boolean; cash: Performance['cash'] }) {
  const [shock, setShock] = useState(-10)
  const { rows, bought } = currencyExposure(m.engine, m.holdings, cash, m.fx, keep)
  const actual = useSort(bought, { waluta: r => r.currency, od: r => r.sinceBuy })
  const scen = useSort(rows, { waluta: r => r.currency, wartosc: r => r.value, udzial: r => r.share, szok: r => r.currency === 'PLN' ? null : r.value * shock / 100 })
  const total = rows.reduce((s, r) => s + r.value, 0)
  const hit = rows.filter(r => r.currency !== 'PLN').reduce((s, r) => s + r.value * shock / 100, 0)
  const since = bought.reduce((s, r) => s + r.sinceBuy, 0)
  return (
    <div className="card">
      <h3>Waluty i wpływ kursów</h3>
      <section aria-label="Faktyczny wpływ kursu od zakupu"><h4>Faktyczny wpływ kursu od zakupu</h4>
        {bought.length === 0 ? <p className="small muted">Brak pozycji kupionych w walucie obcej.</p> : <div className="scroll"><table className="t">
          <thead><tr>{actual.th('waluta', 'Waluta zakupu')}{actual.th('od', 'Wpływ kursu od zakupu', 'r')}</tr></thead>
          <tbody>{actual.rows.map(r => (
            <tr key={r.currency}><td><b>{r.currency}</b></td><td className={'r ' + sign(r.sinceBuy)}>{zl(r.sinceBuy)}</td></tr>))}</tbody>
          <tfoot><tr><th>Razem</th><th className={'r ' + sign(since)}>{zl(since)}</th></tr></tfoot>
        </table></div>}
        <p className="small muted">Grupowanie według waluty, w której kupiono: koszt w walucie × (kurs dziś − kurs z dnia zakupu). Dla wolnych środków w walutach go nie liczymy.</p>
      </section>
      <section aria-label="Scenariusz zmiany kursów"><h4>Scenariusz: gdyby kurs zmienił się o {shock > 0 ? '+' : ''}{shock}%</h4>
        <label>Zmiana kursów walut obcych do złotego
          <input type="range" min={-30} max={30} step={5} value={shock} onChange={e => setShock(+e.target.value)} /></label>
        <div className="scroll"><table className="t">
          <thead><tr>{scen.th('waluta', 'Ekspozycja')}{scen.th('wartosc', 'Wartość', 'r')}{scen.th('udzial', 'Udział', 'r')}{scen.th('szok', 'Zmiana wartości', 'r')}</tr></thead>
          <tbody>{scen.rows.map(r => (
            <tr key={r.currency}><td><b>{r.currency}</b></td><td className="r">{zl(r.value)}</td><td className="r">{r.share.toFixed(2).replace('.', ',')}%</td>
              <td className={'r ' + sign(r.currency === 'PLN' ? 0 : r.value * shock / 100)}>{r.currency === 'PLN' ? '—' : zl(r.value * shock / 100)}</td></tr>))}</tbody>
          <tfoot><tr><th>Razem</th><th className="r">{zl(total)}</th><th></th><th className={'r ' + sign(hit)}>{zl(hit)}</th></tr></tfoot>
        </table></div>
        <p className="small muted">Grupowanie według ekspozycji ekonomicznej: ETF na S&P 500 kupiony za złote to nadal ekspozycja na USD. Scenariusz zakłada, że ceny w walutach się nie zmieniają.</p>
      </section>
    </div>)
}

/** Dzisiejszy kurs waluty użyty do wyceny; null, gdy brak kursów tej waluty. */
function rateNow(m: Model, ccy: string): number | null { try { return m.fx.rate(ccy, localDay(), false) } catch { return null } }

/** Wypłaty z rachunku razem z przelewami własnymi na zewnątrz widoku (liczba dodatnia). */
const paidOut = (p: Performance) => Math.max(0, -p.withdrawals - Math.min(0, p.transfersIn))

/** Jedna sekcja rozbicia: po lewej pozycje zwiększające (+), po prawej zmniejszające (−), sumy pod kolumnami i wynik sekcji (#162). */
function SplitSection({ id, title, note, items, total, sumLabel, hideSum = false }: { id: string; title: string; note: string; items: SplitItem[]; total: number; sumLabel: string; hideSum?: boolean }) {
  const s = splitItems(items, total)
  const list = (xs: SplitItem[], sign: '+' | '−') => <ul>{xs.map(i => <li key={i.label}><span>{i.label}{i.hint && <span className="muted small" title={i.hint}> · {i.hint}</span>}</span><b className="num">{sign}{zl(i.v)}</b></li>)}</ul>
  return (
    <section className="split" id={id} aria-label={title}>
      <h4>{title} <span className="muted small">– {note}</span></h4>
      <div className="split-cols">
        <div><div className="split-h">Zwiększa (+)</div>{s.plus.length ? list(s.plus, '+') : <p className="muted small">brak</p>}<div className="row split-sum"><span>Razem</span><b className="num">+{zl(s.plusSum)}</b></div></div>
        <div><div className="split-h">Zmniejsza (−)</div>{s.minus.length ? list(s.minus, '−') : <p className="muted small">brak</p>}<div className="row split-sum"><span>Razem</span><b className="num">−{zl(s.minusSum)}</b></div></div>
      </div>
      <div className="row split-total"><span>{sumLabel} <span className="muted small">= zwiększa − zmniejsza</span></span><b className={'num ' + (id === 'rozbicie-wynik' ? sign(s.net) : '')}>{hideSum ? '—' : `${s.net < 0 ? '−' : ''}${zl(Math.abs(s.net))}`}</b></div>
    </section>)
}

function Result({ m, p, keep }: { m: Model; p: Performance; keep: (a: string) => boolean }) {
  const tracked = p.endValue - p.untracked
  const accs = [...m.accounts.keys()].filter(keep)
  const ccy = viewCurrency(m.accounts.values(), m.tx, keep), ccyRate = ccy ? rateNow(m, ccy) : null
  const per = accs.length > 1 ? accs.map(a => ({ a, p: performance(m.engine, m.tx, m.holdings, m.fx, x => x === a, undefined, m.reports, m.capital, m.capitalConfirmed) })) : []
  const perSort = useSort(per, { rachunek: x => m.engine.label(x.a), wplacono: x => x.p.paidIn, wyplacono: x => paidOut(x.p), netto: x => x.p.netInvested, wartosc: x => x.p.endValue - x.p.untracked,
    zysk: x => x.p.incomplete || x.p.uncosted || !(x.p.paidIn > 0) ? null : x.p.result, stopa: x => x.p.xirr })
  if (p.untracked > 0 && tracked === 0 && p.netInvested === 0) return (
    <div className="card" id="wynik"><h3>Wynik od początku</h3>
      <p className="small warn">Ten portfel jest znany tylko z raportu brokera ({zl(p.untracked)}), bez historii operacji, więc nie znamy wpłat i nie da się policzyć wyniku ani XIRR. Zaimportuj historię operacji albo wpisz wpłaty w karcie <a href="#wplaty-bez-historii">„Wpłaty na rachunki bez historii”</a>.</p>
    </div>)
  return (
    <div className="card" id="wynik"><h3>Wynik od początku</h3>
      <div className="kpis">
        <div className="kpi"><span>Wpłaty netto</span><b>{zl(p.netInvested)}</b><span className="muted">wpłacono {zl(p.paidIn)} · wypłacono {zl(paidOut(p))}</span></div>
        <div className="kpi"><span data-result-value>{p.untracked > 0 ? MEASURES.trackedValue : MEASURES.value}</span><b>{zl(tracked)}</b><span className="muted">{ccy && ccyRate ? `= ${inCcy(tracked / ccyRate, ccy)} · ` : ''}{p.untracked > 0 ? 'bez rachunków z raportu' : `w tym gotówka ${zl(p.cashValue)}`}</span></div>
        {p.incomplete ? <div className="kpi hl"><span>Wynik</span><b>—</b><span className="muted">brak ceny {p.incomplete} poz.</span></div>
          : p.uncosted ? <div className="kpi hl" data-uncosted-kpi><span>Wynik</span><b>—</b><span className="muted"><a href="#sprzedaz-bez-zakupu">sprzedaż bez zakupu: {p.uncosted} ›</a></span></div>
          : <div className="kpi hl"><span>{p.result < 0 ? 'Wynik' : 'Zysk'}{p.transfers.preliminary && ' (wstępny)'}</span><b className={sign(p.result)}>{zl(p.result)}</b><span className="muted">wartość minus wpłaty netto</span></div>}
        <div className="kpi"><span>Stopa roczna</span><b className={sign(p.xirr)}>{p.xirr === null ? '—' : pct(p.xirr * 100)}</b><span className="muted" data-xirr-note>{p.xirr === null && p.xirrReason ? XIRR_WHY[p.xirrReason] : 'XIRR: uwzględnia, kiedy wpłacałeś'}</span></div>
      </div>
      <UncheckedNote show={p.unchecked || p.uncheckedUnrealized} />
      <UncostedSales m={m} keep={keep} effect={`wynik, procent i stopa roczna nie są pokazywane – wartość minus wpłaty netto (${zl(p.result)}) zawiera cały przychód z tych sztuk jako zysk.`} />
      {p.untracked > 0 && <p className="small warn">Bez kosztu zakupu albo historii (gotówka i pozycje z raportu: {p.untrackedAccounts.map(a => m.engine.label(a)).join(', ')}) – {zl(p.untracked)}. Wchodzą do wartości portfela, ale nie do wyniku i XIRR. Uzupełnij koszt w tabeli <a href="#brakujacy-koszt">„Brak kosztu zakupu”</a>, dodaj zakupy albo wpisz wpłaty na cały rachunek w karcie <a href="#wplaty-bez-historii">„Wpłaty na rachunki bez historii”</a>.</p>}
      {p.capitalGaps.map(g => <p key={g.account} className="small warn">{m.engine.label(g.account)} – wpisane wpłaty nie wchodzą jeszcze do wyniku: {g.missing.join('; ')}. <a href="#wplaty-bez-historii">Wpłaty na rachunki bez historii</a></p>)}
      {p.xirrExcluded.length > 0 && <p className="small muted">XIRR nie obejmuje: {p.xirrExcluded.map(a => m.engine.label(a)).join(', ')} – wpłaty na te rachunki są wpisane bez dat operacji. Wynik w złotych je obejmuje.</p>}
      {per.length > 0 && <div className="scroll"><table className="t small"><thead><tr>{perSort.th('rachunek', 'Rachunek', 'l')}{perSort.th('wplacono', 'Wpłacono')}{perSort.th('wyplacono', 'Wypłacono')}{perSort.th('netto', 'Wpłaty netto')}{perSort.th('wartosc', 'Wartość')}{perSort.th('zysk', 'Zysk')}{perSort.th('stopa', 'Stopa roczna')}</tr></thead><tbody>
        {perSort.rows.map(({ a, p: q }) => { const tr = q.endValue - q.untracked; return <tr key={a}>
          <td className="l">{m.engine.label(a)} · {m.engine.wrapper(a)}</td><td className="r">{zl(q.paidIn)}</td><td className="r">{zl(paidOut(q))}</td><td className="r">{zl(q.netInvested)}</td>
          <td className="r">{zl(tr)}{(() => { const c = accountCurrency(m.accounts.get(a), m.tx), r = c && c !== 'PLN' ? rateNow(m, c) : null; return r ? <div className="muted">{inCcy(tr / r, c!)}</div> : null })()}{q.untracked > 0 && <div className="muted">+ {zl(q.untracked)} poza wynikiem</div>}</td>
          <td className={'r ' + (q.incomplete || q.uncosted ? '' : sign(q.result))}>{q.incomplete ? <span className="muted" title="Bez ceny nie znamy wartości pozycji, więc wyniku nie da się policzyć">brak ceny {q.incomplete} poz.</span> : q.uncosted ? <span className="muted" title="Sprzedaż bez zakupu w historii – koszt nieznany, więc wyniku nie da się policzyć">sprzedaż bez zakupu: {q.uncosted}</span> : q.paidIn > 0 ? zl(q.result) : '—'}</td>
          <td className={'r ' + sign(q.xirr)} title={q.xirr === null && q.xirrReason ? XIRR_WHY[q.xirrReason] : undefined}>{q.xirr === null ? (q.xirrReason ? <span className="muted">— <span className="small">{q.xirrReason}</span></span> : '—') : pct(q.xirr * 100)}</td></tr> })}
      </tbody></table><p className="small muted">Przelew własny liczy się na rachunku jako wpłata lub wypłata. Gdy w widoku są obie strony, w sumie się znoszą.</p></div>}
      <details className="small" open={!p.incomplete}><summary>Skąd ten wynik{p.incomplete > 0 ? ' (niepełny – bez pozycji bez ceny)' : p.uncosted > 0 && ' (niepełny – sprzedaż bez znanego kosztu)'}</summary>
        <SplitSection id="rozbicie-kapital" title="Kapitał" note="wpłaty i wypłaty to nie zysk"
          items={[{ label: 'Wpłaty', v: p.deposits }, { label: 'Wypłaty', v: p.withdrawals },
            { label: 'Przelewy własne (saldo)', v: p.transfersIn, hint: p.transfers.lone.length ? 'strony bez pary w tym widoku liczone jak wpłata lub wypłata' : 'różnice dat i kursów między stronami przelewów' },
            { label: 'Bilans otwarcia (papiery i gotówka)', v: p.openingInKind, hint: 'papiery o znanym koszcie z bilansu otwarcia lub raportu (np. obligacje po 100 zł) oraz gotówka z bilansu otwarcia' }]}
          total={p.netInvested} sumLabel="Wpłaty netto" />
        <SplitSection id="rozbicie-wynik" title="Wynik inwestycji" note="zmiana wyceny niesprzedanych pozycji już wchodzi do wyniku"
          items={[{ label: 'Zysk zrealizowany na sprzedaży', v: p.parts.realized, hint: p.uncosted ? `po prowizjach; w tym ${zl(p.uncostedRevenue)} przychodu ze sztuk bez znanego kosztu – zysk zawyżony najwyżej o tę kwotę` : 'po prowizjach' },
            { label: 'Zmiana wyceny (niezrealizowana)', v: p.parts.unrealized, hint: p.incomplete ? `tylko pozycje z ceną (bez ${p.incomplete} poz. bez ceny)` : 'bieżące ceny; zysk lub strata na pozycjach, których jeszcze nie sprzedałeś' },
            { label: 'Dywidendy', v: p.parts.dividends }, { label: 'Odsetki', v: p.parts.interest },
            { label: 'Opłaty', v: p.parts.fees }, { label: 'Podatki pobrane (u źródła, od odsetek)', v: p.parts.taxes },
            { label: 'Różnice kursowe i inne', v: p.parts.other, hint: 'kurs gotówki walutowej, przewalutowania, braki danych' }]}
          total={p.result + p.unpricedCost} sumLabel="Wynik" hideSum={p.incomplete > 0 || p.uncosted > 0} />
        {p.incomplete > 0 && <p className="small warn" id="rozbicie-bez-ceny">Pozycje bez ceny ({p.incomplete}): koszt zakupu {zl(p.unpricedCost)}, wartość — (nieznana). Nie wchodzą do żadnej pozycji powyżej: brak ceny to nie strata ani różnica kursowa. <a href="#brakujace-ceny">Uzupełnij cenę</a>.</p>}
        {p.incomplete === 0 && p.uncosted === 0 && <div className="row split-total"><span>Wartość portfela = wpłaty netto + wynik</span><b>{zl(cents(p.netInvested) + cents(p.result))}</b></div>}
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


/** A16: powód braku stopy rocznej – pokazywany zamiast pustego pola. */
export const XIRR_WHY: Record<XirrReason, string> = {
  'za mało przepływów': 'nie da się policzyć: za mało przepływów (potrzebna wpłata i wartość)',
  'okres krótszy niż dzień': 'nie da się policzyć: okres krótszy niż dzień',
  'poza zakresem': 'nie da się policzyć: stopa poza zakresem (ponad 1 000 000% rocznie)',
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
