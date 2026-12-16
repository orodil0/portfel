/** Dopasowanie kolumn w arkuszach brokerów, gdy układ różni się od znanego (inne nagłówki, kolejność,
 *  język, przesunięty wiersz nagłówka). Najpierw próba automatyczna; gdy czegoś brakuje albo dopasowanie
 *  jest niepewne, aplikacja pyta użytkownika i zapamiętuje jego wybór jako dodatkowe nazwy nagłówków. */

export type Rows = unknown[][]
export type SheetData = { sheet: string; data: Rows }

export interface FieldDef {
  key: string
  /** Co to za dane – pokazywane użytkownikowi przy ręcznym wskazaniu kolumny. */
  label: string
  hint?: string
  required: boolean
  /** Znane nazwy nagłówka (po normalizacji: małe litery, bez polskich znaków i interpunkcji). */
  syn: string[]
}

export interface RoleDef {
  key: string
  label: string
  required: boolean
  /** Znane nazwy arkusza. */
  sheetSyn: string[]
  fields: FieldDef[]
}

/** Zapamiętane wybory użytkownika: klucz `format.rola.pole` → nagłówki; `format.rola.#sheet` → nazwy arkuszy. */
export type Aliases = Record<string, string[]>

export interface SheetLayout { sheet: string; header: number; cols: Record<string, number> }

export interface RoleMatch {
  layout: SheetLayout
  /** Pola wymagane bez dopasowania. */
  missing: string[]
  /** Pola dopasowane z wątpliwością (podobna nazwa albo kilka pasujących kolumn). */
  unsure: string[]
  score: number
}

export const norm = (x: unknown) => String(x ?? '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9/#%]+/g, ' ').trim()
const words = (s: string) => ` ${s} `

/** Dopasowanie jednego wiersza nagłówka. Najpierw dokładne nazwy (zapamiętane, potem znane), potem podobne. */
export function matchHeader(row: unknown[], fields: FieldDef[], aliases: Aliases, prefix: string) {
  const h = (row ?? []).map(norm)
  const cols: Record<string, number> = {}, unsure: string[] = []
  const used = new Set<number>()
  let score = 0
  const names = (f: FieldDef) => [...(aliases[`${prefix}.${f.key}`] ?? []).map(norm), ...f.syn]
  // 1. dokładne nazwy
  for (const f of fields) {
    for (const s of names(f)) {
      const at = /^#\d+$/.test(s) ? [Number(s.slice(1))] : h.flatMap((x, j) => x === s ? [j] : [])
      const free = at.filter(j => !used.has(j))
      if (!free.length) continue
      cols[f.key] = free[0]; used.add(free[0]); score += 2
      if (free.length > 1) unsure.push(f.key)
      break
    }
  }
  // 2. nazwy podobne (np. „Kwota [PLN]”, „Amount PLN”) – zawsze do potwierdzenia
  for (const f of fields) {
    if (f.key in cols) continue
    const cand = h.flatMap((x, j) => x && !used.has(j) && names(f).some(s => !s.startsWith('#') && s.length > 2 && words(x).includes(words(s))) ? [j] : [])
    if (!cand.length) continue
    cols[f.key] = cand[0]; used.add(cand[0]); score += 1; unsure.push(f.key)
  }
  const missing = fields.filter(f => f.required && !(f.key in cols)).map(f => f.key)
  return { cols, unsure, missing, score }
}

/** Najlepszy arkusz i wiersz nagłówka dla danej roli (np. „operacje gotówkowe”). */
export function findRole(sheets: SheetData[], role: RoleDef, aliases: Aliases, format: string, skip: string[] = []): RoleMatch | null {
  const prefix = `${format}.${role.key}`
  const sheetNames = [...(aliases[`${prefix}.#sheet`] ?? []).map(norm), ...role.sheetSyn]
  const byName = sheets.filter(s => !skip.includes(s.sheet) && sheetNames.includes(norm(s.sheet)))
  const pool = byName.length ? byName : sheets.filter(s => !skip.includes(s.sheet))
  let best: RoleMatch | null = null
  for (const s of pool) {
    for (let i = 0; i < Math.min(s.data.length, 60); i++) {
      const m = matchHeader(s.data[i], role.fields, aliases, prefix)
      const found = role.fields.filter(f => f.required).length - m.missing.length
      if (found < 2) continue
      if (!best || m.score > best.score) best = { layout: { sheet: s.sheet, header: i, cols: m.cols }, missing: m.missing, unsure: m.unsure, score: m.score }
    }
  }
  return best
}

/** Po udanym imporcie z ręcznym wskazaniem: nagłówki wybranych kolumn stają się znanymi nazwami. */
export function learnAliases(aliases: Aliases, format: string, role: RoleDef, sheets: SheetData[], l: SheetLayout): Aliases {
  const out: Aliases = { ...aliases }
  const add = (k: string, v: string) => { if (v && !(out[k] ?? []).includes(v)) out[k] = [...(out[k] ?? []), v] }
  const prefix = `${format}.${role.key}`
  add(`${prefix}.#sheet`, norm(l.sheet))
  const head = sheets.find(s => s.sheet === l.sheet)?.data[l.header] ?? []
  for (const [k, j] of Object.entries(l.cols)) {
    const f = role.fields.find(x => x.key === k)
    const name = norm(head[j])
    if (f && !f.syn.includes(name)) add(`${prefix}.${k}`, name || `#${j}`)
  }
  return out
}

/** Tekst komórki do podglądu (daty jako RRRR-MM-DD GG:MM). */
export const cellText = (x: unknown) => x instanceof Date ? x.toISOString().slice(0, 16).replace('T', ' ') : x === null || x === undefined ? '' : String(x).trim()

/** Liczba z komórki: liczba albo tekst „1 234,56” / „-12.5”. */
export function toNum(x: unknown): number {
  if (typeof x === 'number') return x
  const s = String(x ?? '').replace(/[\s ]/g, '').replace(/[^\d,.\-+]/g, '')
  if (!s) return 0
  const t = s.includes(',') && s.includes('.') ? (s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')) : s.replace(',', '.')
  const n = Number(t)
  return isFinite(n) ? n : NaN
}

/** Data z komórki: Date, „2026-12-14 16:51:19”, „14.12.2026 16:51” (czas UTC jak w eksportach XTB). */
export function toDate(x: unknown): Date | null {
  if (x instanceof Date) return isNaN(x.getTime()) ? null : x
  const s = String(x ?? '').trim()
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?/.exec(s)
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), Math.round(Number(`0.${m[7] ?? 0}`) * 1000)))
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s)
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)))
  return null
}
