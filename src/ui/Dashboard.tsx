import { symLabel } from '../core/assetId'
/** Pulpit w wariancie B 2.0: wartość i wynik okresu, kafelki, trend vs benchmark, mapa wyników, liderzy i maruderzy. */
import { confirmedSplits, hintKey, ratioLabel, splitHints, splitTx, splitViews, type SplitViews } from '../core/splits'
import { coverage as capitalCoverage } from '../core/capital'
import { bondTx, bondValueAt, reportBondLots } from '../core/bondLots'
import { bondInfo } from '../core/bonds'
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLive, type Model } from '../model'
import { db, getMeta, setMeta } from '../db'
import { performance } from '../core/performance'
import type { Performance } from '../core/performance'
import { assets, isBond } from '../core/view'
import { addSeries, confirmedSeries, flowDays, positionReturn, withFlowDays, reportedSeries, valueLines, periodGain, pointAt, sampleDates, splitBreak, twr, valueSeries, realResult, type RealResult, type ValuePoint } from '../core/history'
import { ResultMap } from './ResultMap'
import { positionImpacts } from '../core/history'
import { sanitizeView, validFrom, VIEW_VERSION } from '../core/viewState'
import { readStore, writeStore } from './viewStore'
import { cumulativeInflation } from '../core/sources/eurostat'
import type { Point, Series } from '../core/sources/types'
import { loadInflation, loadSeries, seriesFor } from '../feedData'
import { pricedFrom, trendRange } from '../core/trendRange'
import { PRICE_METHOD } from '../core/sources/feed'
import { dayPl, LineChart } from './LineChart'
import { squarify } from './treemap'
import { AccountsMap } from './AccountsMap'
import { zl, zlSigned, inCcy, pct as pc, pp, sign as cls, zero } from '../fmt'
import { MEASURES, dateRange, valueLabel, versus, periodLabel as periodName } from './labels'
import { dataGaps, gapText } from '../core/dataGaps'
import { viewCurrency } from '../core/accounts'
import { SplitCashCard } from './SplitCash'
import { SignCheckNote } from './SignCheck'
import { reportState } from '../core/reports'
import { localDay } from '../core/day'

export const BENCH = [
  { id: 'SP500', label: 'S&P 500', long: 'S&P 500 – indeks cenowy bez dywidend, przeliczony na zł po kursie NBP', about: 'indeks cenowy bez dywidend, przeliczony na zł po kursie NBP', fx: 'USD' },
  { id: 'WIG20TR', label: 'WIG20TR', long: 'WIG20TR – z dywidendami, w zł', about: 'z dywidendami, w zł', fx: 'PLN' },
  { id: 'HICP', label: 'Inflacja PL', long: 'Inflacja PL – HICP, Eurostat', about: 'HICP, Eurostat', fx: 'PLN' },
] as const
type BenchId = (typeof BENCH)[number]['id']
const VAL_CCY = ['PLN', 'USD', 'EUR', 'GBP', 'CHF']
/** #63: udział wartości bez notowań, powyżej którego stopa zwrotu okresu jest oznaczana jako szacunek. */
const EST_LIMIT = 0.05
const PERIODS = [['1T', 7], ['1M', 30], ['3M', 91], ['6M', 182], ['YTD', -1], ['1R', 365], ['3L', 1096], ['5L', 1826], ['Max', 0]] as const
type PeriodId = (typeof PERIODS)[number][0]

const addDays = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const spark = (pts: Point[], w = 60, h = 22) => {
  if (pts.length < 2) return ''
  const vs = pts.map(p => p.value), lo = Math.min(...vs), hi = Math.max(...vs)
  return pts.map((p, i) => `${i ? 'L' : 'M'}${((i * w) / (pts.length - 1)).toFixed(1)} ${(3 + (h - 6) * (1 - (p.value - lo) / (hi - lo || 1))).toFixed(1)}`).join(' ')
}

function useMarket(m: Model, bench: BenchId, keep: (a: string) => boolean) {
  const [data, setData] = useState<{ prices: Map<string, Series>; bench: Series | null } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const symbols = useMemo(() => [...new Set(m.tx.filter(t => keep(t.account)).map(t => t.symbol).filter(Boolean) as string[])].sort(), [m.tx, keep])
  useEffect(() => {
    let live = true
    setErr(null)
    ;(async () => {
      const prices = new Map<string, Series>()
      for (const s of symbols) { const x = await seriesFor(s); if (x) prices.set(s, x) }
      const first = [...prices.values()].map(x => x.points[0]?.date).filter(Boolean).sort()[0] ?? localDay()
      const b = bench === 'HICP' ? await loadInflation() : await loadSeries(bench)
      const now = new Date().toISOString()
      if (bench === 'SP500') await m.fx.ensure('USD', first, now)
      // notowania w walucie innej niż operacje na walorze (np. zakup w zł, seria w EUR): kursy NBP od pierwszej operacji, nie od pierwszej operacji w tej walucie
      const firstTx = m.tx.filter(t => keep(t.account)).map(t => t.date).sort()[0]
      const need = new Set([...prices.values()].map(x => x.currency ?? 'PLN').filter(c => c !== 'PLN'))
      if (firstTx && need.size) { for (const c of need) await m.fx.ensure(c, firstTx, now); await setMeta('fx', m.fx.cache) }
      if (live) setData({ prices, bench: b })
    })().catch(e => live && setErr(String(e?.message ?? e)))
    return () => { live = false }
  }, [symbols.join(), bench])
  return { data, err }
}

const VIEW_KEY = 'portfel:view'
let rememberedFrom: string | null = null
const RANK_KEY = 'portfel:ranking'
const VIEW_ALLOWED = { periods: PERIODS.map(p => p[0]), benchmarks: BENCH.map(b => b.id), currencies: ['auto', ...VAL_CCY] as readonly string[], defaults: { period: '3M' as PeriodId, bench: 'SP500' as BenchId, ccy: 'auto', mapMode: 'buy' as 'buy' | 'period' } }

/**
 * @param summary widok sumaryczny (wszystkie rachunki) – tylko w nim pokazujemy podatek. Benchmark jest w każdym widoku: stopa TWR nie zależy od wpłat, więc pojedynczy rachunek też da się porównać z indeksem.
 * @param keep które rachunki wchodzą do widoku.
 */
