#!/usr/bin/env node
// Buduje dzienny plik notowań: public/data/q/<id>.json + public/data/q/index.json.
// Uruchamiany przez GitHub Actions po sesji. Użycie: node feed/build.mjs [--out dir] [--days 400]
import { mkdir, readFile, writeFile, readdir, appendFile } from 'node:fs/promises'
import { validPoint, seriesProblem, expandList, parseGpwArchive, parseFredCsv, parseYahoo, mergeSeries, mergeSplits, dropSpikes, keepStored, flatRun, gpwUsable, GPW_ETF_TYPES, sameMethod, PRICE_METHOD, weekdays, slug, backfillRange, dropCurrencyMix, nbpTableName, nbpEurUsd } from './parse.mjs'

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const OUT = arg('--out', 'public/data/q'), DAYS = Number(arg('--days', 400)), REFRESH = 7
// Historia sięga stopniowo wstecz do BACK_TO: przy każdym uruchomieniu najwyżej BACK_CHUNK dni GPW (ok. 6 min).
const BACK_TO = arg('--back-to', '2019-01-01'), BACK_CHUNK = Number(arg('--back-chunk', 365))
const CONFIG = arg('--config', '')
const cfg = JSON.parse(await readFile(CONFIG || new URL('./symbols.json', import.meta.url)))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const UA = { 'User-Agent': 'Mozilla/5.0 (portfel-feed)' }
const iso = d => d.toISOString().slice(0, 10)
const today = iso(new Date()), start = iso(new Date(Date.now() - DAYS * 864e5))
const log = (...a) => console.log(...a)

await mkdir(OUT, { recursive: true })
const existing = {}
for (const f of await readdir(OUT).catch(() => [])) if (f.endsWith('.json') && f !== 'index.json') {
  const j = JSON.parse(await readFile(`${OUT}/${f}`, 'utf8'))
  const all = (j.p ?? []).map(([date, value]) => ({ date, value })), splits = (j.splits ?? []).map(([date, ratio]) => ({ date, ratio }))
  // błędne wyskoki i zamrożone kursy zdarzają się w Yahoo; archiwum GPW i FRED to dane u źródła, ich nie poprawiamy
  // `gpw` – dni, których kurs pochodzi z archiwum GPW (ETF i ETC): tych punktów nie poprawiamy
  const points = String(j.source).includes('Yahoo') ? dropSpikes(all.filter(validPoint), splits, new Set(j.gpw)) : all.filter(validPoint)
  // kopia z niepoprawnymi punktami (np. null po dawnej błędnej odpowiedzi źródła): punkty odpadają, a plik zostanie zapisany na nowo
  existing[f.slice(0, -5)] = { ...j, points, dirty: points.length !== all.length, splits }
}

// 1) GPW: akcje (type=10) i indeksy (type=1). Pełna historia tylko przy pierwszym uruchomieniu, potem ostatnie dni.
const fromStocks = s => s.source === 'GPW' && !s.gpwSince
const haveGpw = Object.values(existing).some(fromStocks)
const gpwEarliest = Object.values(existing).filter(fromStocks).map(s => s.points[0]?.date).filter(Boolean).sort()[0]
const back = haveGpw ? backfillRange(gpwEarliest, BACK_TO, BACK_CHUNK) : null
const gpwDays = [...(back ? weekdays(back.from, back.to) : []), ...weekdays(haveGpw ? iso(new Date(Date.now() - REFRESH * 864e5)) : start, today)]
if (back) log(`GPW: dociągam historię ${back.from} – ${back.to}`)
const gpw = {}
const aliasOf = Object.fromEntries(Object.entries(cfg.gpwAliases ?? {}).map(([ticker, name]) => [name, ticker])) // nazwa z archiwum → ticker brokera
let gpwErr = 0
for (const day of gpwDays) {
  const [y, m, d] = day.split('-')
  for (const [type, kind] of [[10, 'akcja'], [1, 'indeks']]) {
    try {
      const r = await fetch(`https://www.gpw.pl/archiwum-notowan?fetch=0&type=${type}&instrument=&date=${d}-${m}-${y}&show_x=Poka%C5%BC+wyniki`, { headers: UA })
      if (!r.ok) throw new Error('HTTP ' + r.status)
      for (const row of parseGpwArchive(await r.text())) {
        const ticker = cfg.gpwTickers[row.name]
        const id = (ticker ?? row.name) + (kind === 'indeks' ? '' : '.WA')
        ;(gpw[id] ??= { id, label: row.name, kind, currency: row.currency ?? 'PLN', points: [], ...(kind === 'akcja' && aliasOf[row.name] ? { ticker: aliasOf[row.name] } : {}) }).points.push({ date: day, value: row.close })
      }
    } catch (e) { gpwErr++; log('GPW', day, type, String(e)) }
    await sleep(process.env.FEED_FAST ? 0 : 250)
  }
}
log(`GPW: ${gpwDays.length} dni, ${Object.keys(gpw).length} instrumentów, błędów ${gpwErr}`)

