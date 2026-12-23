// Ceny mieszkań NBP (baza BaRN): średnie ceny transakcyjne m² na rynku wtórnym, kwartalnie, 16 miast wojewódzkich i Gdynia.
// Czyste funkcje: z arkusza „Rynek wtórny” do pliku data/nieruchomosci.json (format PriceIndex z src/core/property.ts).

const ROMAN = { I: 1, II: 2, III: 3, IV: 4 }
/** „III 2006” → „2006Q3”; inne napisy → null. */
export function quarterId(v) {
  const m = /^\s*(IV|III|II|I)\s+(\d{4})\s*$/.exec(String(v ?? ''))
  return m ? `${m[2]}Q${ROMAN[m[1]]}` : null
}
const text = v => (typeof v === 'string' ? v.trim() : '')
const cityName = v => text(v).replace(/\*+$/, '').trim()

/**
 * Wyciąga blok „Ceny transakcyjne” z arkusza (tablica wierszy). Blok zaczyna się kolumną „Kwartał” położoną pod nagłówkiem
 * „Ceny transakcyjne”; miasta to kolejne nagłówki do pierwszej pustej komórki albo średniej dla grupy miast („7 miast”).
 */
export function parseBarn(rows) {
  const head = rows.findIndex(r => text(r?.[0]) === 'Kwartał')
  if (head < 0) throw new Error('brak wiersza nagłówków „Kwartał”')
  let label = -1
  for (const r of rows.slice(0, head)) { const i = (r ?? []).findIndex(c => text(c) === 'Ceny transakcyjne'); if (i >= 0) label = i }
  if (label < 0) throw new Error('brak nagłówka „Ceny transakcyjne”')
  const h = rows[head]
  let start = -1
  h.forEach((c, i) => { if (text(c) === 'Kwartał' && i <= label + 1) start = i })
  if (start < 0) throw new Error('brak kolumny „Kwartał” dla cen transakcyjnych')
  const cols = []
  for (let i = start + 1; i < h.length; i++) {
    const name = cityName(h[i])
    if (!name || /miast/i.test(name)) break
    cols.push({ i, name })
  }
  if (!cols.length) throw new Error('brak miast w bloku cen transakcyjnych')
  const quarters = [], cities = Object.fromEntries(cols.map(c => [c.name, []]))
  for (const r of rows.slice(head + 1)) {
    const q = quarterId(r?.[start])
    if (!q) continue
    quarters.push(q)
    for (const c of cols) { const v = r[c.i]; cities[c.name].push(typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null) }
  }
  return { quarters, cities }
}

export const REQUIRED_CITIES = ['Gdańsk', 'Gdynia', 'Kraków', 'Łódź', 'Poznań', 'Warszawa', 'Wrocław']
/** Kontrola przed zapisem: plik, który jej nie przejdzie, nie zastępuje poprzedniego. Zwraca opisy problemów. */
export function barnProblems(d, previous = null) {
  const out = []
  if (d.quarters.length < 40) out.push(`za mało kwartałów (${d.quarters.length})`)
  if ([...d.quarters].sort().join() !== d.quarters.join() || new Set(d.quarters).size !== d.quarters.length) out.push('kwartały nie są rosnące albo się powtarzają')
  const names = Object.keys(d.cities)
  if (names.length < 15) out.push(`za mało miast (${names.length})`)
  for (const c of REQUIRED_CITIES) if (!d.cities[c]) out.push(`brak miasta ${c}`)
  for (const [c, xs] of Object.entries(d.cities)) {
    if (xs.length !== d.quarters.length) out.push(`${c}: długość serii inna niż liczba kwartałów`)
    if (xs.some(x => x !== null && (x < 500 || x > 100_000))) out.push(`${c}: cena poza zakresem 500–100 000 zł/m²`)
    if (xs.slice(-4).every(x => x === null)) out.push(`${c}: brak danych w ostatnich czterech kwartałach`)
  }
  if (previous?.quarters?.length && d.quarters[d.quarters.length - 1] < previous.quarters[previous.quarters.length - 1]) out.push('nowy plik kończy się wcześniej niż zapisany')
  return out
}
