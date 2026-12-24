import { useState, type InputHTMLAttributes } from 'react'

/**
 * Pole liczbowe ustawienia z JEDNYM zapisem (#229): podczas pisania zmienia się tylko tekst roboczy, a ustawienie zapisuje się
 * po wyjściu z pola albo po Enter. Wartość spoza zakresu niczego nie zmienia – pole wraca do zapisanej wartości i zgłasza,
 * co zostaje. Zapis przy każdej cyfrze zostawiał wartości pośrednie (150 → 15, 75 → 7).
 */
export function CommitNumber({ value, valid, onCommit, onReject, allowEmpty = false, shown = String, ...rest }: {
  /** Zapisana wartość w jednostkach pola (np. procenty); undefined = brak. */
  value: number | undefined
  valid: (v: number) => boolean
  /** Zatwierdzona wartość; null = pole wyczyszczone (tylko przy `allowEmpty`). */
  onCommit: (v: number | null) => void
  /** Komunikat po odrzuceniu (null czyści poprzedni). `kept` – wartość, która zostaje, już sformatowana. */
  onReject: (msg: { typed: string; kept: string } | null) => void
  allowEmpty?: boolean
  /** Jak pokazać wartość, która zostaje, w komunikacie. */
  shown?: (v: number) => string
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'onKeyDown' | 'type'>) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const typed = draft.trim()
    setDraft(null)
    if (typed === '') { if (allowEmpty) { onReject(null); if (value !== undefined) onCommit(null) } return }
    const v = Number(typed.replace(',', '.'))
    if (!Number.isFinite(v) || !valid(v)) return onReject({ typed, kept: value === undefined ? 'brak wartości' : shown(value) })
    onReject(null)
    if (v !== value) onCommit(v)
  }
  return <input type="number" {...rest} value={draft ?? (value === undefined ? '' : value)}
    onChange={e => setDraft(e.target.value)} onBlur={commit}
    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit() } else if (e.key === 'Escape') setDraft(null) }} />
}
