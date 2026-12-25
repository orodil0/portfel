/** Jedna reguła poprawności operacji dla importu, formularza i kopii zapasowej (#51). */
import { TX_TYPES } from './types'

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Zwraca listę braków; pusta = operację wolno zapisać. Cena 0 jest dozwolona (przydział, wydzielenie). */
/** Podział akcji zmienia tylko liczbę sztuk. Kwota, cena albo prowizja w tym samym wierszu to sprzeczne dane (#107). */
/** Pola podziału, które nie powinny mieć wartości (#107): do pełnej listy przy wartości portfela i podglądu w formularzu. */
export const SPLIT_CASH_LABEL = { amount: 'kwota', price: 'cena', fee: 'prowizja' } as const
export function splitCashFields(x: Record<string, unknown>): { field: keyof typeof SPLIT_CASH_LABEL; label: string; value: number }[] {
  if (x.type !== 'SPLIT') return []
  return (['amount', 'price', 'fee'] as const).filter(k => fin(x[k]) && x[k] !== 0).map(k => ({ field: k, label: SPLIT_CASH_LABEL[k], value: x[k] as number }))
}
/** #267: oznaczenie dopisywane do zapisu, gdy użytkownik zmienia operację pochodzącą z importu. */
export const handMark = (t: { imports?: string[] }) => (t.imports?.length ? { handEdited: true as const } : {})
export const splitCash = (x: Record<string, unknown>) => x.type === 'SPLIT' && (['amount', 'price', 'fee'] as const).some(k => fin(x[k]) && x[k] !== 0)

/**
 * A01: znak kwoty wynika z typu operacji. Wypłata wpisana na plus była liczona jak wpłata (gotówka i wpłaty netto rosły zamiast maleć).
 * +1 = zwykle kwota dodatnia, −1 = ujemna. Wpłata i wypłata z przeciwnym znakiem to błąd; przy opłacie, podatku, dywidendzie
 * i odsetkach przeciwny znak jest dozwolony jako zwrot lub korekta. Przelew ma znak dowolny (kierunek).
 */
export const AMOUNT_SIGN: Partial<Record<string, 1 | -1>> = { DEPOSIT: 1, WITHDRAWAL: -1, FEE: -1, WHT: -1, INTEREST_TAX: -1, DIVIDEND: 1, INTEREST: 1 }
/** Typy, przy których przeciwny znak bywa prawdziwy (zwrot opłaty, korekta podatku, korekta dywidendy). */
export const FLIPPABLE = ['FEE', 'WHT', 'INTEREST_TAX', 'DIVIDEND', 'INTEREST']
const HARD_SIGN = ['DEPOSIT', 'WITHDRAWAL']
/** Wpisy z wyciągów brokera i bilans otwarcia mają znak z dokumentu źródłowego – kontrola nowych danych ich nie odrzuca. */
const STATEMENT_SOURCES = ['xtb', 'mbank', 'opening']
/** Błąd znaku albo null: tylko wpłata ≤ 0 i wypłata ≥ 0. */
export function signProblem(x: Record<string, unknown>): string | null {
  if (!HARD_SIGN.includes(x.type as string) || !fin(x.amount) || STATEMENT_SOURCES.includes(x.source as string)) return null
  if (x.type === 'DEPOSIT') return x.amount > 0 ? null : 'znak kwoty niezgodny z typem: wpłata musi mieć kwotę dodatnią'
  return x.amount < 0 ? null : 'znak kwoty niezgodny z typem: wypłata musi mieć kwotę ujemną (−4000 oznacza wypłatę 4000)'
}
/** Czy kwota ma znak przeciwny do zwykłego dla typu (zero i typy bez reguły – nie). */
export function oppositeSign(x: { type?: unknown; amount?: unknown }): boolean {
  const want = AMOUNT_SIGN[x.type as string]
  return !!want && fin(x.amount) && x.amount * want < 0
}
/**
 * Kwota wpisana w formularzu (zawsze dodatnia) → kwota ze znakiem typu. `flip` = „zwrot lub korekta” (tylko typy z FLIPPABLE).
 * Typy bez reguły (przelew) zostają bez zmian – kierunek przelewu wybiera się osobno.
 */
