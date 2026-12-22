/** Odczyt dowolnego pliku tabelarycznego (CSV / TXT / XLSX) do surowych wierszy – bez założeń o układzie. */

export interface TableSheet { name: string; rows: unknown[][] }
export interface Table {
  kind: 'csv' | 'xlsx'
  sheets: TableSheet[]
  /** Separator pól (tylko pliki tekstowe). */
  delimiter?: string
  /** Kodowanie, w którym udało się odczytać plik tekstowy. */
  encoding?: string
}

/** Czytnik arkuszy xlsx – wstrzykiwany, żeby logika modułu nie zależała od biblioteki. */
export type XlsxReader = (file: File) => Promise<{ sheet: string; data: unknown[][] }[]>

const DELIMS = [';', ',', '\t', '|']
export const DELIM_PL: Record<string, string> = { ';': 'średnik', ',': 'przecinek', '\t': 'tabulator', '|': 'kreska pionowa' }

/** Podział tekstu na wiersze i pola z obsługą cudzysłowów ("a;b", "" w środku, znak nowej linii w polu). */
export function splitCsv(text: string, d: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], cur = '', q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++ } else q = false }
      else cur += ch
    } else if (ch === '"' && cur === '') q = true
    else if (ch === d) { row.push(cur); cur = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cur); cur = ''; rows.push(row); row = []
    } else cur += ch
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row) }
  return rows
}

/** Separator, który daje najwięcej wierszy o tej samej (większej niż 1) liczbie pól. */
export function detectDelimiter(text: string): string {
  const head = text.split(/\r?\n/).filter(l => l.trim()).slice(0, 40).join('\n')
  let best = ';', bestScore = -1
  for (const d of DELIMS) {
    const widths = splitCsv(head, d).map(r => r.length)
    const freq = new Map<number, number>()
    for (const w of widths) if (w > 1) freq.set(w, (freq.get(w) ?? 0) + 1)
    let score = 0
    for (const [w, n] of freq) score = Math.max(score, n * Math.min(w, 12))
    if (score > bestScore) { bestScore = score; best = d }
  }
  return best
}

export function decodeText(buf: Uint8Array): { text: string; encoding: string } {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(buf), encoding: 'utf-16' }
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(buf), encoding: 'utf-16' }
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' } }
  catch { return { text: new TextDecoder('windows-1250').decode(buf), encoding: 'windows-1250' } }
}

export function tableFromText(text: string): Table {
  text = text.replace(/^\ufeff/, '')
  const delimiter = detectDelimiter(text)
  return { kind: 'csv', delimiter, sheets: [{ name: '', rows: splitCsv(text, delimiter) }] }
}

/** Rozszerzenia, które moduł potrafi odczytać. PDF i stare .xls wymagają zapisania jako CSV albo XLSX. */
export const canRead = (name: string) => /\.(csv|txt|tsv|xlsx)$/i.test(name)

export async function readTable(file: File, xlsx?: XlsxReader): Promise<Table> {
  const name = file.name.toLowerCase()
  if (name.endsWith('.xlsx')) {
    if (!xlsx) throw new Error('odczyt plików xlsx nie jest dostępny')
    const sheets = await xlsx(file)
    return { kind: 'xlsx', sheets: sheets.map(s => ({ name: s.sheet, rows: s.data })) }
  }
  if (!canRead(name)) throw new Error('ręczne mapowanie obsługuje pliki CSV, TXT i XLSX – zapisz plik w jednym z tych formatów')
  const { text, encoding } = decodeText(new Uint8Array(await file.arrayBuffer()))
  return { ...tableFromText(text), encoding }
}

const pad = (n: number) => String(n).padStart(2, '0')
/** Tekst komórki. Data z arkusza: RRRR-MM-DD GG:MM:SS (godzina z arkusza wprost). */
export function cellText(x: unknown): string {
  if (x === null || x === undefined) return ''
  if (x instanceof Date) {
    if (isNaN(x.getTime())) return ''
    const d = `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`
    return x.getUTCHours() || x.getUTCMinutes() || x.getUTCSeconds() ? `${d} ${pad(x.getUTCHours())}:${pad(x.getUTCMinutes())}:${pad(x.getUTCSeconds())}` : d
  }
  return String(x).trim()
}

const filled = (r: unknown[] | undefined) => (r ?? []).filter(c => cellText(c) !== '')
const looksText = (c: unknown) => typeof c === 'string' && /[^\d\s.,:;+\-/()%]/.test(c)

/** Propozycja wiersza nagłówków: pierwszy wiersz z co najmniej dwoma polami tekstowymi, pod którym jest wiersz o podobnej szerokości. */
export function guessHeaderRow(rows: unknown[][]): number {
  const n = Math.min(rows.length, 60)
  let best = 0, bestScore = -1
  for (let i = 0; i < n; i++) {
    const cells = filled(rows[i])
    if (cells.length < 2 || !cells.every(looksText)) continue
    const next = filled(rows[i + 1]).length
    const score = cells.length + (next >= cells.length - 1 && next > 0 ? cells.length : 0) + (new Set(cells.map(cellText)).size === cells.length ? 1 : 0)
    if (score > bestScore) { bestScore = score; best = i }
  }
  return best
}

export interface Column { index: number; name: string; /** Do dwóch przykładowych wartości – pokazywane tylko na ekranie użytkownika. */ samples: string[] }
const letter = (j: number) => (j >= 26 ? String.fromCharCode(64 + Math.floor(j / 26)) : '') + String.fromCharCode(65 + (j % 26))
export const columnLetter = letter

/** Kolumny wskazanego wiersza nagłówków (szerokość = najszerszy z nagłówka i pierwszych wierszy danych). */
export function columnsOf(rows: unknown[][], header: number): Column[] {
  const head = rows[header] ?? []
  const data = rows.slice(header + 1)
  const width = Math.max(head.length, ...data.slice(0, 50).map(r => r?.length ?? 0))
  const out: Column[] = []
  for (let j = 0; j < width; j++) {
    const samples: string[] = []
    for (const r of data) { const t = cellText(r?.[j]); if (t && !samples.includes(t)) samples.push(t); if (samples.length === 2) break }
    const name = cellText(head[j])
    if (!name && !samples.length) continue
    out.push({ index: j, name, samples })
  }
  return out
}
