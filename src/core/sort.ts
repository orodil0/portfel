/** Sortowanie tabel: jedna reguła porównania dla wszystkich tabel. Czysta logika, bez Reacta. */
export type SortValue = string | number | null | undefined
export type SortDir = 'asc' | 'desc'
export interface SortState { key: string; dir: SortDir }

const empty = (v: SortValue) => v === null || v === undefined || v === '' || (typeof v === 'number' && isNaN(v))
const collator = new Intl.Collator('pl', { numeric: true, sensitivity: 'base' })

/** Liczby liczbowo, teksty po polsku (z liczbami w tekście: „seria 2” przed „seria 10”). Brak wartości zawsze na końcu – w obu kierunkach. */
export function compareValues(a: SortValue, b: SortValue, dir: SortDir = 'asc'): number {
  const ea = empty(a), eb = empty(b)
  if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1
  const c = typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b))
  return dir === 'asc' ? c : -c
}

/** Sortowanie stabilne: wiersze o równej wartości zachowują dotychczasową kolejność. Bez stanu sortowania – kolejność wyjściowa. */
export function sortRows<T>(rows: readonly T[], get: ((row: T) => SortValue) | undefined, dir: SortDir = 'asc'): T[] {
  if (!get) return [...rows]
  return rows.map((row, i) => ({ row, i, v: get(row) })).sort((x, y) => compareValues(x.v, y.v, dir) || x.i - y.i).map(x => x.row)
}

/** Kolejne kliknięcia nagłówka: pierwszy kierunek (liczby malejąco, teksty rosnąco), odwrotny, powrót do kolejności wyjściowej. */
export function nextSort(state: SortState | null, key: string, numeric: boolean): SortState | null {
  const first: SortDir = numeric ? 'desc' : 'asc'
  if (!state || state.key !== key) return { key, dir: first }
  return state.dir === first ? { key, dir: first === 'asc' ? 'desc' : 'asc' } : null
}