export function signedAmount(type: string, entered: number, flip = false): number {
  const want = AMOUNT_SIGN[type]
  if (!want) return entered
  return Math.abs(entered) * (FLIPPABLE.includes(type) && flip ? -want : want)
}
/** Klucz wpisu na liście potwierdzonych znaków (meta 'signOk'). */
export const signKey = (t: { extId?: string; id?: number }) => t.extId ?? `id${t.id}`
/**
 * Jednorazowa lista „Operacje o nietypowym znaku”: wpłaty i wypłaty z błędnym znakiem (każde źródło poza bilansem otwarcia)
 * oraz wpisy ręczne i z CSV z przeciwnym znakiem. Korekty z wyciągów brokera (np. zwrot podatku z XTB) nie trafiają na listę.
 */
export function signSuspects<T extends { id?: number; extId?: string; type?: unknown; amount?: unknown; source?: unknown }>(tx: T[], ok: string[] = []): T[] {
  const done = new Set(ok)
  return tx.filter(t => t.id !== undefined && !done.has(signKey(t)) && oppositeSign(t)
    && (HARD_SIGN.includes(t.type as string) ? t.source !== 'opening' : t.source === 'manual' || t.source === 'csv'))
}

/**
 * @param strict nowe dane (plik, formularz): sprzeczny podział jest odrzucany przed zapisem. Kopia zapasowa przechodzi bez tej reguły –
 *   własny eksport musi dać się odtworzyć; kwota przy podziale jest wtedy pomijana w wyliczeniach i pokazywana jako ostrzeżenie.
 */
export function txProblems(x: Record<string, unknown>, strict = true): string[] {
  const out: string[] = []
  if (typeof x.date !== 'string' || !Number.isFinite(Date.parse(x.date))) out.push('błędna data')
  if (x.handEdited !== undefined && x.handEdited !== true) out.push('błędne oznaczenie ręcznej zmiany')
  if (!TX_TYPES.includes(x.type as any)) out.push(`nieznany typ ${String(x.type)}`)
  else if (x.type === 'BUY' || x.type === 'SELL') {
    if (typeof x.symbol !== 'string' || !x.symbol.trim()) out.push('kupno/sprzedaż bez papieru')
    if (!fin(x.quantity) || x.quantity <= 0) out.push('kupno/sprzedaż bez ilości')
    if (!fin(x.price) || x.price < 0) out.push('kupno/sprzedaż bez ceny')
    if (x.fee !== undefined && x.fee !== null && (!fin(x.fee) || x.fee < 0)) out.push('błędna prowizja')
  } else if (x.type === 'SPLIT') {
    if (typeof x.symbol !== 'string' || !x.symbol.trim()) out.push('podział bez papieru')
    if (!fin(x.quantity) || x.quantity <= 0 || x.quantity === 1) out.push('podział bez przelicznika (ile nowych akcji za 1 starą)')
    if (strict && splitCash(x)) out.push('podział nie może mieć kwoty, ceny ani prowizji – zmienia tylko liczbę sztuk; gotówkę (np. wypłatę za ułamki) wpisz osobną operacją')
  } else if (!fin(x.amount)) out.push('brak kwoty')
  else if (strict) { const sp = signProblem(x); if (sp) out.push(sp) } // A01: kopia (strict = false) przechodzi bez zmian
  if (typeof x.currency !== 'string' || !x.currency) out.push('brak waluty')
  return out
}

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
    if (!Object.hasOwn(editOk, k)) out.push(`niedozwolone pole ${k}`)
    else if (!editOk[k](v)) out.push(`błędna wartość pola ${k}`)
  }
  return out
}
/** Korekta ograniczona do poprawnych pól – model nigdy nie nakłada wartości, która zepsułaby wyliczenie. */
export function safeEdit<T extends object>(e: T): Partial<T> {
  if (typeof e !== 'object' || e === null) return {}
  return Object.fromEntries(Object.entries(e).filter(([k, v]) => Object.hasOwn(editOk, k) && editOk[k]!(v))) as Partial<T>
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
