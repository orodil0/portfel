import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { db, exportAll, importAll, wipe, getMeta, setMeta } from './db'
import { buildModel, createOpening, reconcile, useLive, type Model } from './model'
import { TEMPLATE } from './core/parsers/csv'
import { TX_PL, TX_TYPES, WRAPPERS, type ImportIssue, type Tx, type TxType } from './core/types'
import { zl, n2, qty, pct, date, sign } from './fmt'
import { reloadForNewVersion } from './reload'
import { performance } from './core/performance'
import { periodGain, pointAt, sampleDates, twr, valueSeries } from './core/history'
import { cumulativeInflation } from './core/sources/eurostat'
import { loadInflation, loadSeries, seriesFor, syncPrices } from './feedData'
import { LineChart } from './ui/LineChart'
import type { Series } from './core/sources/types'
import { contributions, savings, OKI, PIT_RATES, SOURCES, VERIFIED, LIMITS, IKZE_EXIT, okiKind, okiTax, simulate, allocate, limitFor, type OkiKind } from './core/wrappers'

type Tab = 'portfel' | 'podatek' | 'optymalizacja' | 'opakowania' | 'transakcje' | 'wiecej'
const TABS: [Tab, string, string][] = [['portfel', 'Portfel', '◔'], ['podatek', 'Podatek', '%'], ['optymalizacja', 'Optymalizuj', '⇅'], ['opakowania', 'IKE/IKZE', '☂'], ['transakcje', 'Transakcje', '≡'], ['wiecej', 'Więcej', '⋯']]
const YEAR = new Date().getFullYear()
let buildSeq = 0  // tylko najnowsze przeliczenie trafia na ekran

function download(name: string, text: string, type = 'text/plain') {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type }))
  a.download = name; a.click(); URL.revokeObjectURL(a.href)
}

export default function App() {
  const [tab, setTab] = useState<Tab>('portfel')
  const [model, setModel] = useState<Model | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const accepted = useLive(() => getMeta('accepted', false))
  // przelicz przy każdej zmianie danych
  const stamp = useLive(async () => { await Promise.all([db.tx.toArray(), db.prices.toArray(), db.losses.toArray(), db.accounts.toArray(), db.snapshots.toArray(), db.meta.get('fxFallback')]); return Math.random() })
  useEffect(() => {
    if (stamp === undefined) return
    const id = ++buildSeq
    setBusy(true)
    buildModel().then(m => { if (id === buildSeq) { setModel(m); setErr(null) } })
      .catch(e => { if (id === buildSeq) setErr(String(e)) }).finally(() => { if (id === buildSeq) setBusy(false) })
  }, [stamp])

  // raz na sesję: bieżące ceny pozycji z dziennego pliku notowań
  useEffect(() => { if (model) syncPrices([...new Set(model.holdings.map(h => h.symbol))]).catch(() => {}) }, [model])

  if (accepted === undefined) return null
  if (!accepted) return <Welcome />
  const empty = model && model.tx.length === 0 && model.snapshots.length === 0

  return (
    <div className="app">
      <header><h1>Portfel</h1>{busy && <span className="muted small">liczę…</span>}</header>
      {err && <div className="card warn">{err}{err.includes('Brak kursu') && <p className="small">Nie udało się pobrać kursów NBP. Sprawdź internet albo ustaw kursy zapasowe w zakładce Więcej.</p>}</div>}
      <main>
        <ImportLog />
        {empty && tab !== 'wiecej' ? <Onboarding /> : !model ? <p className="muted">Wczytuję…</p> : (
          <>
            {tab === 'portfel' && <Portfolio m={model} />}
            {tab === 'podatek' && <TaxView m={model} />}
            {tab === 'optymalizacja' && <Optimize m={model} />}
            {tab === 'opakowania' && <Wrappers m={model} />}
            {tab === 'transakcje' && <Transactions m={model} />}
            {tab === 'wiecej' && <More m={model} />}
          </>
        )}
        {tab === 'wiecej' && !model && <More m={null} />}
      </main>
      <nav className="tabbar">
        {TABS.map(([k, label, icon]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}><span className="ico">{icon}</span>{label}</button>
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
          <li><b>Twoje dane zostają na tym urządzeniu.</b> Nic nie jest wysyłane na serwer; jedyne połączenie to publiczne kursy walut NBP.</li>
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
const importLog = (() => {
  let lines: string[] = [], busy = false
  const subs = new Set<() => void>()
  let snap = { lines, busy }
  const emit = () => { snap = { lines, busy }; subs.forEach(f => f()) }
  return {
    subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f) } },
    get: () => snap,
    set: (l: string[], b = busy) => { lines = l; busy = b; emit() },
  }
})()
const useImportLog = () => useSyncExternalStore(importLog.subscribe, importLog.get)

async function importFiles(files: File[]) {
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
      const msg = String(e?.message ?? e)
      await imp.recordFileFailure(f, msg).catch(() => {})
      out.push(`⚠ ${f.name}: nie zaimportowano – ${msg} (wpis w Transakcje › Do poprawy)`)
    }
  }
  const bad = out.filter(l => l.startsWith('⚠') || l.includes('do sprawdzenia')).length
  importLog.set([...out, `Gotowe: ${files.length - out.filter(l => l.startsWith('⚠')).length} z ${files.length} plików zaimportowanych${bad ? `, ${bad} z uwagami – szczegóły w Transakcje › Do poprawy` : ''}.`], false)
}

/** Wynik ostatniego importu – widoczny na każdej zakładce, dopóki użytkownik go nie zamknie. */
function ImportLog() {
  const { lines, busy } = useImportLog()
  if (!lines.length) return null
  return (
    <div className={`card small${lines.some(l => l.startsWith('⚠')) ? ' warn' : ''}`}>
      <div className="row"><b>{busy ? 'Import w toku' : 'Wynik importu'}</b>{!busy && <button onClick={() => importLog.set([], false)}>Zamknij</button>}</div>
      {lines.map((l, i) => <div key={i}>{l}</div>)}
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
        Wybierz pliki: XTB (.xlsx), mBank eMakler (.csv, .pdf), PKO Supermakler (.pdf), inne (.csv wg szablonu)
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
        <p>Raporty PDF zawierają dane osobowe – aplikacja odczytuje z nich tylko numer rachunku, daty i kwoty, i niczego nie wysyła.</p>
      </details>
    </div>
  )
}