// 1b) ETF i ETC z GPW: tylko walory .WA z symbols.json. Archiwum jest u źródła, więc ma pierwszeństwo przed Yahoo.
// Historia dociąga się porcjami wstecz (`gpwSince` w pliku serii = od którego dnia archiwum zostało już sprawdzone).
const listed = (cfg.lists ?? []).flatMap(expandList)
const wanted = new Set([...cfg.extra, ...listed].map(e => e.id).filter(id => id.endsWith('.WA') && !gpw[id]))
const etf = {}
let etfSince, etfErr = 0
if (wanted.size) {
  const known = [...wanted].map(id => existing[slug(id)]).filter(s => s?.points?.length)
  const since = known.length && known.every(s => s.gpwSince) ? known.map(s => s.gpwSince).sort().at(-1) : undefined
  const older = backfillRange(since ?? iso(new Date(Date.now() + 864e5)), BACK_TO, BACK_CHUNK)
  const days = [...new Set([...(older ? weekdays(older.from, older.to) : []), ...(since ? weekdays(iso(new Date(Date.now() - REFRESH * 864e5)), today) : [])])]
  let olderErr = 0, olderRows = 0
  for (const day of days) {
    const [y, m, d] = day.split('-')
    for (const type of GPW_ETF_TYPES) {
      try {
        const r = await fetch(`https://www.gpw.pl/archiwum-notowan?fetch=0&type=${type}&instrument=&date=${d}-${m}-${y}&show_x=Poka%C5%BC+wyniki`, { headers: UA })
        if (!r.ok) throw new Error('HTTP ' + r.status)
        const rows = parseGpwArchive(await r.text())
        if (type === GPW_ETF_TYPES[0] && older && day <= older.to) olderRows += rows.length
        for (const row of rows) {
          const id = (cfg.gpwTickers[row.name] ?? row.name) + '.WA'
          if (wanted.has(id) && (row.currency ?? 'PLN') === 'PLN' && row.close > 0) (etf[id] ??= []).push({ date: day, value: row.close })
        }
      } catch (e) { etfErr++; if (older && day <= older.to) olderErr++; log('GPW', day, type, String(e)) }
      await sleep(process.env.FEED_FAST ? 0 : 250)
    }
  }
  // Porcja liczy się jako sprawdzona tylko bez błędów i z wierszami ETF: odpowiedź 200 bez wierszy (inna strona, blokada,
  // zmiana układu) to awaria, bo ETF-y są w archiwum przez cały okres. Wyjątek: końcówka przy BACK_TO, która może nie mieć sesji.
  const tail = !!older && older.from === BACK_TO && weekdays(older.from, older.to).length <= 5
  etfSince = olderErr || !(olderRows || tail) ? since : older?.from ?? since
  log(`GPW ETF/ETC: ${days.length} dni, ${Object.keys(etf).length} z ${wanted.size} walorów, błędów ${etfErr}`)
}

