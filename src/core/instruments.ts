/**
 * Spis walorów (etap 5): jaki ISIN, rynek i walutę notowania miał symbol w plikach – także po sprzedaży pozycji i po tym,
 * jak nowszy raport przestaje je podawać. Czysta logika, bez bazy. Spis niczego nie wybiera i nie nadpisuje: sprzeczne
 * wartości stoją obok siebie. Nazwy plików i numery rachunków do niego nie trafiają.
 */
import type { Snapshot, Tx } from './types'
import { bookTx } from './bookDay'

export const INSTRUMENTS_KEY = 'instruments'

export type FactField = 'isin' | 'exchange' | 'currency'
export type FactSource = 'operacja' | 'raport'
export interface Observation { symbol: string; field: FactField; value: string; broker: string; from: FactSource; day: string }
/** `imports` – importy z dziennika, które zawierały ten fakt; puste tylko dla faktów odczytanych wprost z zapisanych danych. */
export interface Fact extends Omit<Observation, 'symbol'> { imports: string[] }
export type Instruments = Record<string, Fact[]>

const FIELDS: FactField[] = ['isin', 'exchange', 'currency']
const SOURCES: FactSource[] = ['operacja', 'raport']
const DAY = /^\d{4}-\d{2}-\d{2}$/
/** Sprawdzana jest tylko budowa: 2 litery kraju, 9 znaków, cyfra kontrolna. */
export const validIsin = (v: string) => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(v)

const clean = (field: FactField, v: string | undefined) => {
  const s = (v ?? '').trim()
  if (field === 'exchange') return s
  const u = s.toUpperCase()
  return (field === 'isin' ? validIsin(u) : /^[A-Z]{3}$/.test(u)) ? u : ''
}
/** Kolejność i tożsamość faktu: wartość i źródło (dom, rodzaj, dzień). */
const idOf = (f: Omit<Fact, 'imports'>) => [f.field, f.value, f.broker, f.from, f.day].join('\u0000')
const byId = (a: Fact, b: Fact) => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0)

function observe(out: Map<string, Observation>, symbol: string | undefined, field: FactField, raw: string | undefined, broker: string, from: FactSource, day: string) {
  const value = clean(field, raw)
  // symbol będący samym ISIN-em (dywidenda bez nazwy papieru) nic nie mówi o walorze
  if (!symbol || !value || value === symbol || !broker || !DAY.test(day)) return
  const key = [symbol, field, value, broker, from].join('\u0000')
  // z jednego pliku zostaje po jednym fakcie na źródło, z najpóźniejszym dniem
  const cur = out.get(key)
  if (!cur || cur.day < day) out.set(key, { symbol, field, value, broker, from, day })
}

/**
 * Fakty, które podaje jeden plik. Z operacji tylko ISIN – waluta operacji to waluta rozliczenia, nie notowania. Waluta
 * z raportu liczy się, gdy pozycja ma ISIN albo rynek, albo jej waluta różni się od waluty wartości: raport, który nie
 * robi żadnej z tych rzeczy, może podawać po prostu walutę rachunku (XTB).
 */
export function observations(rows: { broker: string; tx: Pick<Tx, 'symbol' | 'isin' | 'date' | 'source'> }[], snapshot?: Snapshot): Observation[] {
  const out = new Map<string, Observation>()
  // dzień operacji według tej samej reguły co w modelu (#52): mBank i CSV zapisują chwilę UTC, XTB godzinę z pliku wprost
  for (const { broker, tx } of rows) observe(out, tx.symbol, 'isin', tx.isin, broker, 'operacja', bookTx([tx as Tx])[0]!.date.slice(0, 10))
  if (snapshot) for (const p of snapshot.positions) {
    const day = snapshot.asOf.slice(0, 10)
    // ISIN przeniesiony z innego raportu nie jest faktem z tego raportu
    const isin = p.isinCarried ? undefined : p.isin
    observe(out, p.symbol, 'isin', isin, snapshot.broker, 'raport', day)
    observe(out, p.symbol, 'exchange', p.exchange, snapshot.broker, 'raport', day)
    if (isin || p.exchange || p.currency !== p.valueCurrency) observe(out, p.symbol, 'currency', p.currency, snapshot.broker, 'raport', day)
  }
  return [...out.values()]
}