function Onboarding() {
  return (<><p>Zacznij od zaimportowania plików od brokerów.</p><ImportBox /></>)
}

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
          <span className="bv">{((v / total) * 100).toFixed(1).replace('.', ',')}%</span>
        </div>
      ))}
    </div>
  )
}
const groupSum = <T,>(xs: T[], k: (x: T) => string, v: (x: T) => number): [string, number][] => {
  const m = new Map<string, number>(); for (const x of xs) m.set(k(x), (m.get(k(x)) ?? 0) + v(x)); return [...m]
}

function Portfolio({ m }: { m: Model }) {
  const hv = m.holdings.filter(h => h.value !== null)
  const total = hv.reduce((s, h) => s + h.value!, 0)
  const gain = hv.reduce((s, h) => s + h.gain!, 0)
  const p = m.engine.pit38(YEAR)
  const missing = reconcile(m).filter(r => r.diff > 1e-9)
  return (
    <>
      <div className="kpis">
        <div className="kpi"><span>Wartość</span><b>{zl(total)}</b></div>
        <div className="kpi"><span>Wynik niezrealizowany</span><b className={sign(gain)}>{zl(gain)}</b></div>
        <div className="kpi"><span>Podatek {YEAR} (prognoza)</span><b>{zl(p.taxTotal)}</b></div>
      </div>
      {missing.length > 0 && <OpeningBanner m={m} />}
      <Result m={m} />
      <Benchmark m={m} />
      <div className="grid">
        <Bars title="Klasa aktywów" rows={groupSum(hv, h => h.assetClass, h => h.value!)} />
        <Bars title="Opakowanie" rows={groupSum(hv, h => h.wrapper, h => h.value!)} />
        <Bars title="Region" rows={groupSum(hv, h => h.region, h => h.value!)} />
        <Bars title="Ekspozycja walutowa" rows={groupSum(hv, h => h.exposure, h => h.value!)} />
        <Bars title="Rachunek" rows={groupSum(hv, h => h.label, h => h.value!)} />
      </div>
      <div className="card">
        <h3>Pozycje</h3>
        <div className="list">
          {m.holdings.map(h => (
            <div key={h.account + h.symbol} className="row">
              <div><b>{h.symbol}</b><div className="muted small">{h.label} · {h.wrapper} · {qty(h.quantity)} szt.</div></div>
              <div className="right"><b>{zl(h.value)}</b><div className={'small ' + sign(h.gain)}>{zl(h.gain)} ({pct(h.gainPct)})</div></div>
            </div>
          ))}
        </div>
      </div>
      {m.fxErrors.length > 0 && <div className="card muted small">{m.fxErrors.map((e, i) => <div key={i}>⚠ {e}</div>)}</div>}
    </>
  )
}

function Result({ m }: { m: Model }) {
  const [f, setF] = useState('*')
  const keep = (a: string) => f === '*' || (f.startsWith('w:') ? m.engine.wrapper(a) === f.slice(2) : a === f)
  const p = performance(m.engine, m.tx, m.holdings, m.fx, keep)
  const wrappers = [...new Set([...m.accounts.values()].map(a => a.wrapper))]
  const row = (label: string, v: number, hint?: string, flow = false) => <div className="row"><span>{label}{hint && <span className="muted small"> · {hint}</span>}</span><b className={flow ? '' : sign(v)}>{zl(v)}</b></div>
  return (
    <div className="card"><div className="row"><h3>Wynik portfela</h3>
      <select value={f} onChange={e => setF(e.target.value)}><option value="*">Wszystkie rachunki</option>
        {wrappers.length > 1 && wrappers.map(w => <option key={w} value={'w:' + w}>Tylko {w}</option>)}
        {[...m.accounts.values()].map(a => <option key={a.key} value={a.key}>{a.label}</option>)}</select></div>
      <div className="kpis">
        <div className="kpi"><span>Wpłacono netto</span><b>{zl(p.netInvested)}</b></div>
        <div className="kpi"><span>Wartość z gotówką</span><b>{zl(p.endValue)}</b></div>
        <div className="kpi hl"><span>Wynik</span><b className={sign(p.result)}>{zl(p.result)}</b><span className={sign(p.result)}>{pct(p.resultPct)} wpłat</span></div>
        <div className="kpi"><span>Mój wynik rocznie (XIRR)</span><b className={sign(p.xirr)}>{p.xirr === null ? '—' : pct(p.xirr * 100)}</b></div>
      </div>
      <details className="small"><summary>Skąd ten wynik</summary>
        {row('Wpłaty', p.deposits, undefined, true)}{row('Wypłaty', p.withdrawals, undefined, true)}
        {p.transfersIn !== 0 && row('Przelewy z/do innych rachunków', p.transfersIn, undefined, true)}
        {p.openingInKind !== 0 && row('Bilans otwarcia (papiery wniesione)', p.openingInKind, undefined, true)}
        <hr />
        {row('Zysk zrealizowany na sprzedaży', p.parts.realized, 'po prowizjach')}
        {row('Zysk niezrealizowany', p.parts.unrealized, 'bieżące ceny')}
        {row('Dywidendy', p.parts.dividends)}{row('Odsetki', p.parts.interest)}
        {row('Opłaty', p.parts.fees)}{row('Podatki pobrane (u źródła, od odsetek)', p.parts.taxes)}
        {row('Różnice kursowe i inne', p.parts.other, 'kurs gotówki walutowej, przewalutowania, braki danych')}
        <hr />
        {p.cash.map(c => <div key={c.currency} className="row muted"><span>Gotówka {c.currency}</span><span>{n2(c.amount)} ≈ {zl(c.pln)}</span></div>)}
      </details>
      {p.missingPrices > 0 && <p className="small warn">{p.missingPrices} pozycji bez ceny – wynik jest zaniżony. Ustaw ceny w zakładce Więcej.</p>}
      <p className="small muted">Wpłaty i wypłaty nie są zyskiem. XIRR uwzględnia terminy wpłat. Porównanie z benchmarkiem (TWR) pojawi się po podłączeniu historii notowań.</p>
    </div>
  )
}

