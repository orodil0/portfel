/** Jedna reguła poprawności operacji dla importu, formularza i kopii zapasowej (#51). */
import { TX_TYPES } from './types'

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Zwraca listę braków; pusta = operację wolno zapisać. Cena 0 jest dozwolona (przydział, wydzielenie). */
/** Podział akcji zmienia tylko liczbę sztuk. Kwota, cena albo prowizja w tym samym wierszu to sprzeczne dane (#107). */
export const splitCash = (x: Record<string, unknown>) => x.type === 'SPLIT' && (['amount', 'price', 'fee'] as const).some(k => fin(x[k]) && x[k] !== 0)

/**
 * @param strict nowe dane (plik, formularz): sprzeczny podział jest odrzucany przed zapisem. Kopia zapasowa przechodzi bez tej reguły –
 *   własny eksport musi dać się odtworzyć; kwota przy podziale jest wtedy pomijana w wyliczeniach i pokazywana jako ostrzeżenie.
 */
export function txProblems(x: Record<string, unknown>, strict = true): string[] {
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
    if (strict && splitCash(x)) out.push('podział nie może mieć kwoty, ceny ani prowizji – zmienia tylko liczbę sztuk; gotówkę (np. wypłatę za ułamki) wpisz osobną operacją')
  } else if (!fin(x.amount)) out.push('brak kwoty')
  if (typeof x.currency !== 'string' || !x.currency) out.push('brak waluty')
  return out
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