const factsOf = (reg: Instruments, symbol: string): Fact[] => (Object.prototype.hasOwnProperty.call(reg, symbol) ? reg[symbol]! : [])
const find = (list: Fact[], o: Observation) => list.find(f => idOf(f) === idOf(o))

/** Czy któregoś z faktów jeszcze nie ma w spisie. */
export const bringsNew = (reg: Instruments, obs: Observation[]) => obs.some(o => !find(factsOf(reg, o.symbol), o))

/** Zapis niezależny od kolejności importów: symbole, fakty i identyfikatory są posortowane. */
const sorted = (m: Map<string, Fact[]>): Instruments => Object.fromEntries([...m].filter(([, l]) => l.length).sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([s, l]) => [s, l.map(f => ({ ...f, imports: [...f.imports].sort() })).sort(byId)]))

export function confirm(reg: Instruments, obs: Observation[], id: string): Instruments {
  const m = new Map(Object.entries(reg).map(([s, l]) => [s, [...l]]))
  for (const o of obs) {
    const list = m.get(o.symbol) ?? []
    m.set(o.symbol, list)
    const { symbol: _s, ...fact } = o
    const i = list.findIndex(f => idOf(f) === idOf(o))
    if (i < 0) list.push({ ...fact, imports: [id] })
    else if (!list[i]!.imports.includes(id)) list[i] = { ...list[i]!, imports: [...list[i]!.imports, id] }
  }
  return sorted(m)
}

/** Zostawia potwierdzenia wskazanych importów; fakt bez potwierdzeń znika. */
export function keepImports(reg: Instruments, keep: (id: string) => boolean): Instruments {
  return sorted(new Map(Object.entries(reg).map(([s, l]) => [s, l.map(f => ({ ...f, imports: f.imports.filter(keep) })).filter(f => f.imports.length)])))
}

/** Co zmieni cofnięcie importu: fakty z jego potwierdzeniem i ile z nich przez to zniknie. */
export function confirmedBy(reg: Instruments, id: string): { keys: string[]; gone: number } {
  const mine = Object.entries(reg).flatMap(([s, l]) => l.filter(f => f.imports.includes(id)).map(f => ({ key: `${s}\u0000${idOf(f)}`, only: f.imports.length === 1 })))
  return { keys: mine.map(x => x.key), gone: mine.filter(x => x.only).length }
}

/** Odczyt: spis oraz to, co wynika z zapisanych operacji i raportów (starszych danych nie przepisujemy). */
export function instrumentFacts(reg: Instruments, tx: Tx[], snapshots: Snapshot[]): Instruments {
  const m = new Map(Object.entries(reg).map(([s, l]) => [s, [...l]]))
  const seen = [
    ...observations(tx.map(t => ({ broker: t.account.split('|')[0]!, tx: t }))),
    ...snapshots.flatMap(s => observations([], s)),
  ]
  for (const o of seen) {
    const list = m.get(o.symbol) ?? []
    m.set(o.symbol, list)
    const { symbol: _s, ...fact } = o
    if (!find(list, o)) list.push({ ...fact, imports: [] })
  }
  return sorted(m)
}

/** Kontrola spisu w kopii zapasowej. */
export function validInstruments(v: unknown): v is Instruments {
  const str = (x: unknown) => typeof x === 'string' && x.length > 0
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(l => Array.isArray(l) && l.every((f: Fact) => !!f && typeof f === 'object'
    && FIELDS.includes(f.field) && SOURCES.includes(f.from) && str(f.value) && (f.field !== 'isin' || validIsin(f.value)) && str(f.broker) && typeof f.day === 'string' && DAY.test(f.day)
    && Array.isArray(f.imports) && f.imports.length > 0 && f.imports.every(str)))
}