export function Dashboard({ m, keep, summary, perf, bondsTogether, onBonds, sections, extra }: { m: Model; keep: (a: string) => boolean; summary: boolean; perf: Performance; bondsTogether: boolean; onBonds: (together: boolean) => void
  /** Widoczne sekcje w kolejności wybranej przez użytkownika. */ sections: string[]; extra: Record<string, ReactNode> }) {
  // #04: okres, benchmark, waluta i tryb mapy zostają na tym urządzeniu; własny początek tylko do zamknięcia albo przeładowania strony
  const [view, setViewRaw] = useState(() => sanitizeView(readStore('localStorage', VIEW_KEY), VIEW_ALLOWED))
  const setView = (patch: Partial<typeof view>) => setViewRaw(v => { const next = { ...v, ...patch }; writeStore('localStorage', VIEW_KEY, JSON.stringify({ v: VIEW_VERSION, ...next })); return next })
  const { period, bench, mapMode } = view
  // rachunek (albo zestaw rachunków) w jednej walucie obcej: wartość także w tej walucie, po dzisiejszym kursie użytym do wyceny
  const ccy = viewCurrency(m.accounts.values(), m.tx, keep)
  /** 11: waluta wykresu wartości – bez wyboru użytkownika równa walucie rachunku, gdy widok ma jedną walutę obcą; inaczej PLN. */
  const valCcy = view.ccy === 'auto' ? (ccy && VAL_CCY.includes(ccy) ? ccy : 'PLN') : view.ccy
  const setBench = (b: BenchId) => setView({ bench: b }), setValCcy = (c: string) => setView({ ccy: c }), setMapMode = (m: 'buy' | 'period') => setView({ mapMode: m })
  /** Własny początek okresu (RRRR-MM-DD) – zastępuje przyciski. */
  const [customFrom, setCustomRaw] = useState<string | null>(() => validFrom(rememberedFrom, localDay()))
  const setCustomFrom = (d: string | null) => { rememberedFrom = d; setCustomRaw(d) }
  const setPeriod = (p: PeriodId) => { setView({ period: p }); setCustomFrom(null) }
  const periodLabel = customFrom ? `od ${dayPl(customFrom)}` : period
  // wybrany przycisk okresu przewinięty do widoku (na telefonie wiersz przewija się w bok)
  const periodRow = useRef<HTMLDivElement>(null)
  /** 13b: miara rankingu – stopa zwrotu albo wpływ na wynik w zł; zostaje na tym urządzeniu. */
  const [rank, setRankRaw] = useState<'rate' | 'impact'>(() => (readStore('localStorage', RANK_KEY) === 'impact' ? 'impact' : 'rate'))
  const setRank = (r: 'rate' | 'impact') => { writeStore('localStorage', RANK_KEY, r); setRankRaw(r) }
  useEffect(() => { const row = periodRow.current, on = row?.querySelector<HTMLElement>('.on'); if (row && on) row.scrollLeft = Math.max(0, on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2) }, [period, customFrom])
  const [, setFxTick] = useState(0)
  const { data, err } = useMarket(m, bench, keep)
  // kursy NBP waluty wykresu wartości: pobierane raz na cały okres historii
  useEffect(() => {
    if (valCcy === 'PLN') return
    const first = m.tx.map(t => t.date).sort()[0] ?? new Date().toISOString()
    m.fx.ensure(valCcy, first, new Date().toISOString()).then(() => setFxTick(t => t + 1)).catch(() => setFxTick(t => t + 1))
  }, [valCcy])
  const holdings = m.holdings.filter(h => keep(h.account))
  const hasTx = m.tx.some(t => keep(t.account))
  const meta = BENCH.find(b => b.id === bench)!
  const today = localDay()

  // --- podziały akcji: liczba sztuk zmienia się tylko operacją „Podział”; notowania dają widoki kursu i ostrzeżenia
  const dismissed = useLive(() => getMeta<string[]>('splitDismissed', [])) ?? []
  const views = useMemo(() => {
    const out = new Map<string, SplitViews>()
    if (data) for (const [s, x] of data.prices) if (!m.conflicts.has(s) && m.tx.some(t => t.symbol === s)) out.set(s, splitViews(x.points, x.splits, confirmedSplits(m.tx, s, keep)))
    return out
  }, [data, m.tx, m.conflicts, keep])
  const hints = [...views].flatMap(([s, v]) => splitHints(m.tx, s, v.events, keep, dismissed))

  // --- wynik okresu (TWR) i benchmark
  let vsPts: ValuePoint[] = [], trackedPts: ValuePoint[] = [], repPts: ValuePoint[] | null = null
  const reportedNames: string[] = []
  /** Rachunki z raportów, których obligacje weszły do wyniku według nazwy serii (zakup i koszt z nazwy, nie z historii). */
  const bondNames: string[] = []
  let hasResult = false
  /** 13b: wpływ walorów na wynik okresu (z operacji okresu). */
  let impacts: ReturnType<typeof positionImpacts> | null = null
  /** Błąd obliczeń okresu (np. brak kursu waluty) – pokazujemy przyczynę zamiast pustego wykresu. */
  let failed = ''
  const valuations = useLive(() => db.valuations.toArray())
  let from = today, want = today, mine: Point[] = [], bl: Point[] = [], gain = 0, atCost: string[] = [], note = '', clamp = '', estShare = 0
  /** Porównanie ważone pieniądzem: wartość wobec tych samych wpłat rosnących z benchmarkiem, każda od swojej daty. */
  let real: RealResult | null = null
  const splitNote: string[] = [], oldMethod: string[] = []
  const firstTx = m.tx.filter(t => keep(t.account)).map(t => t.date.slice(0, 10)).sort()[0] ?? today
  const coverage = data ? [...data.prices.values()].map(x => x.points[0]?.date).filter(Boolean).sort()[0] : undefined
  // #93: wyceny z raportów sprzed pierwszej operacji też należą do okresu; rachunek tylko z raportów ma wykres bez notowań
  const repAcc = m.reports.filter(r => keep(r.account))
  const firstRep = [...(valuations ?? []).filter(v => repAcc.some(r => r.account === v.account)).map(v => v.date.slice(0, 10)), ...repAcc.map(r => r.asOf.slice(0, 10))].sort()[0]
  // obligacje z rachunków znanych tylko z raportów: gdy użytkownik nie wpisał wpłat, zakup wynika z nazwy serii (miesiąc, 100 zł za sztukę)
  const bonds = useMemo(() => reportBondLots(m.holdings, new Set(repAcc.filter(r => !capitalCoverage(m.capital[r.account], r.asOf, m.capitalConfirmed[r.account]).ok).map(r => r.account)), today), [m.holdings, m.reports, m.capital, m.capitalConfirmed, keep, today])
  const seriesTx = useMemo(() => bonds.length ? [...m.tx, ...bondTx(bonds)] : m.tx, [m.tx, bonds])
  const firstBond = bonds.map(l => l.bought).sort()[0]
  // #93: sama gotówka (operacje bez papierów) nie potrzebuje notowań – jej historia liczy się od pierwszej operacji
  // pozycja kupiona i sprzedana tego samego dnia nie zostawia sztuk na koniec dnia – ceny są potrzebne dopiero od pierwszego dnia z papierami
  const held = useMemo(() => pricedFrom(m.tx, keep), [m.tx, keep])
  let unquotedFrom: string | undefined
  if (data && (coverage || firstRep || hasTx)) {
    const range = trendRange({ today, firstTx: hasTx ? firstTx : undefined, pricedFrom: held.from, coverage, firstRep, firstBond })
    const { earliest, cov } = range
    unquotedFrom = range.unquotedFrom
    const days = PERIODS.find(p => p[0] === period)![1]
    want = customFrom ?? (days === -1 ? `${today.slice(0, 4)}-01-01` : days ? addDays(today, -days) : earliest)
    from = want < earliest ? earliest : want
    if (from > want) clamp = hasTx && cov > firstTx && from === cov
      ? `Wybrany początek ${dayPl(want)}, ale notowania Twoich papierów są dostępne dopiero od ${dayPl(cov)} – wykres zaczyna się od tej daty. Starsze notowania są właśnie dociągane; odśwież aplikację później.`
      : `Wybrany początek ${dayPl(want)}, ale najstarsze dane (operacja albo wycena z raportu) są z ${dayPl(from)} – wykres zaczyna się od tej daty.`
    const span = (Date.parse(today) - Date.parse(from)) / 864e5
    // gęstość próbek służy tylko rysowaniu; do stopy zwrotu dokładamy dni przepływów (i dzień przed każdym), żeby TWR nie zależał od kroku
    const capDays = repAcc.flatMap(r => { const c = capitalCoverage(m.capital[r.account], r.asOf, m.capitalConfirmed[r.account]).capital; return c?.dated ? c.flows.map(f => f.date) : [] })
    // dni wycen i stanów z raportów też są w próbkach – rzadszy krok (co 3 albo 7 dni) ich nie gubi (#93)
    const repDays = [...(valuations ?? []).filter(v => repAcc.some(r => r.account === v.account)).map(v => v.date.slice(0, 10)), ...repAcc.map(r => r.asOf.slice(0, 10))]
    const dates = withFlowDays(sampleDates(from, today, span <= 200 ? 1 : span <= 800 ? 3 : 7), [...flowDays(seriesTx, keep), ...capDays, ...repDays])
    // cena z tabeli cen (ta sama co w wartości portfela) obowiązuje dziś; walory bez notowań historycznych: liniowo od kosztu zakupu do tej ceny
    const cur = new Map<string, { value: number; currency: string; asOf: string }>()
    // #68: klucz rachunek§symbol – ta sama reguła co wycena w podsumowaniu (cena rachunku przed wspólną, w konflikcie bez wspólnej)
    const ck = (account: string | undefined, s: string) => `${account ?? ''}§${s}`
    for (const h of m.holdings) if (!h.fromReport && h.price !== null) cur.set(ck(h.account, h.symbol), { value: h.price, currency: h.priceCurrency ?? 'PLN', asOf: (h.priceAsOf ?? today).slice(0, 10) })
    const bondKeys = new Set<string>()
    for (const l of bonds) { cur.set(ck(l.account, l.symbol), { value: l.value / l.quantity, currency: 'PLN', asOf: today }); bondKeys.add(ck(l.account, l.symbol)) }
    // #66: podział akcji po pierwszej operacji na walorze = przerwa w porównaniu (kurs sprzed podziału jest w nowych sztukach)
    const breaks = new Map<string, string>()
    for (const [s, v] of views) { const br = data.prices.get(s)?.splits === undefined ? null : splitBreak(v.pending, m.tx.filter(t => t.symbol === s && keep(t.account)).map(t => t.date).sort()[0]); if (br && br > from) { breaks.set(s, br); splitNote.push(`${s} (${dayPl(br)})`) } }
    for (const x of data.prices.values()) if (x.source?.includes('Yahoo') && x.method !== PRICE_METHOD) oldMethod.push(x.label || x.id)
    const priceAt = (s: string, d: string, account?: string) => {
      const c = cur.get(ck(account, s))
      if (c && d === today) return c
      const x = m.conflicts.has(s) ? undefined : data.prices.get(s); const v = x && d >= (breaks.get(s) ?? '') ? pointAt(views.get(s)?.raw ?? x.points, d) : null // #68: bez wspólnych notowań dla symbolu w konflikcie; #66: notowań sprzed nieuzgodnionego podziału nie mnożymy przez stare sztuki
      return v !== null ? { value: v, currency: x!.currency ?? 'PLN' } : null
    }
    try {
      const vs = valueSeries(seriesTx, keep, priceAt, m.fx, dates, summary, (sym, account) => { const c = cur.get(ck(account, sym)); return c ? { value: c.value, currency: c.currency, date: today } : null },
        // obligacja detaliczna nie ma notowań z natury – także ta z historii albo bilansu otwarcia
        (sym, account) => bondKeys.has(ck(account, sym)) || !!bondInfo(sym))
      atCost = vs.atCost
      impacts = positionImpacts(seriesTx, keep, m.fx, vs.points)
      // #63: największy udział wartości wycenionej po koszcie albo szacunkiem w okresie – powyżej progu stopa zwrotu nie jest rynkowa
      estShare = Math.max(0, ...vs.points.map(p => p.atCost && p.value > 0 ? p.atCost / p.value : 0))
      // wykres wartości obejmuje też rachunki znane tylko z raportów brokera – według dziennych wycen z raportów i ostatniego stanu
      const reported = repAcc.map(r => {
        const pts = (valuations ?? []).filter(v => v.account === r.account && v.date < today).map(v => ({ date: v.date.slice(0, 10), value: v.total }))
        const now = performance(m.engine, m.tx, m.holdings, m.fx, a => a === r.account, undefined, m.reports, m.capital, m.capitalConfirmed).endValue
        const state = reportState(r, m.engine, m.fx).total
        if (state !== null && r.asOf.slice(0, 10) < today && !pts.some(p => p.date === r.asOf.slice(0, 10))) pts.push({ date: r.asOf.slice(0, 10), value: state })
        const c = capitalCoverage(m.capital[r.account], r.asOf, m.capitalConfirmed[r.account]).capital // #93: ta sama reguła pokrycia co w kaflu wyniku i na karcie wpłat
        // #93: wpłata późniejsza niż ostatnia wycena czeka na nowszy stan – nie wchodzi do serii ani do wyniku
        const all = [...pts, { date: today, value: now }]
        // obligacje policzone z nazwy serii są już w serii z wynikiem – z wyceny rachunku zostaje reszta (inne papiery, gotówka)
        const own = bonds.some(l => l.account === r.account)
        const points = own ? all.map(p => ({ date: p.date, value: Math.max(0, p.value - bondValueAt(bonds, r.account, p.date, today)) })) : all
        return { points, name: m.engine.label(r.account), flows: c?.dated ? c.flows : null, own, empty: own && points.every(p => p.value < 0.005) }
      })
      // #93: rachunki z raportów z potwierdzonymi wpłatami z datami mają pełny wynik; pozostałe – tylko wycenę
      const sure = reported.filter(r => r.flows), loose = reported.filter(r => !r.flows && !r.empty)
      reportedNames.push(...loose.map(r => r.name)); bondNames.push(...reported.filter(r => r.own).map(r => r.name)); hasResult = hasTx || sure.length > 0 || bonds.length > 0
      trackedPts = sure.length ? addSeries(vs.points, confirmedSeries(sure.map(r => ({ points: r.points, flows: r.flows! })), dates)) : vs.points
      if (hasResult) { mine = twr(trackedPts); gain = periodGain(trackedPts) }
      repPts = loose.length ? reportedSeries(loose, dates) : null
      vsPts = repPts ? addSeries(trackedPts, repPts) : trackedPts
    } catch (e: any) { failed = String(e?.message ?? e) }
    const b = data.bench
    if (!b?.points.length) note += bench === 'HICP' ? ' Nie udało się pobrać danych o inflacji z Eurostatu – spróbuj później.' : ` Brak notowań benchmarku ${meta.label}.`
    if (b?.points.length) try {
      if (bench === 'HICP') {
        bl = dates.map(d => ({ date: d, value: cumulativeInflation(b.points, from, d) })).filter(p => !isNaN(p.value))
        if (hasResult && trackedPts.length > 1) real = realResult(trackedPts, d => 1 + cumulativeInflation(b.points, from, d) / 100)
        const last = b.points.at(-1)!.date
        note += real ? ` Inflacja (HICP, Eurostat) jest liczona dla każdej wpłaty i wypłaty od jej własnej daty: „wpłaty urealnione” to kwota, którą trzeba mieć dziś, żeby wniesione pieniądze zachowały siłę nabywczą.` : ` Linia inflacji pokazuje, o ile wzrosły ceny (HICP, Eurostat) – tyle portfel musiał zarobić, żeby nie stracić siły nabywczej.`
        if (last < today.slice(0, 7)) note += ` Inflacja znana do ${last}; za późniejsze miesiące przyjęto brak zmian cen.`
      }
      else {
        const fx = (d: string) => (meta.fx === 'PLN' ? 1 : m.fx.rate(meta.fx, d, false))
        const v0 = pointAt(b.points, from, 10)
        if (v0) { const base = v0 * fx(from); bl = dates.flatMap(d => { const v = pointAt(b.points, d, 10); return v === null ? [] : [{ date: d, value: (v * fx(d) / base - 1) * 100 }] }) }
        if (hasResult && trackedPts.length > 1) real = realResult(trackedPts, d => { const v = pointAt(b.points, d, 10); return v === null ? NaN : v * fx(d) })
        if (real) note += ` Porównanie zakłada, że każda Twoja wpłata i wypłata trafiała w tym samym dniu w indeks ${meta.label} (w zł).`
      }
    } catch { bl = [] }
  }
  const my = mine.at(-1)?.value ?? null, bv = bl.at(-1)?.value ?? null
  /** #63: istotna część portfela bez notowań w okresie – stopa to szacunek, porównanie z indeksem ukryte. */
  const estimated = estShare > EST_LIMIT
  /** Porównanie ważone pieniądzem (w % kwoty, którą dałyby te same wpłaty w benchmarku); bez danych benchmarku dla którejś wpłaty: różnica stóp ważonych czasem (pp). */
  const weighted = real !== null
  const infl = bench === 'HICP'
  /** Kafelek porównania: stopa TWR portfela minus zmiana odniesienia, w p.p. (docs/slownik-miar.md). */
  const twrDiff = estimated || my === null || bv === null || bl.length < 2 ? null : my - bv
  const diff = estimated ? null : weighted ? real!.pct : my !== null && bv !== null ? my - bv : null

  // --- wartość w czasie (z wpłatami i wypłatami) w wybranej walucie, po średnim kursie NBP z danego dnia
  let valLine: Point[] = [], paidLine: Point[] = [], valNote = '', looseCh = 0, flowCh = 0, resCh = 0
  if (vsPts.length > 1) try {
    const r = (d: string) => (valCcy === 'PLN' ? 1 : m.fx.rate(valCcy, d, false))
    // kapitał liczony w walucie widoku: start po kursie z pierwszego dnia, każda wpłata i wypłata po kursie z dnia operacji (#65)
    // #93: zmiana wyceny rachunków znanych tylko z raportów nie jest ani wpłatą, ani wynikiem – osobna pozycja
    const c = valueLines(trackedPts, repPts, r); valLine = c.value; paidLine = c.paid; looseCh = c.loose; flowCh = c.flows; resCh = c.result
  } catch { valLine = []; paidLine = []; valNote = `Brak kursów NBP ${valCcy} dla tego okresu – sprawdź połączenie z internetem.` }
  const money = (v: number) => `${Math.round(v).toLocaleString('pl-PL')} ${valCcy === 'PLN' ? 'zł' : valCcy}`
  const moneyShort = (v: number) => Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(2).replace('.', ',')} mln` : Math.abs(v) >= 1e4 ? `${Math.round(v / 1e3)} tys.` : `${Math.round(v)}`
  const v0 = valLine[0]?.value, v1 = valLine.at(-1)?.value
  /** Kwoty zdania rozkładu: z groszami, w walucie wykresu. */
  const exact = (v: number) => (valCcy === 'PLN' ? zl(v) : inCcy(v, valCcy))
  const signed = (v: number) => (valCcy === 'PLN' ? zlSigned(v) : `${zero(v) > 0 ? '+' : ''}${inCcy(v, valCcy)}`)
  /** Składniki zmiany wartości w okresie; zerowe pomijamy. Suma = v1 − v0 co do grosza (valueLines). */
  const split = ([...(hasResult ? [['wpłaty netto w okresie', flowCh], ['wynik', resCh]] : []), ...(repPts ? [[MEASURES.loose.toLowerCase(), looseCh]] : [])] as [string, number][]).filter(([, v]) => zero(v) !== 0)

  // --- pozycje: wynik w okresie z notowań (cena w zł na początku i dziś)
  const bySym = new Map<string, { symbol: string; name: string; value: number; first: string }>()
  for (const h of holdings) if (h.value !== null) { const g = bySym.get(h.symbol) ?? { symbol: h.symbol, name: h.name ?? h.symbol, value: 0, first: h.firstLot }; g.value += h.value; if (h.firstLot < g.first) g.first = h.firstLot; bySym.set(h.symbol, g) }
  const pos = [...bySym.values()].map(g => {
    const s = m.conflicts.has(g.symbol) ? undefined : data?.prices.get(g.symbol)
    let ret: number | null = null, line: Point[] = [], since: string | null = null, added = false
    if (s && data) try {
      const fx = (d: string) => (s.currency && s.currency !== 'PLN' ? m.fx.rate(s.currency, d, false) : 1)
      // jedna liczba na walor: partie sprzed okresu od kursu z początku okresu, dokupione w okresie od swojego kosztu (ważone kapitałem)
      const lots = [...m.engine.lots].filter(([k]) => { const i = k.indexOf('§'); return k.slice(i + 1) === g.symbol && keep(k.slice(0, i)) }).flatMap(([, q]) => q)
      const r = positionReturn(lots, views.get(g.symbol)?.adjusted ?? s.points, from, fx, g.value)
      if (r) { ret = r.ret; line = r.line; added = r.added; if (r.since > from) since = r.since }
    } catch { /* brak kursu waluty */ }
    return { ...g, ret, line, since, added }
  }).sort((a, b) => b.value - a.value)
  const withRet = pos.filter(p => p.ret !== null).sort((a, b) => b.ret! - a.ret!)
  const best = withRet[0], worst = withRet.at(-1)

  // --- podatek i możliwa oszczędność (jak w zakładce Optymalizuj)
  const year = +today.slice(0, 4), pit = m.engine.pit38(year)
  // 14: ta sama funkcja silnika co w „Optymalizuj”; zakres zawsze wszystkie rachunki zwykłe, niezależnie od wybranego widoku
  const save = m.engine.harvest(year, m.holdings).saving
  const taxedInView = [...m.accounts.values()].some(a => keep(a.key) && a.wrapper === 'Zwykły')

  // --- mapa: pole = wartość, kolor = wynik na aktywie od zakupu (albo zmiana ceny w okresie)
  const retOf = new Map(pos.map(p => [p.symbol, p.ret]))
  const list = assets(holdings.filter(h => h.value !== null), bondsTogether)
  const shown = list.slice(0, 14)
  const restList = list.slice(14)
  const sumGain = (xs: typeof list) => xs.some(a => a.gain === null) ? null : xs.reduce((s, a) => s + a.gain!, 0)
  const sumCost = (xs: typeof list) => xs.reduce((s, a) => s + a.cost, 0)
  const tiles = [...shown.map(a => ({ name: a.name, value: a.value!, gain: a.gain, ret: mapMode === 'buy' ? a.gainPct : a.symbols.length === 1 ? retOf.get(a.symbols[0]) ?? null : null, sub: a.labels.join(', '), annual: a.parts.every(isBond) ? a.annualPct : null })),
    ...(restList.length ? [(() => { const g = sumGain(restList), c = sumCost(restList); return { name: `Pozostałe (${restList.length})`, value: restList.reduce((s, a) => s + a.value!, 0), gain: g, ret: mapMode === 'buy' && g !== null && c ? (g / c) * 100 : null, sub: '', annual: null as number | null, rest: true } })()] : [])]
  // gotówka nie ma stopy zwrotu, więc nie jest kaflem mapy wyników (decyzja właściciela 18.12) – widać ją w tabeli pozycji i w podsumowaniu
  const rects = squarify(tiles.map(t => t.value), 100, 100, restList.length ? tiles.length - 1 : undefined) // „Pozostałe” zawsze w prawym dolnym rogu
  const cap = mapMode === 'buy' ? 50 : Math.max(1, ...tiles.map(t => Math.abs(t.ret ?? 0)))
  const cashTotal = perf.cash.reduce((s, c) => s + c.pln, 0)
  // 10: jedna lista braków danych – karta główna i wykresy biorą z niej teksty
  const fxGap = /kurs/i.test(failed) ? failed : valNote ? valCcy : null
  const gaps = dataGaps({ missingPrices: perf.missingPrices, unpricedCost: perf.unpricedCost, missingNoCost: perf.missingPrices - perf.incomplete,
    untrackedAccounts: perf.untrackedAccounts.length, untracked: perf.untracked, fx: fxGap, hasTx, quotesMissing: !!data && hasResult && !failed && mine.length <= 1, unquoted: atCost.length,
    hasReports: repAcc.length > 0, pendingFlows: perf.capitalGaps.length, loading: !data && !err })
  /** Braki pokazywane w osobnym wierszu karty głównej: bez „kosztu” (wiersz „objęte wynikiem”) i bez tych, które niesie wiersz wyniku. */
  const heroGaps = gaps.filter(g => g.kind !== 'cost' && g.kind !== 'history' && g.kind !== 'loading' && !(g.kind === 'quotes' && mine.length <= 1))
  /** Szacunek po koszcie: znana wartość + koszt pozycji bez ceny (ta sama podstawa co koniec wykresu wartości). */
  const atCostValue = perf.unpricedCost > 0 ? perf.endValue + perf.unpricedCost : null
  /** Rachunki, z których składa się kwota wartości (pozycje albo gotówka w widoku). */
  const viewAccs = [...new Set([...holdings.map(h => h.account), ...perf.cash.map(c => c.account), ...perf.untrackedAccounts])]
  // data ostatniej aktualizacji wycen: najnowsza i najstarsza cena użyta w wycenie
  const priced = holdings.filter(h => h.price !== null && h.priceAsOf)
  const newest = priced.reduce((x, h) => h.priceAsOf!.slice(0, 10) > x ? h.priceAsOf!.slice(0, 10) : x, '')
  const oldest = priced.reduce((x, h) => !x || h.priceAsOf! < x.priceAsOf! ? h : x, priced[0])

  /** 11: okres wybiera się w jednym miejscu (karta główna); wykresy pokazują tylko jego etykietę z rzeczywistymi datami. */
  const periodFull = customFrom ? `od ${dayPl(customFrom)} · ${dateRange(from, today)}` : periodName(period, from, today)
  const periodPicker = (<>
    <p className="small muted" data-period-label>Okres: {periodFull} · <a href="#okres">zmień ›</a></p>
    {clamp && <p className="small warn">⚠ {clamp}</p>}
    {unquotedFrom && unquotedFrom > from && <p className="small" data-unquoted={unquotedFrom}>Od {dayPl(unquotedFrom)} w portfelu są papiery bez notowań historycznych ({[...held.symbols].slice(0, 5).map(symLabel).join(', ')}{held.symbols.size > 5 ? '…' : ''}). Wcześniejsze wartości są pełne (gotówka i wyceny z raportów); od tego dnia wartość tych papierów to szacunek – od kosztu zakupu do dzisiejszej ceny, a bez tej ceny po koszcie – nigdy zero.</p>}</>)
  const rows = withRet.length > 6 ? [...withRet.slice(0, 3), ...withRet.slice(-3)] : withRet
  // 13b: ranking wpływu na wynik w zł – walory z notowaniami; liczone szacunkiem (bez notowań) tylko w sumie pod listą
  const nameOf = (sym: string) => m.holdings.find(h => h.symbol === sym)?.name ?? m.tx.find(t => t.symbol === sym && t.name)?.name ?? symLabel(sym)
  const impQuoted = (impacts?.rows ?? []).filter(r => !atCost.includes(r.symbol)), impEst = (impacts?.rows ?? []).filter(r => atCost.includes(r.symbol))
  const impRows = impQuoted.length > 6 ? [...impQuoted.slice(0, 3), ...impQuoted.slice(-3)] : impQuoted
  const sumOf = (a: { impact: number }[]) => a.reduce((x, r) => x + r.impact, 0)
  /** Rozliczenie rankingu z wynikiem okresu z karty głównej; części zerowe pomijamy. */
  const impParts = impacts ? ([['walory z notowaniami', sumOf(impQuoted)], [`walory bez notowań (szacunek, ${impEst.length})`, sumOf(impEst)], ['opłaty, odsetki i inne operacje gotówkowe', impacts.other],
    ['różnice kursowe gotówki', impacts.fxCash], ['rachunki z potwierdzonymi wpłatami, bez historii operacji', gain - impacts.total]] as [string, number][]).filter(([, v]) => zero(v) !== 0) : []
  const parts: Record<string, ReactNode> = {
    tiles: (<div key="tiles" className="tiles">
        <section className="kpi"><span>{MEASURES.gain}{perf.transfers.preliminary && <> · <a href="#przelewy-bez-pary" title="Przelew własny bez drugiej strony w danych – liczony jak wpłata lub wypłata">wstępny</a></>}</span><b className={'num ' + cls(perf.paidIn > 0 && !perf.incomplete && !perf.uncosted ? perf.result : null)}>{perf.paidIn > 0 && !perf.incomplete && !perf.uncosted ? zl(perf.result) : '—'}</b>
          <span>{perf.incomplete ? <a href="#brakujace-ceny">brak ceny {perf.incomplete} poz. ›</a> : perf.uncosted ? <a href="#sprzedaz-bez-zakupu" title="Sprzedaż bez zakupu w historii – koszt nieznany, więc zysku nie da się policzyć">sprzedaż bez zakupu: {perf.uncosted} ›</a> : perf.paidIn > 0 ? <a href="#wynik" title="Zysk = wartość portfela minus wpłaty netto. Stopa roczna (XIRR) uwzględnia, kiedy wpłacałeś. Kliknij, żeby zobaczyć rozbicie na rachunki.">od początku · {perf.xirr !== null ? <>stopa roczna {pc(perf.xirr * 100)}</> : 'rozbicie'} ›</a> : 'brak danych o wpłatach'}</span></section>
        <section className="kpi" data-versus><span>{infl ? 'Porównanie z inflacją' : versus(meta.label)}</span><b className={'num ' + cls(twrDiff)}>{twrDiff === null ? '—' : pp(twrDiff)}</b><span>{estimated ? `bez porównania: ${Math.round(estShare * 100)}% wartości bez notowań` : twrDiff !== null ? `portfel ${pc(my)}, ${infl ? 'inflacja' : 'indeks'} ${pc(bv)}` : data && mine.length > 1 && bl.length < 2 ? 'za krótki okres do porównania' : 'brak danych'}</span></section>
        {taxedInView
          ? <section className="kpi" data-tax-tile><span>Podatek {year} · rachunki zwykłe</span><b className="num">{pit.uncosted ? '≤ ' : ''}{zl(pit.taxTotal)}</b><span>{pit.uncosted ? 'niepełny: sprzedaż bez znanego kosztu' : save > 0 ? <span data-tax-save>możesz obniżyć o {zl(save)}</span> : 'prognoza PIT-38'}{!summary && ' · wszystkie rachunki zwykłe, nie tylko ten widok'}</span></section>
          : <section className="kpi" data-tax-tile><span>Podatek {year} · rachunki zwykłe</span><span data-tax-scope>PIT-38 dotyczy rachunków zwykłych – w tym widoku ich nie ma</span></section>}
        <section className="kpi"><span>Najlepsza</span><b className={'num ' + cls(best?.ret)}>{pc(best?.ret)}</b><span>{best?.name ?? '—'}{best?.since ? ` · od zakupu ${dayPl(best.since)}` : best?.added ? ' · z dokupieniami' : ''}</span>
          {best && <svg viewBox="0 0 80 22" preserveAspectRatio="none" className="spark" aria-hidden="true"><path d={spark(best.line, 80)} className={'stroke-' + cls(best.ret)} /></svg>}</section>
        <section className="kpi"><span>Najsłabsza</span><b className={'num ' + cls(worst?.ret)}>{pc(worst?.ret)}</b><span>{worst?.name ?? '—'}{worst?.since ? ` · od zakupu ${dayPl(worst.since)}` : worst?.added ? ' · z dokupieniami' : ''}</span>
          {worst && <svg viewBox="0 0 80 22" preserveAspectRatio="none" className="spark" aria-hidden="true"><path d={spark(worst.line, 80)} className={'stroke-' + cls(worst.ret)} /></svg>}</section>
      </div>),
    trend: (<div key="trend" className="card">
        <div className="row"><h3>{infl ? 'Porównanie z inflacją' : 'Porównanie z indeksem'}</h3>{weighted && !estimated ? <b className={'num small ' + cls(real!.excess)} data-real>{infl ? (real!.excess >= 0 ? 'ponad inflację o ' : 'poniżej inflacji o ') : (real!.excess >= 0 ? 'lepiej o ' : 'gorzej o ')}{zl(Math.abs(real!.excess))}{real!.pct !== null && ` (${pc(real!.pct)})`}</b> : diff !== null && <b className={'num small ' + cls(diff)}>{diff >= 0 ? 'lepiej o ' : 'gorzej o '}{pp(diff)}</b>}{estimated && <b className="small muted">szacunek</b>}</div>
        {<div className="seg" role="group" aria-label="Benchmark">{BENCH.map(b => <button key={b.id} className={bench === b.id ? 'on' : ''} aria-pressed={bench === b.id} onClick={() => setBench(b.id)}>{b.label}</button>)}</div>}
        <p className="small muted" data-bench-note>{meta.label}: {meta.about}{infl && data?.bench?.points.length ? `, znana do ${data.bench.points.at(-1)!.date.slice(5, 7)}.${data.bench.points.at(-1)!.date.slice(0, 4)}` : ''}.{infl ? ' Inflacja to odrębne odniesienie (siła nabywcza), nie indeks.' : ''}{!summary && ' Stopa TWR nie zależy od wpłat, więc porównanie jest uczciwe także dla jednego rachunku.'}</p>
        {periodPicker}
        {weighted && <p className="small" data-real-sum>Wartość {zl(real!.value)} · {infl ? 'wpłaty urealnione o inflację' : `te same wpłaty w ${meta.label}`} {zl(real!.indexed)}{reportedNames.length > 0 && ' · bez rachunków znanych tylko z raportów'}</p>}
        {weighted && real!.line.length > 1 ? <LineChart lines={[{ name: estimated ? `Portfel wobec ${infl ? 'inflacji' : meta.label} (szacunek)` : `Portfel wobec ${infl ? 'inflacji' : meta.label}`, color: real!.excess < 0 ? 'var(--neg)' : 'var(--pos)', points: real!.line }, { name: infl ? 'Inflacja (wpłaty urealnione)' : `${meta.label} (te same wpłaty)`, color: 'var(--s2)', points: real!.line.map(p => ({ date: p.date, value: 0 })), dash: true }]} />
          : mine.length > 1 ? <LineChart lines={[{ name: estimated ? 'Portfel (szacunek)' : 'Portfel', color: my !== null && my < 0 ? 'var(--neg)' : 'var(--pos)', points: mine }, ...(bl.length ? [{ name: meta.long, color: 'var(--s2)', points: bl, dash: true }] : [])]} />
          : <p className="small muted">{failed ? `Nie udało się policzyć wyniku w tym okresie: ${failed}.` : !hasResult ? 'Ten portfel jest znany tylko z raportu brokera (bez historii operacji), więc nie da się policzyć wyniku w czasie. Wpisz wpłaty z datami w karcie „Wpłaty na rachunki bez historii”, żeby go policzyć.' : data ? `${gapText(gaps, 'quotes') ?? 'Za mało danych w tym okresie'}.` : gapText(gaps, 'loading') ?? 'Wczytuję…'}</p>}
        {splitNote.length > 0 && <p className="small warn">Podział akcji w trakcie posiadania: {splitNote.join(', ')}. Notowania sprzed podziału są podane w nowych sztukach, a liczba sztuk w Twojej historii – w starych, więc przed tą datą walor liczę po koszcie (szacunek), nie po notowaniach.</p>}
        {oldMethod.length > 0 && <p className="small warn">Notowania starszej wersji (możliwa korekta o dywidendy, która zawyża wynik historyczny): {[...new Set(oldMethod)].slice(0, 6).join(', ')}. Zostaną odbudowane przy najbliższej aktualizacji pliku notowań.</p>}
        <p className="small muted">{weighted ? 'Porównanie uwzględnia, kiedy i ile wpłaciłeś.' : 'Wynik ważony czasem (TWR): wpłaty i wypłaty go nie zmieniają.'}{estimated && <> <b>W tym okresie do {Math.round(estShare * 100)}% wartości nie miało notowań, więc linia portfela to szacunek, a nie rynkowa stopa zwrotu – różnicy do indeksu nie podaję.</b></>}</p>
        <details className="small muted"><summary>Jak obliczamy?</summary><p>{weighted ? 'Porównanie jest ważone pieniądzem: liczy się, kiedy i ile wpłaciłeś. Linia pokazuje, o ile procent wartość portfela jest powyżej albo poniżej kwoty, którą dałyby te same wpłaty w benchmarku; zero oznacza wynik równy benchmarkowi. Procent przy wartości portfela u góry to stopa ważona czasem (TWR): ocenia dobór inwestycji bez wpływu terminów wpłat.' : `Wynik ważony czasem (TWR): wpłaty i wypłaty go nie zmieniają, więc da się go porównać z indeksem${summary ? '' : ' także dla pojedynczego portfela'}.`} {bondNames.length > 0 && `Obligacje z rachunków znanych tylko z raportów (${bondNames.join(', ')}) wchodzą do wyniku według nazwy serii: zakup w miesiącu wynikającym z terminu wykupu, po 100 zł za sztukę, a wartość między zakupem a dziś rozkładam równomiernie (to założenie, nie historia z rachunku). `}{reportedNames.length > 0 && hasResult && (reportedNames.some(n => bondNames.includes(n)) ? `Pozostała część tych rachunków (papiery bez daty zakupu, gotówka) zostaje poza wynikiem – dokładny wynik policzę po wpisaniu wpłat w karcie „Wpłaty na rachunki bez historii”. ` : `Wynik i linia portfela nie obejmują rachunków znanych tylko z raportów (${reportedNames.join(', ')}) – bez historii wpłat nie da się policzyć ich stopy zwrotu; wpłaty możesz wpisać w karcie „Wpłaty na rachunki bez historii”. `)}{note}
          {atCost.length > 0 && <> Bez notowań historycznych, każda partia szacowana liniowo od kosztu zakupu do dzisiejszej ceny (bez tej ceny: po koszcie): {atCost.slice(0, 5).join(', ')}{atCost.length > 5 && '…'}.</>}
</p></details>
      </div>),
    value: (<div key="value" className="card">
        <div className="row"><h3>Wartość portfela w czasie</h3>
          <label className="small" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>w walucie
            <select value={valCcy} onChange={e => setValCcy(e.target.value)} style={{ width: 'auto' }}>{VAL_CCY.map(c => <option key={c}>{c}</option>)}</select></label></div>
        {periodPicker}
        {valCcy !== 'PLN' && <p className="small muted" data-ccy-note>Waluta {valCcy} dotyczy tylko tego wykresu{view.ccy === 'auto' ? ' (waluta rachunku)' : ''}; pozostałe kwoty pulpitu są w zł.</p>}
        {valLine.length > 1 ? <>
          <div className="small num" data-value-split>{atCostValue !== null && valCcy === 'PLN' ? <span data-chart-estimate>{MEASURES.costEstimate} {exact(v1!)} (w tym {zl(perf.unpricedCost)} bez ceny)</span> : <span data-chart-end>{exact(v1!)}</span>} · Zmiana wartości {signed(v1! - v0!)}{split.length > 0 && <> = {split.map(([name, v], i) => <Fragment key={name}>{i > 0 && ' + '}{name} {signed(v)}</Fragment>)}</>}{valCcy !== 'PLN' && ` (w ${valCcy}; zmiana kursu złotego jest częścią wyniku)`}</div>
          {repPts && zero(looseCh) !== 0 && <div className="small muted">{MEASURES.loose}: wpłaty na te rachunki są nieznane, więc ta kwota nie jest ani wynikiem, ani wpłatą.</div>}
          <LineChart zero={false} fmt={moneyShort} tipFmt={money} tick={moneyShort}
            lines={[{ name: atCostValue !== null ? MEASURES.costEstimate : MEASURES.value, color: 'var(--s1)', points: valLine }, { name: repPts ? 'Wpłacone netto + wycena rachunków z raportów' : 'Wpłacone netto', color: 'var(--muted)', points: paidLine, dash: true }]} /></>
          : <p className="small muted">{valNote || (!hasTx && !repAcc.length ? `${gapText(gaps, 'history')}.` : failed ? `Nie udało się policzyć wartości w tym okresie: ${failed}.` : data ? `${gapText(gaps, 'quotes') ?? 'Za mało danych w tym okresie'}.` : gapText(gaps, 'loading') ?? 'Wczytuję…')}</p>}
        <p className="small muted">Odstęp między liniami to zysk od początku.</p>
        <details className="small muted"><summary>Jak obliczamy?</summary><p>Wartość papierów i gotówki dzień po dniu (notowania, kursy walut NBP z danego dnia), łącznie z wpłatami i wypłatami. „Wpłacone netto” = wszystkie wpłaty minus wypłaty od początku historii, więc na końcu wykresu to zawsze ta sama kwota, niezależnie od okresu. Odstęp między liniami to zysk od początku; o ile ten odstęp zmienił się w okresie – to wynik okresu (podany nad wykresem).{valCcy !== 'PLN' && ` Wartość przeliczona na ${valCcy} po średnim kursie NBP z każdego dnia, wpłaty i wypłaty po kursie z dnia operacji – zmiana kursu złotego jest więc częścią wyniku, nie przepływem.`}{atCost.length > 0 && ` Bez notowań historycznych (${atCost.slice(0, 8).join(', ')}${atCost.length > 8 ? '…' : ''}): wartość między zakupem a dzisiejszą ceną rozłożona liniowo – to szacunek, nie rzeczywisty przebieg.`}
          {repPts && ` Rachunki znane tylko z raportów brokera (${reportedNames.join(', ')}) wchodzą według ostatniej wyceny z raportu (bez wygładzania między raportami). Ich wpłaty są nieznane, więc zmiany ich wyceny nie zaliczam ani do wyniku, ani do wpłat – linia odniesienia zawiera ich bieżącą wycenę, a różnica między liniami to wynik pozostałych rachunków.`}
          {vsPts.length > 1 && Math.abs(perf.endValue - vsPts.at(-1)!.value) > 1 && <> Różnica wobec wartości portfela: {zl(perf.endValue - vsPts.at(-1)!.value)} – pozycje bez ceny albo liczone po koszcie.</>}</p></details>
      </div>),
    // mapa rachunków stoi tuż przed mapą wyników, w tej samej sekcji układu pulpitu
    map: (<Fragment key="map"><AccountsMap m={m} keep={keep} />{tiles.length > 0 && <div className="card"><h3>Mapa wyników</h3>
        <div className="seg" role="group" aria-label="Kolor mapy">
          <button className={mapMode === 'buy' ? 'on' : ''} aria-pressed={mapMode === 'buy'} onClick={() => setMapMode('buy')}>Zysk niezrealizowany</button>
          <button className={mapMode === 'period' ? 'on' : ''} aria-pressed={mapMode === 'period'} onClick={() => setMapMode('period')}>Wynik w okresie {periodLabel}</button>
          <button className={bondsTogether ? 'on' : ''} aria-pressed={bondsTogether} onClick={() => onBonds(!bondsTogether)} title="Obligacje skarbowe jako jeden walor albo każda seria osobno">{bondsTogether ? 'Obligacje razem' : 'Obligacje osobno'}</button>
        </div>
        <ResultMap key={mapMode} tiles={tiles} rects={rects} cap={cap} mapMode={mapMode} periodLabel={periodLabel} zl={zl} pc={pc} />
        <p className="small muted">Pole = wartość pozycji, kolor = {mapMode === 'buy' ? 'wynik na aktywie od zakupu (cena dziś vs koszt z prowizją, w zł; zielony zysk, czerwony strata)' : `wynik trzymanej pozycji w okresie ${periodLabel}: sztuki sprzed okresu liczę od kursu z jego początku, dokupione w okresie – od ceny zakupu (jedna liczba na walor, ważona zainwestowaną kwotą; taka sama jak w kafelkach „Najlepsza” i „Najsłabsza”)`}. Szary: brak danych{mapMode === 'buy' ? ' – np. pozycja tylko z raportu bez kosztu zakupu' : ' – brak notowań'}. Najedź albo dotknij kafelek, żeby zobaczyć szczegóły; kliknij (na telefonie drugi raz), żeby przejść do pozycji.</p></div>}</Fragment>),
    leaders: (rows.length > 1 || impRows.length > 0) && (<div key="leaders" className="card" id="ranking"><h3>Największe wzrosty i spadki</h3>
        <div className="seg" role="group" aria-label="Miara rankingu">
          <button className={rank === 'rate' ? 'on' : ''} aria-pressed={rank === 'rate'} onClick={() => setRank('rate')}>Stopa zwrotu</button>
          <button className={rank === 'impact' ? 'on' : ''} aria-pressed={rank === 'impact'} onClick={() => setRank('impact')}>Wpływ na wynik (zł)</button></div>
        {rank === 'impact' ? <>
          <p className="small muted">Okres: {periodFull}. Wpływ waloru = wartość na końcu − wartość na początku − zakupy + sprzedaże + dywidendy netto, z operacji tego okresu.</p>
          <div className="list" data-impact-list>{impRows.map(r => (
            <div key={r.symbol} className="row" data-impact={r.symbol}><div style={{ flex: 1, minWidth: 0 }}><b>{nameOf(r.symbol)}</b>
              <div className="small muted">{r.opened && r.closed ? 'kupione i sprzedane w okresie' : r.closed ? 'sprzedane w całości w okresie' : r.opened ? 'kupione w okresie (od kosztu zakupu)' : `wartość ${zl(r.start)} → ${zl(r.end)}`}
                {[r.bought > 0 && ` · zakupy ${zl(r.bought)}`, r.sold > 0 && ` · sprzedaże ${zl(r.sold)}`, zero(r.income) !== 0 && ` · dywidendy netto ${zl(r.income)}`].filter(Boolean)}</div></div>
              <b className={'num ' + cls(r.impact)} style={{ textAlign: 'right' }}>{zlSigned(r.impact)}</b></div>))}</div>
          {impRows.length === 0 && <p className="small muted">Brak walorów z notowaniami w tym okresie.</p>}
          {impEst.length > 0 && <p className="small muted" data-impact-estimated>Poza rankingiem: {impEst.length} {impEst.length === 1 ? 'walor' : 'walorów'} bez notowań w okresie ({impEst.slice(0, 5).map(r => symLabel(r.symbol)).join(', ')}{impEst.length > 5 ? '…' : ''}) – ich wpływ to szacunek i jest tylko w sumie poniżej.</p>}
          {impParts.length > 0 && <p className="small num" data-impact-sum>{impParts.map(([n, v], i) => <Fragment key={n}>{i > 0 && ' + '}{n} {zlSigned(v)}</Fragment>)} = {MEASURES.periodResult.toLowerCase()} <b className={cls(gain)}>{zlSigned(gain)}</b></p>}
        </> : <div className="list" data-rate-list>
        {rows.map(r => { const rel = bv === null || r.since || r.added ? null : r.ret! - bv; return (
          <div key={r.symbol} className="row"><div style={{ flex: 1, minWidth: 0 }}><b>{r.name}</b>
            {r.since && <div className="small muted">od zakupu {dayPl(r.since)}</div>}
            {r.added && <div className="small muted">z dokupieniami w okresie (wynik ważony kwotą zakupów)</div>}
            {rel !== null && <div className={'small ' + cls(rel)}>{rel >= 0 ? '▲ lepiej od ' : '▼ gorzej od '}{meta.label} o {pp(rel, true)}</div>}</div>
            <svg viewBox="0 0 60 22" className="spark row-spark" aria-hidden="true"><path d={spark(r.line)} className={'stroke-' + cls(r.ret)} /></svg>
            <b className={'num ' + cls(r.ret)} style={{ width: 64, textAlign: 'right' }}>{pc(r.ret)}</b></div>) })}
      </div>}
</div>),
  }
  let ccyRate: number | null = null
  if (ccy) try { ccyRate = m.fx.rate(ccy, today, false) } catch { ccyRate = null }
  return (
    <>
      <div className="hero">
        <div className="small" data-value-label>{valueLabel(viewAccs.length, viewAccs.length === 1 ? m.engine.label(viewAccs[0]) : undefined, perf.missingPrices)}</div>
        <div className="row"><span className="big num" data-value>{zl(perf.endValue)}</span></div>
        {perf.untracked > 0 && <div className="small num" data-tracked>objęte wynikiem {zl(perf.endValue - perf.untracked)} ({viewAccs.filter(a => !perf.untrackedAccounts.includes(a)).length} z {viewAccs.length}) · bez historii wpłat {zl(perf.untracked)} · <a href="#wplaty-bez-historii">Uzupełnij wpłaty ›</a></div>}
        {ccy && ccyRate && <div className="small num" title="Wartość w walucie rachunku, przeliczona z wyceny w złotych po bieżącym średnim kursie NBP">= {inCcy(perf.endValue / ccyRate, ccy)} · kurs {ccyRate.toFixed(4).replace('.', ',')} zł</div>}
        {priced.length > 0 && <div className="small" title={`Najnowsza cena ${dayPl(newest)}, najstarsza ${dayPl(oldest.priceAsOf!.slice(0, 10))} (${symLabel(oldest.symbol)})`}>Wycena według cen z {dayPl(newest)}{oldest.priceAsOf!.slice(0, 10) < newest && <> · najstarsza cena: {symLabel(oldest.symbol)}, {dayPl(oldest.priceAsOf!.slice(0, 10))}</>}</div>}
        <div className="small">w tym wolne środki {zl(cashTotal)}</div>
        {atCostValue !== null && <div className="small num" data-cost-estimate>{MEASURES.costEstimate} {zl(atCostValue)} (w tym {zl(perf.unpricedCost)} bez ceny)</div>}
        {heroGaps.length > 0 && <div className="small" data-gap={heroGaps[0].kind}>⚠ {heroGaps[0].text}{heroGaps[0].kind === 'price' && ' – ich wartości nie ma w sumie'}{heroGaps[0].href && <> · <a href={heroGaps[0].href}>{heroGaps[0].action} ›</a></>}
          {heroGaps.length > 1 && <details data-gap-more><summary>+{heroGaps.length - 1} {heroGaps.length === 2 ? 'inny' : 'inne'} ›</summary>{heroGaps.slice(1).map(g => <div key={g.kind}>{g.text}{g.href && <> · <a href={g.href}>{g.action} ›</a></>}</div>)}</details>}</div>}
        <div className="small" data-period-result>{!hasTx && !repAcc.length ? gapText(gaps, 'history') : !hasResult ? 'Wynik niedostępny: brak historii wpłat' : data ? (mine.length > 1
          ? <>{from > want ? <span data-result-from>Wynik od {dayPl(from)} ({clamp.includes('notowania Twoich papierów') ? 'pierwsze notowania' : 'najstarsze dane'})</span> : <>{MEASURES.periodResult} {customFrom ? '' : `${period} `}({dateRange(from, mine.at(-1)!.date)})</>}: <b className={'num up-' + cls(gain)} data-period-gain>{zlSigned(gain)}</b> · stopa TWR <b className={'num up-' + cls(my)} data-period-rate title={estimated ? 'Szacunek: część pozycji bez notowań w tym okresie' : 'Stopa ważona czasem – nie zależy od wpłat i wypłat'}>{estimated ? '≈ ' : ''}{pc(my)}</b>{estimated && ' (szacunek)'}{reportedNames.length > 0 && ` · ${bondNames.length ? 'z rachunków z raportów tylko obligacje' : 'bez rachunków z raportów'}: ${reportedNames.join(', ')}`}</>
          : `Wynik niedostępny: ${failed ? (fxGap ? gapText(gaps, 'fx') : failed) : gapText(gaps, 'quotes') ?? 'za mało danych w tym okresie'}`) : err ? `Notowania niedostępne: ${err}` : gapText(gaps, 'loading') ?? 'Wczytuję notowania…'}</div>
        <div className="seg dark" role="group" aria-label="Okres" id="okres" ref={periodRow}>{PERIODS.map(([id]) => <button key={id} className={!customFrom && period === id ? 'on' : ''} aria-pressed={!customFrom && period === id} onClick={() => setPeriod(id)}>{id}</button>)}
          <label className={'small from' + (customFrom ? ' on' : '')}>od <input type="date" aria-label="Własny początek okresu" value={customFrom ?? want} max={today} onChange={e => setCustomFrom(e.target.value || null)} /></label></div>
      </div>
      <SignCheckNote m={m} keep={keep} />
      <SplitCashCard m={m} keep={keep} />
      {hints.length > 0 && <div className="card" id="mozliwy-podzial"><h3>Możliwy podział akcji</h3>
        <p className="small muted">Kurs zmienił się jednego dnia o okrągłą krotność, a w Twojej historii nie ma podziału. Bez niego liczba sztuk, wartość pozycji i podatek są liczone ze starej liczby akcji. Potwierdź tylko wtedy, gdy spółka faktycznie podzieliła albo scaliła akcje i broker nie zapisał tego w historii.</p>
        {hints.map(h => <div key={hintKey(h)} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="small"><b>{symLabel(h.symbol)}</b> · {m.engine.label(h.account)} · {dayPl(h.date)} · {h.ratio >= 1 ? 'podział' : 'scalenie'} {ratioLabel(h.ratio)} · z {+h.held.toFixed(6)} szt. zrobi się {+(h.held * h.ratio).toFixed(6)}</span>
          <span><button className="primary" onClick={() => db.tx.add(splitTx(h))}>Dodaj podział {ratioLabel(h.ratio)}</button>{' '}
            <button onClick={async () => setMeta('splitDismissed', [...(await getMeta<string[]>('splitDismissed', [])), hintKey(h)])}>To nie podział</button></span></div>)}
      </div>}
      {sections.map(id => <Fragment key={id}>{id in parts ? parts[id] : extra[id]}</Fragment>)}
    </>
  )
}
