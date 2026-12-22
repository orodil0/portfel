/**
 * Krok 5: schemat mapowania do przekazania autorowi jako zgłoszenie na GitHubie.
 * Aplikacja niczego nie wysyła sama: buduje adres nowego zgłoszenia z wypełnionym tytułem i treścią, a użytkownik
 * wysyła je ze swojego konta po przeczytaniu. W treści są nazwy kolumn, przypisania, formaty oraz – o ile użytkownik
 * tego nie odznaczy – oznaczenia operacji z ich znaczeniem. Nigdy kwoty, daty, papiery, nazwa pliku, numer rachunku
 * ani inne wpisane stałe.
 */
import { TX_PL } from '../core/types'
import { cellText, DELIM_PL, type Column, type Table } from './read'
import { DATE_ORDER_PL } from './parse'
import { FIELD, FIELDS, typeValues, type Mapping } from './convert'

/** Nazwa kolumny bez danych, które mogły trafić do nagłówka przez wskazanie złego wiersza. */
export function anonHeader(name: string): string {
  let s = name.replace(/\s+/g, ' ').trim()
  if (!s) return '(bez nazwy)'
  if (!/[A-Za-zÀ-ž]/.test(s)) return '[wartość]'
  s = s.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[e-mail]').replace(/\d{4,}/g, d => '#'.repeat(Math.min(d.length, 6)))
  return s.length > 60 ? `${s.slice(0, 60)}…` : s
}

/** Rodzaj zawartości kolumny wywnioskowany z danych – bez żadnej wartości. */
export function columnKind(rows: unknown[][], header: number, j: number): 'pusta' | 'liczby' | 'daty' | 'tekst' | 'mieszana' {
  const vals = rows.slice(header + 1, header + 201).map(r => r?.[j]).filter(v => cellText(v) !== '')
  if (!vals.length) return 'pusta'
  const kind = (v: unknown) => v instanceof Date || /^\d{1,4}[.\-/]\d{1,2}[.\-/]\d{1,4}/.test(cellText(v)) ? 'daty'
    : typeof v === 'number' || /^[-+(]?[\d\s\u00a0.,']+\)?-?$/.test(cellText(v)) ? 'liczby' : 'tekst'
  const kinds = new Set(vals.map(kind))
  return kinds.size === 1 ? [...kinds][0] : 'mieszana'
}

export interface ShareOptions {
  /** Dołącz słownik „zapis typu operacji w pliku → typ w aplikacji”. To jedyne miejsce, gdzie pojawiają się słowa z wierszy danych, dlatego wymaga osobnej zgody. */
  typeDictionary?: boolean
  /** Wersja aplikacji (do odtworzenia). */
  build?: string
}
export interface SchemaReport { title: string; body: string }

const cellMd = (s: string) => s.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ')
/** Słowa typu operacji nadające się do słownika: krótkie, bez cyfr (żadnych numerów, kwot ani dat). */
const safeTypeWord = (s: string) => s.length <= 40 && !/\d|@/.test(s)

export function schemaReport(table: Table, rows: unknown[][], columns: Column[], m: Mapping, opt: ShareOptions = {}): SchemaReport {
  const name = (j: number) => anonHeader(columns.find(c => c.index === j)?.name ?? '')
  const out: string[] = []
  out.push('Schemat ręcznego mapowania pliku, którego aplikacja nie rozpoznała. Zawiera tylko nazwy kolumn, przypisania i formaty – bez wartości z pliku.', '')
  out.push('### Plik')
  out.push(`- rodzaj: ${table.kind}${table.kind === 'csv' ? `, separator: ${DELIM_PL[table.delimiter ?? ''] ?? 'inny'}, kodowanie: ${table.encoding ?? '?'}` : `, arkuszy: ${table.sheets.length}`}`)
  out.push(`- wiersz nagłówków: ${m.header + 1}`, `- układ daty: ${DATE_ORDER_PL[m.dateOrder]}`, `- separator dziesiętny: ${m.decimal === ',' ? 'przecinek' : 'kropka'}`,
    `- kwoty bez znaku (znak z typu operacji): ${m.unsigned ? 'tak' : 'nie'}`)
  if (opt.build) out.push(`- wersja aplikacji: ${opt.build}`)
  out.push('', '### Mapowanie', '| Dane aplikacji | Kolumna w pliku |', '|---|---|')
  for (const f of FIELDS) {
    const s = m.fields[f.key]
    if (!s) continue
    const target = 'col' in s ? cellMd(name(s.col)) : f.key === 'typ' ? `stała: ${s.value}` : '(stała wartość wpisana przez użytkownika)'
    out.push(`| ${FIELD[f.key].label} (\`${f.key}\`) | ${target} |`)
  }
  out.push('', '### Wszystkie kolumny pliku', '| Nr | Nazwa | Zawartość |', '|---|---|---|')
  for (const c of columns) out.push(`| ${c.index + 1} | ${cellMd(anonHeader(c.name))} | ${columnKind(rows, m.header, c.index)} |`)
  const t = m.fields.typ
  if (t && 'col' in t) {
    const values = typeValues(rows, m)
    out.push('', '### Typy operacji')
    if (opt.typeDictionary) {
      out.push('| Zapis w pliku | Typ w aplikacji |', '|---|---|')
      for (const v of values) { const c = m.types[v.key]; out.push(`| ${safeTypeWord(v.text) ? cellMd(v.text) : '[pominięto]'} | ${c === 'SKIP' ? 'pomijane' : c ? `${c} (${TX_PL[c]})` : '—'} |`) }
    } else {
      const used = [...new Set(values.map(v => m.types[v.key]).filter(Boolean))]
      out.push(`- różnych zapisów typu w pliku: ${values.length}`, `- przypisane typy aplikacji: ${used.map(c => c === 'SKIP' ? 'pomijane' : c).join(', ') || '—'}`)
    }
  }
  return { title: `[Mapowanie] Nowy układ pliku: ${table.kind}, ${columns.length} kolumn`, body: out.join('\n') + '\n' }
}

/** Repozytorium aplikacji wynika z adresu, pod którym działa (GitHub Pages: <konto>.github.io/<repo>/) – nie jest wpisane w kod. */
export function issuesBase(loc: { hostname: string; pathname: string }): string | null {
  const host = /^([a-z0-9-]+)\.github\.io$/i.exec(loc.hostname)
  const repo = loc.pathname.split('/').filter(Boolean)[0]
  return host && repo ? `https://github.com/${host[1]}/${repo}/issues/new` : null
}

/** Bezpieczna długość adresu – dłuższe GitHub odrzuca. */
export const MAX_URL = 7000
/** Adres nowego zgłoszenia z wypełnionym tytułem i treścią. Zbyt długa treść jest skracana od końca (lista kolumn), z adnotacją. */
export function issueUrl(base: string, r: SchemaReport): string {
  const make = (body: string) => `${base}?title=${encodeURIComponent(r.title)}&body=${encodeURIComponent(body)}`
  let body = r.body
  while (make(body).length > MAX_URL) {
    const lines = body.split('\n').filter(l => l !== '[treść skrócona – pełny schemat można wkleić ze schowka]')
    lines.splice(-Math.max(2, Math.ceil(lines.length / 10)))
    body = [...lines, '[treść skrócona – pełny schemat można wkleić ze schowka]'].join('\n')
    if (lines.length < 3) break
  }
  return make(body)
}