const BENCH = [
  { id: 'SP500', label: 'S&P 500 (w zł)', fx: 'USD' },
  { id: 'WIG20TR', label: 'WIG20TR (z dywidendami)', fx: 'PLN' },
  { id: 'HICP', label: 'Inflacja PL (HICP)', fx: 'PLN' },
] as const
type Period = 'ytd' | '1y' | 'all'

function Benchmark({ m }: { m: Model }) {
  const [bench, setBench] = useState<(typeof BENCH)[number]['id']>('SP500')
  const [period, setPeriod] = useState<Period>('ytd')
  const [data, setData] = useState<{ prices: Map<string, Series>; bench: Series | null } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const symbols = useMemo(() => [...new Set(m.tx.map(t => t.symbol).filter(Boolean) as string[])], [m.tx])
  useEffect(() => {
    let live = true
    setErr(null)
    ;(async () => {
      const prices = new Map<string, Series>()
      for (const s of symbols) { const x = await seriesFor(s); if (x) prices.set(s, x) }
      const firstFeed = [...prices.values()].map(x => x.points[0]?.date).filter(Boolean).sort()[0] ?? new Date().toISOString().slice(0, 10)
      const b = bench === 'HICP' ? await loadInflation(firstFeed) : await loadSeries(bench)
      if (bench === 'SP500') await m.fx.ensure('USD', firstFeed, new Date().toISOString())
      if (live) setData({ prices, bench: b })
    })().catch(e => live && setErr(String(e?.message ?? e)))
    return () => { live = false }
  }, [symbols.join(), bench])

  if (err) return <div className="card small warn">Porównanie z benchmarkiem: {err}</div>
  if (!data) return <div className="card small muted">Wczytuję notowania do porównania z benchmarkiem…</div>
  const today = new Date().toISOString().slice(0, 10)
  const firstTx = m.tx.map(t => t.date.slice(0, 10)).sort()[0] ?? today
  const coverage = [...data.prices.values()].map(x => x.points[0]?.date).filter(Boolean).sort()[0]
  if (!coverage) return <div className="card small muted">Brak notowań dla Twoich instrumentów – porównanie z benchmarkiem pojawi się, gdy będą w dziennym pliku notowań.</div>
  const earliest = firstTx > coverage ? firstTx : coverage
  const want = period === 'ytd' ? `${today.slice(0, 4)}-01-01` : period === '1y' ? `${+today.slice(0, 4) - 1}${today.slice(4)}` : earliest
  const from = want < earliest ? earliest : want
  const dates = sampleDates(from, today, 7)
  const priceAt = (s: string, d: string) => { const x = data.prices.get(s); const v = x ? pointAt(x.points, d) : null; return v === null ? null : { value: v, currency: x!.currency ?? 'PLN' } }
  let vs: ReturnType<typeof valueSeries>
  try { vs = valueSeries(m.tx, () => true, priceAt, m.fx, dates, true) } catch (e: any) { return <div className="card small warn">Porównanie z benchmarkiem: {String(e?.message ?? e)}</div> }
  const mine = twr(vs.points)
  const gain = periodGain(vs.points)
  const b = data.bench
  const meta = BENCH.find(x => x.id === bench)!
  let bl: { date: string; value: number }[] = []
  if (b?.points.length) try {
    if (bench === 'HICP') bl = dates.map(d => ({ date: d, value: cumulativeInflation(b.points, from, d) })).filter(p => !isNaN(p.value))
    else {
      const fx = (d: string) => (meta.fx === 'PLN' ? 1 : m.fx.rate(meta.fx, d, false))
      const v0 = pointAt(b.points, from, 10)
      if (v0) { const base = v0 * fx(from); bl = dates.map(d => { const v = pointAt(b.points, d, 10); return v === null ? null : { date: d, value: (v * fx(d) / base - 1) * 100 } }).filter(Boolean) as any }
    }
  } catch { bl = [] }
  const my = mine.at(-1)?.value ?? 0, bv = bl.at(-1)?.value
  return (
    <div className="card"><div className="row"><h3>Porównanie z benchmarkiem</h3>
      <select value={bench} onChange={e => setBench(e.target.value as any)}>{BENCH.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></div>
      <div className="seg">{([['ytd', 'Od początku roku'], ['1y', '12 miesięcy'], ['all', 'Cały okres danych']] as [Period, string][]).map(([k, l]) =>
        <button key={k} className={period === k ? 'on' : ''} onClick={() => setPeriod(k)}>{l}</button>)}</div>
      <div className="kpis">
        <div className="kpi hl"><span>Twój wynik (TWR)</span><b className={sign(my)}>{pct(my)}</b><span>{zl(gain)} zysku w okresie</span></div>
        <div className="kpi"><span>{meta.label}</span><b className={bv === undefined ? '' : sign(bv)}>{bv === undefined ? '—' : pct(bv)}</b></div>
        <div className="kpi"><span>Różnica</span><b className={bv === undefined ? '' : sign(my - bv)}>{bv === undefined ? '—' : `${my - bv >= 0 ? '+' : ''}${(my - bv).toFixed(1).replace('.', ',')} pp`}</b></div>
      </div>
      <LineChart lines={[{ name: 'Twój portfel', color: 'var(--s1)', points: mine }, ...(bl.length ? [{ name: meta.label, color: 'var(--s2)', points: bl }] : [])]} />
      <details className="small"><summary>Tabela</summary>
        <table className="t"><thead><tr><th>Data</th><th>Wartość</th><th>Wpłaty netto</th><th>Portfel</th><th>{meta.label}</th></tr></thead>
          <tbody>{vs.points.map((p, i) => <tr key={p.date}><td>{p.date}</td><td>{zl(p.value)}</td><td>{zl(p.flow)}</td><td>{pct(mine[i].value)}</td><td>{(() => { const v = bl.find(x => x.date === p.date); return v ? pct(v.value) : '—' })()}</td></tr>)}</tbody></table></details>
      <p className="small muted">TWR pomija wpływ wpłat i wypłat, więc da się go porównać z indeksem. Dane od {from}{from > want && ' (wcześniej brak notowań)'}, wycena co tydzień.
        {vs.atCost.length > 0 && <> Po koszcie (bez notowań): {vs.atCost.slice(0, 6).join(', ')}{vs.atCost.length > 6 && '…'}.</>}
        {bench === 'HICP' && ' Inflacja HICP z Eurostatu, ostatni miesiąc z opóźnieniem ok. 1,5 miesiąca.'}</p>
    </div>
  )
}

function OpeningBanner({ m }: { m: Model }) {
  const rows = reconcile(m)
  const miss = rows.filter(r => r.diff > 1e-9)
  const [open, setOpen] = useState(false)
  return (
    <div className="card warn">
      <b>{miss.length} pozycji z raportów nie ma w historii transakcji.</b>
      <p className="small">Najlepiej zaimportuj historię transakcji (CSV). Możesz też utworzyć bilans otwarcia: koszt z raportu, a gdy go brak – bieżąca wycena.
        Na rachunku zwykłym popraw potem cenę i datę zakupu, inaczej podatek wyjdzie zaniżony.</p>
      <button onClick={() => setOpen(!open)}>{open ? 'Ukryj' : 'Pokaż różnice'}</button>{' '}
      <button className="primary" onClick={() => createOpening(rows)}>Utwórz bilans otwarcia</button>
      {open && <table className="t small"><thead><tr><th>Rachunek</th><th>Symbol</th><th>Raport</th><th>Rejestr</th></tr></thead>
        <tbody>{miss.map(r => <tr key={r.account + r.symbol}><td>{r.label}</td><td>{r.symbol}</td><td>{qty(r.report)}</td><td>{qty(r.ledger)}</td></tr>)}</tbody></table>}
    </div>
  )
}

/* ------------------------------------------------------------------ podatek */
function TaxView({ m }: { m: Model }) {
  const years = [...new Set([YEAR, ...m.engine.sales.map(s => s.year)])].sort((a, b) => b - a)
  const [y, setY] = useState(YEAR)
  const p = m.engine.pit38(y)
  const sales = m.engine.sales.filter(s => s.year === y && s.wrapper === 'Zwykły')
  const bySym = groupSum(sales, s => `${m.engine.label(s.account)}§${s.symbol}`, s => s.income).sort((a, b) => a[1] - b[1])
  const dv = m.engine.dividends(y)
  return (
    <>
      <div className="card row"><span>Rok podatkowy</span>
        <select value={y} onChange={e => setY(+e.target.value)}>{years.map(x => <option key={x}>{x}</option>)}</select></div>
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
        <div className="row"><span>Dywidendy zagraniczne – do dopłaty</span><b>{zl(p.taxDividends)}</b></div>
        {p.lossToCarry > 0 && <div className="row"><span>Strata do odliczenia w kolejnych 5 latach</span><b>{zl(p.lossToCarry)}</b></div>}
        <p className="muted">FIFO w ramach rachunku, kurs NBP z dnia roboczego przed transakcją, prowizje w kosztach, tylko rachunki zwykłe.
          PIT-8C brokera może się różnić (np. XTB pozwala wybrać zamykany lot). Szacunek, nie doradztwo podatkowe.</p>
      </div>
      <div className="card"><h3>Wg brokera (oczekiwany PIT-8C)</h3>
        <table className="t"><thead><tr><th>Broker</th><th>Przychód</th><th>Koszty</th><th>Dochód</th></tr></thead>
          <tbody>{m.engine.byBroker(y).map(b => <tr key={b.broker}><td>{b.broker}</td><td>{zl(b.revenue)}</td><td>{zl(b.cost)}</td><td className={sign(b.income)}>{zl(b.income)}</td></tr>)}</tbody></table></div>
      <div className="card"><h3>Wynik wg instrumentu</h3>
        <div className="list">{bySym.map(([k, v]) => { const [acc, sym] = k.split('§'); return (
          <div key={k} className="row"><div><b>{sym}</b> <span className="muted small">{acc}</span></div><b className={sign(v)}>{zl(v)}</b></div>) })}</div></div>
      {dv.length > 0 && <div className="card"><h3>Dywidendy</h3>
        <table className="t small"><thead><tr><th>Symbol</th><th>Brutto</th><th>Pobrany</th><th>Dopłata</th></tr></thead>
          <tbody>{dv.map(d => <tr key={d.account + d.symbol}><td>{d.symbol}{d.domestic && ' (PL)'}</td><td>{n2(d.gross)}</td><td>{n2(d.wht)}</td><td>{n2(d.due)}</td></tr>)}</tbody></table></div>}
      <button onClick={() => download(`pit38_${y}_sprzedaze.csv`, '﻿data;rachunek;symbol;ilosc;przychod_pln;koszt_pln;dochod_pln\n' +
        sales.map(s => [date(s.date), m.engine.label(s.account), s.symbol, s.quantity, n2(s.revenue), n2(s.cost), n2(s.income)].join(';')).join('\n'), 'text/csv')}>Pobierz zestawienie CSV</button>
    </>
  )
}

/* ------------------------------------------------------------------ optymalizacja */
function Optimize({ m }: { m: Model }) {
  const p = m.engine.pit38(YEAR)
  const taxed = m.holdings.filter(h => h.wrapper === 'Zwykły' && h.gain !== null).sort((a, b) => a.gain! - b.gain!)
  const losses = taxed.filter(h => h.gain! < 0)
  const room = Math.max(0, p.income - p.lossDeduction)
  const usable = Math.min(-losses.reduce((s, h) => s + h.gain!, 0), room)
  const [sel, setSel] = useState(0)
  const h = m.holdings[sel]
  const [q, setQ] = useState<number | ''>('')
  const [price, setPrice] = useState<number | ''>('')
  useEffect(() => { setQ(h?.quantity ?? ''); setPrice(h?.price ?? '') }, [sel, h?.symbol])
  const sim = h && q !== '' && price !== '' ? m.engine.simulateSale(h.account, h.symbol, +q, +price, h.priceCurrency ?? 'PLN') : null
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
          <div key={x.account + x.symbol} className="row"><div><b>{x.symbol}</b><div className="muted small">{x.label} · od {date(x.firstLot)}</div></div>
            <div className="right"><b className={sign(x.gain)}>{zl(x.gain)}</b><div className="small muted">podatek {zl(x.gain! * 0.19)}</div></div></div>))}</div></div>
      <div className="card"><h3>Co jeśli sprzedam?</h3>
        <label>Pozycja<select value={sel} onChange={e => setSel(+e.target.value)}>
          {m.holdings.map((x, i) => <option key={i} value={i}>{x.symbol} – {x.label} ({qty(x.quantity)})</option>)}</select></label>
        <div className="two">
          <label>Ilość<input type="number" inputMode="decimal" value={q} max={h?.quantity} onChange={e => setQ(e.target.value === '' ? '' : +e.target.value)} /></label>
          <label>Cena ({h?.priceCurrency ?? '?'})<input type="number" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value === '' ? '' : +e.target.value)} /></label>
        </div>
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
function Wrappers({ m }: { m: Model }) {
  const jdg = useLive(() => getMeta('jdg', false))
  const pitRate = useLive(() => getMeta<number>('pitRate', 0.19))
  const years = [...new Set([YEAR, YEAR + 1, ...Object.keys(LIMITS).map(Number)])].filter(y => LIMITS[y]).sort((a, b) => b - a)
  const [y, setY] = useState(YEAR)
  if (jdg === undefined || pitRate === undefined) return null
  const wrapped = [...m.accounts.values()].filter(a => a.wrapper !== 'Zwykły')
  const rows = contributions(m.engine, y, jdg)
  const sv = savings(m.engine, m.hypo, pitRate, m.holdings)
  const okiValue = m.holdings.filter(h => h.wrapper === 'OKI').reduce((s, h) => s + (h.value ?? 0), 0)
  return (
    <>
      {wrapped.length === 0 && <div className="card warn small">Żaden rachunek nie jest oznaczony jako IKE, IKZE ani OKI. Ustaw opakowanie w zakładce Więcej → Rachunki.</div>}
      <div className="card"><h3>Ile dały Ci opakowania</h3>
        <div className="kpis">
          <div className="kpi hl"><span>Razem, netto</span><b className={sign(sv.net)}>{zl(sv.net)}</b></div>
          <div className="kpi"><span>Podatek niezapłacony od sprzedaży, dywidend i odsetek</span><b>{zl(sv.realized)}</b></div>
          <div className="kpi"><span>Zwrot podatku z wpłat na IKZE</span><b>{zl(sv.ikzeRefund)}</b></div>
          <div className="kpi"><span>Belka, której nie zapłacisz od obecnych zysków IKE/OKI</span><b>{zl(sv.unrealized)}</b></div>
          <div className="kpi"><span>Minus {IKZE_EXIT * 100}% przy wypłacie z IKZE</span><b className="neg">{zl(-sv.ikzeExit)}</b></div>
        </div>
        {sv.years.length > 0 && <table className="t small"><thead><tr><th>Rok</th><th>Sprzedaże</th><th>Dywidendy PL i odsetki</th><th>Zwrot IKZE</th><th>Razem</th></tr></thead>
          <tbody>{[...sv.years].reverse().map(r => <tr key={r.year}><td>{r.year}</td><td>{zl(r.sales)}</td><td>{zl(r.income)}</td><td>{zl(r.ikzeRefund)}</td><td><b>{zl(r.total)}</b></td></tr>)}</tbody></table>}
        <p className="small muted">Porównanie z sytuacją, w której te same transakcje byłyby na zwykłym rachunku: FIFO, kursy NBP, 19%.
          Zwrot z IKZE liczony po Twojej stawce podatku (niżej). Wartość niezrealizowana według bieżących cen. Szacunek, nie doradztwo podatkowe.</p>
      </div>
      <div className="card"><h3>Limity wpłat</h3>
        <div className="row"><span>Rok</span><select value={y} onChange={e => setY(+e.target.value)}>{years.map(x => <option key={x}>{x}</option>)}</select></div>
        <table className="t"><thead><tr><th>Opakowanie</th><th>Wpłacono</th><th>Limit</th><th>Zostało</th></tr></thead>
          <tbody>{rows.map(r => <tr key={r.wrapper}><td>{r.wrapper}</td><td>{zl(r.paid)}</td><td>{r.limit === null ? 'brak' : zl(r.limit)}</td>
            <td className={r.over > 0 ? 'neg' : ''}>{r.limit === null ? '—' : r.over > 0 ? `przekroczono o ${zl(r.over)}` : zl(r.left)}</td></tr>)}</tbody></table>
        {rows.some(r => r.over > 0) && <p className="small warn">Nadwyżkę ponad limit instytucja powinna zwrócić. Sprawdź, czy któraś wpłata nie była przeniesieniem z innej instytucji.</p>}
        {y >= OKI.from && <p className="small">OKI nie ma limitu wpłat. Zwolnienie obejmuje średnią roczną wartość do {zl(OKI.exemptAvg)} (w tym {zl(OKI.safeAvg)} w lokatach i obligacjach oszczędnościowych).
          Obecna wartość OKI: {zl(okiValue)}. Ponad limit podatek {String((OKI.assetTax[y] ?? OKI.assetTax[OKI.from]) * 100).replace('.', ',')}% wartości rocznie.</p>}
        <p className="small muted">Wpłaty = operacje „Wpłata” na rachunkach oznaczonych jako dane opakowanie. Wypłata nie przywraca limitu.</p>
      </div>
      <Calculator m={m} pitRate={pitRate} />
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

function Calculator({ m, pitRate }: { m: Model; pitRate: number }) {
  const ov = useOkiOverrides()
  const taxed = m.holdings.filter(h => h.wrapper === 'Zwykły' && h.value !== null)
  const [src, setSrc] = useState(-1)
  const [amount, setAmount] = useState(10000), [yearly, setYearly] = useState(0), [years, setYears] = useState(20)
  const [ret, setRet] = useState(6), [div, setDiv] = useState(0), [qual, setQual] = useState(false)
  const h = src >= 0 ? taxed[src] : null
  useEffect(() => { if (h) { setAmount(Math.round(h.value!)); setQual(okiKind(h, ov[h.symbol]) !== 'niekwalifikowane') } }, [src])
  const exitTaxNow = h ? 0.19 * Math.max(0, h.gain ?? 0) * (amount / (h.value || 1)) : 0
  const rows = simulate({ amount, yearly, years, ret: ret / 100, div: div / 100, pitRate, okiQualified: qual, exitTaxNow })
  const z = rows.find(r => r.wrapper === 'Zwykły')!.net
  const num = (v: number, set: (x: number) => void, step = 1) => <input type="number" inputMode="decimal" step={step} value={v} onChange={e => set(e.target.value === '' ? 0 : +e.target.value)} />
  const over = (['IKE', 'IKZE'] as const).filter(w => amount > (limitFor(w, YEAR, true) ?? Infinity))
  return (
    <div className="card"><h3>Co jeśli zainwestuję w opakowaniu?</h3>
      <label>Skąd pieniądze<select value={src} onChange={e => setSrc(+e.target.value)}>
        <option value={-1}>Nowa kwota</option>
        {taxed.map((x, i) => <option key={i} value={i}>Przeniesienie: {x.symbol} – {x.label} ({zl(x.value)})</option>)}</select></label>
      <div className="three"><label>Kwota dziś (zł){num(amount, setAmount, 100)}</label><label>Dopłata co rok (zł){num(yearly, setYearly, 100)}</label><label>Lata{num(years, setYears)}</label></div>
      <div className="three"><label>Wzrost ceny % rocznie{num(ret, setRet, 0.5)}</label><label>Dywidenda % rocznie{num(div, setDiv, 0.5)}</label>
        <label>Kwalifikuje się do OKI<select value={qual ? '1' : '0'} onChange={e => setQual(e.target.value === '1')}><option value="1">Tak (aktywa PL w PLN)</option><option value="0">Nie</option></select></label></div>
      {h && <p className="small">Przeniesienie wymaga sprzedaży: podatek teraz ok. {zl(exitTaxNow)}, bo papierów nie przeniesiesz w naturze.</p>}
      <table className="t"><thead><tr><th>Opakowanie</th><th>Netto po {years} latach</th><th>vs zwykły</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.wrapper}><td>{r.wrapper}<div className="muted small">{r.note}</div></td><td><b>{zl(r.net)}</b></td>
          <td className={sign(r.net - z)}>{r.wrapper === 'Zwykły' ? '—' : (r.net - z > 0 ? '+' : '') + zl(r.net - z)}</td></tr>)}</tbody></table>
      {over.length > 0 && <p className="small warn">Kwota przekracza roczny limit {over.join(' i ')} – w praktyce rozłożysz ją na kilka lat.</p>}
      <p className="small muted">Model uproszczony: stały zwrot, bez prowizji i inflacji, wypłata na końcu okresu (IKE po 60., IKZE po 65. roku życia).
        Zwrot z IKZE wg stawki z ustawień. Wynik zależy od Twoich założeń – to nie prognoza.</p>
    </div>
  )
}

