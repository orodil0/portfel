#!/usr/bin/env node
// Buduje dzienny plik notowań: public/data/q/<id>.json + public/data/q/index.json.
// Uruchamiany przez GitHub Actions po sesji. Użycie: node feed/build.mjs [--out dir] [--days 400]
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { parseGpwArchive, parseFredCsv, parseYahoo, mergeSeries, weekdays, slug } from './parse.mjs'

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const OUT = arg('--out', 'public/data/q'), DAYS = Number(arg('--days', 400)), REFRESH = 7
const cfg = JSON.parse(await readFile(new URL('./symbols.json', import.meta.url)))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const UA = { 'User-Agent': 'Mozilla/5.0 (portfel-feed)' }
const iso = d => d.toISOString().slice(0, 10)
const today = iso(new Date()), start = iso(new Date(Date.now() - DAYS * 864e5))
const log = (...a) => console.log(...a)

await mkdir(OUT, { recursive: true })
const existing = {}
for (const f of await readdir(OUT).catch(() => [])) if (f.endsWith('.json') && f !== 'index.json') { const j = JSON.parse(await readFile(`${OUT}/${f}`, 'utf8')); existing[f.slice(0, -5)] = { ...j, points: (j.p ?? []).map(([date, value]) => ({ date, value })) } }

// 1) GPW: akcje (type=10) i indeksy (type=1). Pełna historia tylko przy pierwszym uruchomieniu, potem ostatnie dni.
const haveGpw = Object.values(existing).some(s => s.source === 'GPW')
const gpwDays = weekdays(haveGpw ? iso(new Date(Date.now() - REFRESH * 864e5)) : start, today)
const gpw = {}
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
        ;(gpw[id] ??= { id, label: row.name, kind, currency: row.currency ?? 'PLN', points: [] }).points.push({ date: day, value: row.close })
      }
    } catch (e) { gpwErr++; log('GPW', day, type, String(e)) }
    await sleep(process.env.FEED_FAST ? 0 : 250)
  }
}
log(`GPW: ${gpwDays.length} dni, ${Object.keys(gpw).length} instrumentów, błędów ${gpwErr}`)

// 2) Instrumenty dodatkowe: kolejka źródeł (pierwsze ma priorytet, następne uzupełniają luki).
async function fromSource(src, from) {
  if (src.fred) {
    const r = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${src.fred}&cosd=${from}`, { headers: UA })
    if (!r.ok) throw new Error('FRED HTTP ' + r.status)
    return { name: 'FRED', points: parseFredCsv(await r.text()) }
  }
  if (src.yahoo) {
    const p1 = Math.floor(Date.parse(from) / 1000), p2 = Math.floor(Date.now() / 1000)
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(src.yahoo)}?period1=${p1}&period2=${p2}&interval=1d&includeAdjustedClose=true`, { headers: UA })
    if (!r.ok) throw new Error('Yahoo HTTP ' + r.status)
    return { name: 'Yahoo', points: parseYahoo(await r.json()).points }
  }
  throw new Error('nieznane źródło ' + JSON.stringify(src))
}
const extra = {}
for (const ins of cfg.extra) {
  const prev = existing[slug(ins.id)]
  const from = prev?.points?.length ? iso(new Date(Date.now() - REFRESH * 864e5)) : start
  const got = [], used = []
  for (const src of ins.sources) {
    try { const r = await fromSource(src, from); got.push(r.points); used.push(r.name) } catch (e) { log(ins.id, String(e)) }
    await sleep(process.env.FEED_FAST ? 0 : 400)
  }
  extra[ins.id] = { id: ins.id, label: ins.label, kind: 'inne', currency: ins.currency, sources: used, points: mergeSeries(...got) }
}

// 3) Zapis: nowe dane mają pierwszeństwo, stare wypełniają resztę. --days dotyczy tylko pierwszego pobrania.
const index = []
for (const s of [...Object.values(gpw), ...Object.values(extra)]) {
  const prev = existing[slug(s.id)]
  // Historia rośnie: starych punktów nie obcinamy (potrzebne do wyceny portfela i benchmarku za dłuższe okresy).
  const points = mergeSeries(s.points, prev?.points)
  if (!points.length) continue
  const doc = { id: s.id, label: s.label, kind: s.kind, currency: s.currency, source: s.sources?.join(' → ') || 'GPW', updated: today, points: points.map(p => [p.date, p.value]) }
  await writeFile(`${OUT}/${slug(s.id)}.json`, JSON.stringify({ ...doc, points: undefined, p: doc.points }))
  index.push({ id: s.id, label: s.label, kind: s.kind, currency: s.currency, last: points.at(-1) })
}
for (const [k, prev] of Object.entries(existing)) if (!index.some(i => slug(i.id) === k)) index.push({ id: prev.id, label: prev.label, kind: prev.kind, currency: prev.currency, last: prev.points.at(-1) })
await writeFile(`${OUT}/index.json`, JSON.stringify({ updated: new Date().toISOString(), count: index.length, items: index.sort((a, b) => a.id.localeCompare(b.id)) }))
log(`Zapisano ${index.length} instrumentów do ${OUT}`)
if (gpwErr > gpwDays.length) process.exitCode = 1