// 2) Instrumenty dodatkowe: kolejka źródeł (pierwsze ma priorytet, następne uzupełniają luki).
async function fromSource(src, from) {
  if (src.fred) {
    const r = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${src.fred}&cosd=${from}`, { headers: UA })
    if (!r.ok) throw new Error('FRED HTTP ' + r.status)
    return { name: 'FRED', points: parseFredCsv(await r.text()) }
  }
  if (src.yahoo) {
    const p1 = Math.floor(Date.parse(from) / 1000), p2 = Math.floor(Date.now() / 1000)
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(src.yahoo)}?period1=${p1}&period2=${p2}&interval=1d&events=splits`, { headers: UA })
    if (!r.ok) throw new Error('Yahoo HTTP ' + r.status)
    const y = parseYahoo(await r.json())
    return { name: 'Yahoo', points: y.points, splits: y.splits, currency: y.currency }
  }
  throw new Error('nieznane źródło ' + JSON.stringify(src))
}
// Szeroka lista popularnych instrumentów (symbols.json › lists): każdy wpis to jedna seria z Yahoo
const seen = new Set(cfg.extra.map(e => e.id))
const extra = {}
let skipped = 0, freshExtra = 0, extraLast = ''
for (const ins of [...cfg.extra, ...listed.filter(e => !seen.has(e.id))]) {
  const prev = existing[slug(ins.id)]
  // pierwsze pobranie: od `start`; potem ostatnie dni, a dopóki historia nie sięga BACK_TO – jednorazowo od BACK_TO
  // #66: seria zapisana starą metodą (kurs skorygowany o dywidendy) jest odbudowywana w całości – od najstarszego zapisanego dnia
  const rebuild = !!prev?.points?.length && !sameMethod(prev)
  const from = !prev?.points?.length ? (ins.strictCurrency ? BACK_TO : start) : rebuild ? (prev.points[0].date < BACK_TO ? prev.points[0].date : BACK_TO)
    : prev.points[0].date > BACK_TO ? BACK_TO : iso(new Date(Date.now() - REFRESH * 864e5))
  const got = [], used = [], splits = []
  for (const src of ins.sources) {
    try {
      const r = await fromSource(src, from)
      // waluta inna niż w konfiguracji (np. pensy „GBp” zamiast funtów) dałaby wycenę błędną o rzędy wielkości – takiej serii nie zapisujemy
      if (ins.strictCurrency && r.currency && r.currency !== ins.currency) throw new Error(`waluta ${r.currency} zamiast ${ins.currency} – pominięto`)
      // odpowiedź bez ani jednego poprawnego punktu (np. HTTP 200 z samym nagłówkiem) to nie jest użyte źródło
      if (!r.points.length) throw new Error(`${r.name}: odpowiedź bez poprawnych punktów`)
      got.push(r.points); used.push(r.name); if (r.splits) splits.push(r.splits)
    } catch (e) { skipped++; log(ins.id, String(e)) }
    await sleep(process.env.FEED_FAST ? 0 : 400)
  }
  if (rebuild) log(`${ins.id}: odbudowa serii nową metodą ceny (od ${from})`)
  const fromGpw = etf[ins.id] ?? []
  extra[ins.id] = { id: ins.id, label: ins.label, kind: ins.kind ?? 'inne', currency: ins.currency, sources: fromGpw.length ? ['GPW', ...used] : used, points: mergeSeries(...got), splits: mergeSplits(...splits), rebuild, fromGpw, ...(wanted.has(ins.id) ? { etf: true } : {}) }
  if (used.length || fromGpw.length) { freshExtra++; const d = mergeSeries(fromGpw, extra[ins.id].points).at(-1)?.date; if (d && d > extraLast) extraLast = d }
}

// ETF-y notowane w euro: w nich Yahoo bywa w dolarach (dropCurrencyMix). Kurs EUR/USD z tabeli NBP pobieramy tylko dla podejrzanych dni.
// `stocks` = akcje dopisane do listy ETF: ich kursy naprawdę skaczą o kilka procent, więc reguła ich nie obejmuje.
const eurEtfs = new Set([...(cfg.lists ?? []).filter(l => l.kind === 'ETF' && l.currency === 'EUR').flatMap(l => Object.keys(l.symbols).filter(k => !l.stocks?.includes(k)).map(k => k + (l.suffix ?? ''))),
  ...cfg.extra.filter(e => e.currency === 'EUR' && e.kind !== 'akcja' && e.sources.some(x => x.yahoo)).map(e => e.id)])
const nbpText = async path => {
  const r = await fetch(`https://static.nbp.pl/dane/kursy/xml/${path}`, { headers: UA })
  if (!r.ok) throw new Error('NBP HTTP ' + r.status)
  return r.text()
}
const nbpDirs = new Map(), nbpRates = new Map()
// brak kursu (NBP nie odpowiada) = punkt zostaje: lepiej zostawić podejrzany niż usunąć prawdziwy
async function eurUsd(date) {
  if (!nbpRates.has(date)) {
    try {
      const file = date.slice(0, 4) === today.slice(0, 4) ? 'dir.txt' : `dir${date.slice(0, 4)}.txt`
      if (!nbpDirs.has(file)) nbpDirs.set(file, await nbpText(file))
      const name = nbpTableName(nbpDirs.get(file), date)
      nbpRates.set(date, name ? nbpEurUsd(await nbpText(`${name}.xml`)) : null)
    } catch (e) { log('NBP EUR/USD', date, String(e)); return null }
  }
  return nbpRates.get(date)
}

