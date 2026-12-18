/** Jedna reguła poprawności operacji dla importu, formularza i kopii zapasowej (#51). */
import { TX_TYPES } from './types'

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Zwraca listę braków; pusta = operację wolno zapisać. Cena 0 jest dozwolona (przydział, wydzielenie). */
export function txProblems(x: Record<string, unknown>): string[] {
  const out: string[] = []
  if (typeof x.date !== 'string' || !Number.isFinite(Date.parse(x.date))) out.push('błędna data')
  if (!TX_TYPES.includes(x.type as any)) out.push(`nieznany typ ${String(x.type)}`)
  else if (x.type === 'BUY' || x.type === 'SELL') {
    if (typeof x.symbol !== 'string' || !x.symbol.trim()) out.push('kupno/sprzedaż bez papieru')
    if (!fin(x.quantity) || x.quantity <= 0) out.push('kupno/sprzedaż bez ilości')
    if (!fin(x.price) || x.price < 0) out.push('kupno/sprzedaż bez ceny')
    if (x.fee !== undefined && x.fee !== null && (!fin(x.fee) || x.fee < 0)) out.push('błędna prowizja')
  } else if (x.type === 'SPLIT') {
    if (typeof x.symbol !== 'string' || !x.symbol.trim()) out.push('podział bez papieru')
    if (!fin(x.quantity) || x.quantity <= 0 || x.quantity === 1) out.push('podział bez przelicznika (ile nowych akcji za 1 starą)')
  } else if (!fin(x.amount)) out.push('brak kwoty')
  if (typeof x.currency !== 'string' || !x.currency) out.push('brak waluty')
  return out
}

/** Pola, które wolno zmienić korektą wpisu z importu (meta 'txEdits'). */
export const EDIT_FIELDS = ['date', 'quantity', 'price', 'fee', 'amount', 'note'] as const
const editOk: Record<string, (v: unknown) => boolean> = {
  date: v => typeof v === 'string' && Number.isFinite(Date.parse(v)),
  quantity: fin, price: fin, fee: fin, amount: fin,
  note: v => typeof v === 'string',
}
/** Braki w jednej korekcie: pole spoza listy albo zła wartość (np. data null zatrzymałaby przeliczenie, #20). Pusta lista = poprawna. */
export function editProblems(e: unknown): string[] {
  if (typeof e !== 'object' || e === null || Array.isArray(e)) return ['korekta nie jest obiektem']
  const out: string[] = []
  for (const [k, v] of Object.entries(e)) {
    if (!editOk[k]) out.push(`niedozwolone pole ${k}`)
    else if (!editOk[k](v)) out.push(`błędna wartość pola ${k}`)
  }
  return out
}
/** Korekta ograniczona do poprawnych pól – model nigdy nie nakłada wartości, która zepsułaby wyliczenie. */
export function safeEdit<T extends object>(e: T): Partial<T> {
  if (typeof e !== 'object' || e === null) return {}
  return Object.fromEntries(Object.entries(e).filter(([k, v]) => editOk[k]?.(v))) as Partial<T>
}

/** ISO (UTC) → wartość pola datetime-local w strefie urządzenia. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
/**
 * Wartość pola datetime-local → ISO. Gdy użytkownik nie zmienił czasu, zostaje oryginalny znacznik co do milisekundy (#52):
 * zapis bez zmian nie przesuwa operacji ani nie zmienia roku rozliczenia.
 */
export function fromLocalInput(value: string, original?: string): string {
  if (original && toLocalInput(original) === value) return original
  const d = new Date(value)
  if (isNaN(d.getTime())) throw new Error('Podaj poprawną datę operacji.')
  return d.toISOString()
}
