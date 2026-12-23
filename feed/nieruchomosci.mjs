#!/usr/bin/env node
// Pobiera kwartalne ceny mieszkań NBP (BaRN) i zapisuje public/data/nieruchomosci.json. Uruchamiany przez GitHub Actions.
// Użycie: node feed/nieruchomosci.mjs [--out public/data/nieruchomosci.json] [--file lokalny.xlsx]
import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import readXlsx from 'read-excel-file/node'
import { parseBarn, barnProblems } from './barn.mjs'

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const OUT = arg('--out', 'public/data/nieruchomosci.json'), FILE = arg('--file', '')
const URL_XLSX = 'https://static.nbp.pl/dane/rynek-nieruchomosci/ceny_mieszkan.xlsx'
const SHEET = 'Rynek wtórny'
const output = async (k, v) => { if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `${k}=${v}\n`) }

let buf
if (FILE) buf = await readFile(FILE)
else {
  const r = await fetch(URL_XLSX, { headers: { 'User-Agent': 'Mozilla/5.0 (portfel-feed)' } })
  if (!r.ok) { console.error(`NBP: HTTP ${r.status}`); await output('ready', 'false'); process.exit(1) }
  buf = Buffer.from(await r.arrayBuffer())
}
const sheets = await readXlsx(buf)
const sheet = sheets.find(s => s.sheet.trim() === SHEET)
if (!sheet) { console.error(`NBP: brak arkusza „${SHEET}” (są: ${sheets.map(s => s.sheet).join(', ')})`); await output('ready', 'false'); process.exit(1) }
const data = parseBarn(sheet.data)
const previous = await readFile(OUT, 'utf8').then(JSON.parse).catch(() => null)
const problems = barnProblems(data, previous)
if (problems.length) { console.error(`NBP: plik odrzucony – ${problems.join('; ')}`); await output('ready', 'false'); process.exit(1) }

const same = previous && JSON.stringify([previous.quarters, previous.cities]) === JSON.stringify([data.quarters, data.cities])
if (same) console.log(`Bez zmian: ostatni kwartał ${data.quarters.at(-1)}`)
else {
  const file = { source: 'NBP, baza cen nieruchomości mieszkaniowych BaRN – rynek wtórny, ceny transakcyjne, zł/m²', updated: new Date().toISOString().slice(0, 10), ...data }
  await mkdir(dirname(OUT), { recursive: true })
  await writeFile(OUT, JSON.stringify(file))
  console.log(`Zapisano ${OUT}: ${data.quarters[0]}–${data.quarters.at(-1)}, miast: ${Object.keys(data.cities).length}`)
}
await output('ready', 'true')