// 3) Zapis: nowe dane mają pierwszeństwo, stare wypełniają resztę. --days dotyczy tylko pierwszego pobrania.
const index = []
const flat = [], FLAT_WARN = 10
// wpis indeksu dla serii wziętej z zapisanej kopii – z aliasem tickera brokera odtworzonym z konfiguracji (archiwum GPW mogło być niedostępne)
const kept = prev => ({ id: prev.id, label: prev.label, kind: prev.kind, currency: prev.currency,
  ...(prev.kind === 'akcja' && String(prev.id).endsWith('.WA') && aliasOf[prev.label] ? { ticker: aliasOf[prev.label] } : {}), last: prev.points.at(-1) })
// seria z kopii, w której odrzucono niepoprawne punkty: plik zapisujemy oczyszczony, bez zmiany źródła i daty aktualizacji
const repair = async prev => { if (!prev.dirty || !prev.points.length) return; const { points, dirty, splits, ...doc } = prev; await writeFile(`${OUT}/${slug(prev.id)}.json`, JSON.stringify({ ...doc, ...(splits.length ? { splits: splits.map(x => [x.date, x.ratio]) } : {}), p: points.map(x => [x.date, x.value]) })); log(`${prev.id}: usunięto niepoprawne punkty z zapisanej serii`) }
for (const s of [...Object.values(gpw), ...Object.values(extra)]) {
  const prev = existing[slug(s.id)]
  // Historia rośnie: starych punktów nie obcinamy (potrzebne do wyceny portfela i benchmarku za dłuższe okresy).
  // #66: odbudowa nie miesza metod – stare punkty odpadają; gdy pobranie się nie udało, stary plik zostaje bez zmian (ze starą wersją metody)
  const fromGpw = s.fromGpw ?? []
  if (s.rebuild && !s.points.length && !fromGpw.length) { if (prev.points.length) { await repair(prev); index.push(kept(prev)) } continue }
  // żadne źródło nie odpowiedziało: plik serii zostaje nietknięty (własne źródło i data ostatniej udanej aktualizacji), w indeksie wpis z kopii
  if (!s.points.length && !fromGpw.length && prev?.points?.length) { await repair(prev); index.push(kept(prev)); continue }
  const splits = mergeSplits(s.splits, s.rebuild ? [] : prev?.splits)
  const yahoo = !!s.sources?.includes('Yahoo')
  const base = s.rebuild ? s.points : mergeSeries(yahoo ? keepStored(s.points, prev?.points) : s.points, prev?.points)
  // punkty GPW (świeże i zapisane wcześniej) nadpisują Yahoo i nie podlegają odrzucaniu wyskoków ani zamrożonych kursów
  const gpwStored = new Set(prev?.gpw)
  const official = gpwUsable(mergeSeries(fromGpw, (prev?.points ?? []).filter(p => gpwStored.has(p.date))), base, splits)
  const merged = mergeSeries(official, base)
  const spiked = yahoo ? dropSpikes(merged, splits, new Set(official.map(p => p.date))) : merged
  const points = yahoo && eurEtfs.has(s.id) ? await dropCurrencyMix(spiked, eurUsd, splits) : spiked
  if (points.length < spiked.length) log(`${s.id}: odrzucono ${spiked.length - points.length} kurs(y) wyższe o kurs EUR/USD (podane w dolarach)`)
  if (!points.length) continue
  if (spiked.length < merged.length) log(`${s.id}: odrzucono ${merged.length - spiked.length} kurs(y) odbiegające co najmniej dwukrotnie od sąsiednich`)
  if (yahoo && flatRun(points) >= FLAT_WARN) flat.push(s.id)
  // archiwum GPW i FRED podają kurs zamknięcia bez korekt, więc od początku są zgodne z bieżącą metodą
  const doc = { id: s.id, label: s.label, kind: s.kind, currency: s.currency, source: s.sources?.join(' → ') || 'GPW', updated: today, method: PRICE_METHOD,
    ...(splits.length ? { splits: splits.map(x => [x.date, x.ratio]) } : {}), ...(official.length ? { gpw: official.map(p => p.date) } : {}),
    ...(s.etf && etfSince ? { gpwSince: etfSince } : {}), points: points.map(p => [p.date, p.value]) }
  await writeFile(`${OUT}/${slug(s.id)}.json`, JSON.stringify({ ...doc, points: undefined, p: doc.points }))
  index.push({ id: s.id, label: s.label, kind: s.kind, currency: s.currency, ...(s.ticker ? { ticker: s.ticker } : {}), last: points.at(-1) })
}
if (flat.length) console.log(`::warning title=Kurs stoi w miejscu::Od co najmniej ${FLAT_WARN} sesji bez zmian: ${flat.join(', ')}`)
const have = new Set(index.map(i => slug(i.id)))
for (const [k, prev] of Object.entries(existing)) if (!have.has(k) && prev.points.length) { await repair(prev); index.push(kept(prev)) }
// Jakość źródeł w tym przebiegu: aplikacja i log pokazują, że zestaw jest częściowy (np. bez nowych kursów GPW)
const gpwDown = gpwErr > gpwDays.length
// odpowiedź HTTP 200 bez żadnego rekordu we wszystkich pytanych dniach to też brak danych (dzień bez sesji daje pustą stronę tylko dla tego dnia)
const gpwRows = Object.keys(gpw).length
const gpwLast = Object.values(gpw).map(x => x.points.at(-1)?.date ?? '').sort().at(-1) || null
const extraTotal = Object.keys(extra).length
const quality = { gpw: gpwDown ? 'niedostępne' : !gpwRows ? 'brak danych' : gpwErr ? 'częściowe' : 'ok', gpwErrors: gpwErr, gpwLast,
  extraFresh: freshExtra, extraTotal, extraLast: extraLast || null, extraFailed: skipped }