function Allocator({ m, jdg }: { m: Model; jdg: boolean }) {
  const [y, setY] = useState(new Date().getMonth() === 11 ? YEAR + 1 : YEAR)
  const [total, setTotal] = useState(60000), [pl, setPl] = useState(30)
  const paid = Object.fromEntries(contributions(m.engine, y, jdg).map(r => [r.wrapper, r.paid]))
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
        <div className="kpi hl"><span>Podatek OKI rocznie (obecne OKI)</span><b>{zl(t.tax)}</b></div>
      </div>
      <details className="small"><summary>Ustaw kwalifikację instrumentów ({syms.length})</summary>
        {syms.map(({ h, kind }) => <div key={h.symbol} className="row"><span>{h.symbol} <span className="muted">{h.region} · {h.exposure}</span></span>
          <select value={kind} onChange={e => setMeta('okiOverrides', { ...ov, [h.symbol]: e.target.value })}>{OKI_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>)}
      </details>
      <p className="small muted">Propozycja: polskie papiery w PLN = kwalifikowane, obligacje skarbowe = część bezpieczna. Ustawa wymaga spółki z kapitałem w PLN
        albo funduszu z co najmniej 70% takich aktywów – sprawdź i popraw. Podatek liczony od bieżącej wartości zamiast średniej rocznej; niekwalifikowane od całej wartości (założenie ostrożne).</p>
    </div>
  )
}

