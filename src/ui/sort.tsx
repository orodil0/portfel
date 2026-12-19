/** Sortowanie tabel po kliknięciu nagłówka kolumny – jeden mechanizm dla wszystkich tabel z danymi. */
import { useState, type ReactNode } from 'react'
import { nextSort, sortRows, type SortState, type SortValue } from '../core/sort'

export type SortCols<T> = Record<string, (row: T) => SortValue>

/**
 * @param cols wartość kolumny dla wiersza (liczba albo tekst) – po niej sortujemy, niezależnie od tego, jak komórka jest sformatowana.
 * Zwraca posortowane wiersze i `th(klucz, etykieta, klasa)` – nagłówek z przyciskiem i stanem dla czytników ekranu.
 */
export function useSort<T>(rows: readonly T[] | undefined | null, cols: SortCols<T>, initial: SortState | null = null) {
  const [state, setState] = useState<SortState | null>(initial)
  const list = rows ?? []
  const get = state ? cols[state.key] : undefined
  const sorted = sortRows(list, get, state?.dir) // tabele mają najwyżej kilkaset wierszy – sortowanie przy rysowaniu jest tańsze niż pilnowanie zależności
  const th = (key: string, label: ReactNode, className = '', title?: string) => {
    const on = state?.key === key
    const numeric = list.some(r => typeof cols[key]?.(r) === 'number')
    return (
      <th key={key} className={className} title={title} aria-sort={on ? (state!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button type="button" className={'sort' + (on ? ' on' : '')} onClick={() => setState(s => nextSort(s, key, numeric))}>{label}<span aria-hidden="true">{on ? (state!.dir === 'asc' ? ' ▲' : ' ▼') : ''}</span></button>
      </th>)
  }
  return { rows: sorted, th, state }
}