// indeks zapisujemy na końcu – dopiero on „ogłasza” nowy zestaw klientom
await writeFile(`${OUT}/index.json`, JSON.stringify({ updated: new Date().toISOString(), method: PRICE_METHOD, count: index.length, quality, items: index.sort((a, b) => a.id.localeCompare(b.id)) }))
log(`Zapisano ${index.length} instrumentów do ${OUT}; instrumenty dodatkowe: ${Object.keys(extra).length}, nieudane pobrania: ${skipped}`)

// 4) Kontrola zestawu po zapisie: każdy wpis indeksu ma plik serii, który się czyta, ma same poprawne punkty i kończy się tym samym punktem.
const written = JSON.parse(await readFile(`${OUT}/index.json`, 'utf8'))
const bad = []
for (const i of written.items) {
  try { if (seriesProblem(JSON.parse(await readFile(`${OUT}/${slug(i.id)}.json`, 'utf8')), i)) bad.push(i.id) }
  catch { bad.push(i.id) }
}
const fresh = gpwRows > 0 || freshExtra > 0
// Gotowość: zestaw kompletny i spójny oraz przynajmniej jedno źródło dało świeże dane. Tylko wtedy przebieg zapisuje gałąź „data”
// i kończy się powodzeniem (publikacja strony). Niedostępne archiwum GPW przy działających pozostałych źródłach = powodzenie częściowe z ostrzeżeniem.
const ready = bad.length === 0 && written.count === written.items.length && fresh
if (bad.length) log(`Niespójny zestaw – ${bad.length} serii nie zgadza się z indeksem: ${bad.slice(0, 10).join(', ')}`)
if (!fresh) log('Żadne źródło nie dało świeżych danych – zestaw nie jest publikowany')
if (ready && (quality.gpw !== 'ok' || freshExtra < extraTotal)) console.log(`::warning title=Notowania częściowe::Archiwum GPW: ${quality.gpw} (błędów ${gpwErr}, ostatni dzień ${gpwLast ?? 'brak'}); pozostałe źródła: świeże ${freshExtra} z ${extraTotal} serii (ostatni dzień ${extraLast || 'brak'}).`)
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `ready=${ready}\nquality=${quality.gpw === 'ok' && freshExtra === extraTotal ? 'pełne' : 'częściowe'}\n`)
log(`Gotowość zestawu: ${ready ? 'tak' : 'NIE'}; jakość: GPW ${quality.gpw} (ostatni dzień ${gpwLast ?? 'brak'}), świeże serie dodatkowe ${freshExtra} z ${extraTotal}, nieudane pobrania ${skipped}`)
if (!ready) process.exitCode = 1