/* ------------------------------------------------------------------ transakcje */
const blank = (account: string): Tx => ({ account, date: new Date().toISOString().slice(0, 16), type: 'BUY', symbol: '', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' })

function TxForm({ m, init, onDone, onSaved }: { m: Model; init: Tx; onDone: () => void; onSaved?: (id: number) => void }) {
  const [t, setT] = useState<Tx>({ ...init, date: init.date.slice(0, 16) })
  const set = (k: keyof Tx, v: any) => setT({ ...t, [k]: v })
  const cashType = !['BUY', 'SELL'].includes(t.type)
  const save = async () => {
    const row = { ...t, date: new Date(t.date).toISOString(), symbol: t.symbol?.trim() || undefined, name: t.name || t.symbol?.trim() }
    const id = t.id ? (await db.tx.update(t.id, row), t.id) : await db.tx.add({ ...row, source: 'manual' })
    onSaved?.(id)
    onDone()
  }
  return (
    <div className="card form">
      <h3>{t.id ? 'Edytuj transakcję' : 'Nowa transakcja'}</h3>
      <label>Rachunek<select value={t.account} onChange={e => set('account', e.target.value)}>
        {[...m.accounts.values()].map(a => <option key={a.key} value={a.key}>{a.label}</option>)}</select></label>
      <div className="two">
        <label>Typ<select value={t.type} onChange={e => set('type', e.target.value as TxType)}>{TX_TYPES.map(x => <option key={x} value={x}>{TX_PL[x]}</option>)}</select></label>
        <label>Data<input type="datetime-local" value={t.date} onChange={e => set('date', e.target.value)} /></label>
      </div>
      <div className="two">
        <label>Symbol<input value={t.symbol ?? ''} onChange={e => set('symbol', e.target.value)} placeholder="np. CDR.PL, IUSA" /></label>
        <label>Waluta<select value={t.currency} onChange={e => set('currency', e.target.value)}>{['PLN', 'EUR', 'USD', 'GBP', 'CHF'].map(c => <option key={c}>{c}</option>)}</select></label>
      </div>
      {!cashType ? <div className="three">
        <label>Ilość<input type="number" inputMode="decimal" value={t.quantity} onChange={e => set('quantity', +e.target.value)} /></label>
        <label>Cena<input type="number" inputMode="decimal" value={t.price} onChange={e => set('price', +e.target.value)} /></label>
        <label>Prowizja<input type="number" inputMode="decimal" value={t.fee} onChange={e => set('fee', +e.target.value)} /></label>
      </div> : <label>Kwota (podatek i opłata ze znakiem minus)<input type="number" inputMode="decimal" value={t.amount} onChange={e => set('amount', +e.target.value)} /></label>}
      <label>Notatka<input value={t.note ?? ''} onChange={e => set('note', e.target.value)} /></label>
      <div className="row"><button onClick={onDone}>Anuluj</button>
        {t.id && t.source !== 'xtb' && <button className="danger" onClick={async () => { await db.tx.delete(t.id!); onDone() }}>Usuń</button>}
        <button className="primary" onClick={save}>Zapisz</button></div>
    </div>
  )
}

const LEVEL_PL: Record<ImportIssue['level'], string> = { error: 'nie zaimportowano', warning: 'zaimportowano – sprawdź', mismatch: 'niezgodność z raportem' }
const STATUS_PL: Record<ImportIssue['status'], string> = { open: 'otwarte', fixed: 'poprawione', ignored: 'pominięte' }
const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`

/** Rejestr problemów importu: co nie weszło albo nie zgadza się z raportem, i gdzie tego szukać w pliku. */
function Issues({ m, onFix }: { m: Model; onFix: (i: ImportIssue) => void }) {
  const all = useLive(() => db.issues.toArray()) ?? []
  const [show, setShow] = useState<'open' | 'all'>('open')
  if (!all.length) return null
  const open = all.filter(i => i.status === 'open')
  const list = (show === 'open' ? open : all).sort((a, b) => (a.file + a.where).localeCompare(b.file + b.where, 'pl', { numeric: true }))
  const exportCsv = () => download('rejestr_importu.csv', '\ufeff' + [['plik', 'broker', 'rachunek', 'miejsce w pliku', 'data', 'papier', 'kwota', 'waluta', 'rodzaj', 'powód', 'treść wiersza', 'status', 'import'].join(';'),
    ...all.map(i => [i.file, i.broker, i.account ? m.engine.label(i.account) : '', i.where, i.date?.slice(0, 10), i.symbol, i.amount, i.currency, LEVEL_PL[i.level], i.reason, i.raw, STATUS_PL[i.status], i.at.slice(0, 16)].map(csvCell).join(';'))].join('\n'), 'text/csv')
  return (
    <div className={`card${open.length ? ' warn' : ''}`}>
      <div className="row"><h3>Do poprawy ({open.length})</h3>
        <select value={show} onChange={e => setShow(e.target.value as any)}><option value="open">otwarte</option><option value="all">wszystkie ({all.length})</option></select>
        <button onClick={exportCsv}>Eksport CSV</button></div>
      {!list.length && <p className="small muted">Brak otwartych problemów.</p>}
      {list.slice(0, 100).map(i => (
        <div key={i.id} className="issue small">
          <div><b>{LEVEL_PL[i.level]}</b>{i.status !== 'open' && <> · {STATUS_PL[i.status]}</>} · {i.reason}</div>
          <div className="muted">{i.file} · {i.where}{i.date ? ` · ${date(i.date)}` : ''}{i.symbol ? ` · ${i.symbol}` : ''}{i.amount !== undefined ? ` · ${n2(i.amount)} ${i.currency ?? ''}` : ''}</div>
          <code className="raw">{i.raw}</code>
          {i.proposal && i.status === 'open' && <div className="small">Propozycja: {TX_PL[i.proposal.type]} {['BUY', 'SELL'].includes(i.proposal.type) ? <>{i.proposal.quantity ? `${qty(i.proposal.quantity)} × ` : ''}{i.proposal.symbol}{i.proposal.quantity ? ` po ${n2(i.proposal.price)} ${i.proposal.currency}` : ' (ilość i cena do uzupełnienia)'}</> : <>{n2(i.proposal.amount)} {i.proposal.currency}</>} z {date(i.proposal.date)}. Nic nie jest dodawane bez Twojej akceptacji – sprawdź datę w formularzu i zapisz.</div>}
          <div className="row">
            {i.status === 'open' ? <>
              {i.account && i.proposal && <button className="primary" onClick={() => onFix(i)}>{i.proposal.label}…</button>}
              {i.account && !i.proposal && <button onClick={() => onFix(i)}>{i.level === 'warning' ? 'Dodaj korektę' : 'Dodaj transakcję'}</button>}
              <button onClick={() => db.issues.update(i.id!, { status: 'fixed' })}>Poprawione</button>
              <button onClick={() => db.issues.update(i.id!, { status: 'ignored' })}>Pomiń</button>
            </> : <button onClick={() => db.issues.update(i.id!, { status: 'open' })}>Otwórz ponownie</button>}
          </div>
        </div>))}
    </div>
  )
}

function Transactions({ m }: { m: Model }) {
  const [edit, setEdit] = useState<Tx | null>(null)
  const [fixing, setFixing] = useState<ImportIssue | null>(null)
  const [f, setF] = useState('')
  const [acc, setAcc] = useState('')
  const list = useMemo(() => [...m.tx].sort((a, b) => b.date.localeCompare(a.date))
    .filter(t => (!acc || t.account === acc) && (!f || (t.symbol ?? '').toLowerCase().includes(f.toLowerCase()))), [m.tx, f, acc])
  const first = [...m.accounts.keys()][0]
  if (edit) return <TxForm m={m} init={edit} onDone={() => { setEdit(null); setFixing(null) }}
    onSaved={id => { if (fixing) db.issues.update(fixing.id!, { status: 'fixed', fixTxId: id }) }} />
  const fix = (i: ImportIssue) => {
    setFixing(i)
    if (i.proposal) { const { label, ...p } = i.proposal; setEdit({ ...p, account: i.account!, note: p.note?.includes(i.file) ? p.note : `${p.note} · ${i.file}` }); return }
    setEdit({ ...blank(i.account && m.accounts.has(i.account) ? i.account : first), type: i.amount !== undefined && !i.symbol ? (i.amount < 0 ? 'FEE' : 'DEPOSIT') : 'BUY',
      date: i.date ?? new Date().toISOString(), symbol: i.symbol ?? '', amount: i.amount ?? 0, currency: i.currency ?? 'PLN',
      note: `korekta importu: ${i.file}, ${i.where}` })
  }
  return (
    <>
      <Issues m={m} onFix={fix} />
      <div className="card row">
        <input placeholder="Szukaj symbolu" value={f} onChange={e => setF(e.target.value)} />
        <select value={acc} onChange={e => setAcc(e.target.value)}><option value="">Wszystkie rachunki</option>
          {[...m.accounts.values()].map(a => <option key={a.key} value={a.key}>{a.label}</option>)}</select>
        <button className="primary" disabled={!first} onClick={() => setEdit(blank(first))}>+ Dodaj</button>
      </div>
      <p className="small muted">{list.length} transakcji. Transakcje z XTB odtwarzane są z eksportów (tylko podgląd).</p>
      <div className="card list">
        {list.slice(0, 300).map(t => (
          <div key={t.id} className="row tap" onClick={() => t.source !== 'xtb' && setEdit(t)}>
            <div><b>{TX_PL[t.type]} {t.symbol ?? ''}</b><div className="muted small">{date(t.date)} · {m.engine.label(t.account)} · {t.source === 'opening' ? 'bilans otwarcia' : t.source}</div></div>
            <div className="right">{['BUY', 'SELL'].includes(t.type) ? <>{qty(t.quantity)} × {n2(t.price)} {t.currency}</> : <>{n2(t.amount)} {t.currency}</>}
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

function More({ m }: { m: Model | null }) {
  const accounts = useLive(() => db.accounts.toArray()) ?? []
  const losses = useLive(() => db.losses.toArray()) ?? []
  const prices = useLive(() => db.prices.toArray()) ?? []
  const [ly, setLy] = useState(YEAR - 1), [la, setLa] = useState(0), [lu, setLu] = useState(0)
  const [ps, setPs] = useState(''), [pp, setPp] = useState(0), [pc, setPc] = useState('PLN')
  return (
    <>
      <ImportBox />
      <div className="card"><h3>Rachunki</h3>
        {accounts.map(a => (
          <div key={a.key} className="row">
            <input value={a.label} onChange={e => db.accounts.update(a.key, { label: e.target.value })} />
            <select value={a.wrapper} onChange={e => db.accounts.update(a.key, { wrapper: e.target.value as any })}>{WRAPPERS.map(w => <option key={w}>{w}</option>)}</select>
          </div>))}
        <p className="small muted">Opakowanie decyduje o podatku: IKE/IKZE/OKI nie wchodzą do PIT-38.</p>
      </div>
      <div className="card"><h3>Straty z lat ubiegłych</h3>
        {losses.map(l => <div key={l.year} className="row"><span>{l.year}: {zl(l.amount)} (odliczono {zl(l.usedBefore)})</span><button onClick={() => db.losses.delete(l.year)}>Usuń</button></div>)}
        <div className="three"><label>Rok<input type="number" value={ly} onChange={e => setLy(+e.target.value)} /></label>
          <label>Strata<input type="number" value={la} onChange={e => setLa(+e.target.value)} /></label>
          <label>Już odliczone<input type="number" value={lu} onChange={e => setLu(+e.target.value)} /></label></div>
        <button onClick={() => db.losses.put({ year: ly, amount: la, usedBefore: lu })}>Zapisz stratę</button>
        <p className="small muted">Stratę odliczasz przez 5 kolejnych lat, maks. 50% w jednym roku (albo jednorazowo do 5 mln zł – wpisz wtedy, ile już odliczono).</p>
      </div>
      <div className="card"><h3>Ceny</h3>
        <p className="small muted">Ceny pochodzą z ostatnich raportów brokerów. Możesz je nadpisać.</p>
        <div className="three"><label>Symbol<input value={ps} onChange={e => setPs(e.target.value)} /></label>
          <label>Cena<input type="number" value={pp} onChange={e => setPp(+e.target.value)} /></label>
          <label>Waluta<select value={pc} onChange={e => setPc(e.target.value)}>{['PLN', 'EUR', 'USD', 'GBP'].map(c => <option key={c}>{c}</option>)}</select></label></div>
        <button onClick={() => ps && db.prices.put({ symbol: ps.trim(), price: pp, currency: pc, asOf: new Date().toISOString(), source: 'ręcznie' })}>Ustaw cenę</button>
        <details className="small"><summary>{prices.length} cen</summary>{prices.map(p => <div key={p.symbol}>{p.symbol}: {n2(p.price)} {p.currency} ({date(p.asOf)}, {p.source})</div>)}</details>
      </div>
      <FxCard />
      <div className="card"><h3>Kopia zapasowa i inne urządzenia</h3>
        <p className="small muted">Dane są tylko na tym urządzeniu. Aby przenieść je na telefon, wyeksportuj plik i zaimportuj go tam.</p>
        <button onClick={async () => download(`portfel_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await exportAll()), 'application/json')}>Eksportuj dane</button>{' '}
        <label className="btn">Importuj kopię<input type="file" accept=".json" hidden onChange={async e => {
          const f = e.target.files?.[0]; if (!f) return
          if (confirm('Zastąpić wszystkie dane na tym urządzeniu danymi z pliku?')) { try { await importAll(JSON.parse(await f.text())) } catch (x: any) { alert(x.message) } }
        }} /></label>{' '}
        <button className="danger" onClick={() => confirm('Usunąć wszystkie dane z tego urządzenia? Tej operacji nie da się cofnąć.') && wipe()}>Usuń wszystkie dane</button>
      </div>
      {m && m.engine.warnings.length > 0 && <div className="card small">{[...new Set(m.engine.warnings)].slice(0, 15).map((w, i) => <div key={i}>⚠ {w}</div>)}</div>}
      <div className="card small muted"><p>Portfel – wersja 0.1. Szacunki podatkowe według stanu prawnego na 2026 r.: FIFO, kursy NBP D-1, 19%.
        Aplikacja nie jest doradztwem podatkowym ani inwestycyjnym. Dane nie opuszczają urządzenia.</p></div>
    </>
  )
}
