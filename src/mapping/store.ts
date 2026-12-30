/** Zapamiętane mapowania (w tabeli `meta`, także w kopii zapasowej): kolejny plik o tych samych nagłówkach otwiera się z gotowym wyborem. */
import { getMeta, updateMeta } from '../db'
import { norm } from '../core/parsers/columns'
import type { Column } from './read'
import type { Mapping } from './convert'

export const MAPPINGS_KEY = 'manualMappings'
/** Najwyżej tyle zapamiętanych układów – najstarsze wypadają. */
const LIMIT = 30
interface Saved { at: string; mapping: Mapping }
type Store = Record<string, Saved>

/** Odcisk układu: znormalizowane nazwy kolumn w kolejności z pliku. */
export const layoutKey = (columns: Column[]) => columns.map(c => `${c.index}:${norm(c.name)}`).join('|')

export async function loadMapping(columns: Column[]): Promise<Mapping | null> {
  const s = await getMeta<Store>(MAPPINGS_KEY, {})
  return s[layoutKey(columns)]?.mapping ?? null
}

export async function saveMapping(columns: Column[], mapping: Mapping, at = new Date().toISOString()) {
  await updateMeta<Store>(MAPPINGS_KEY, {}, cur => Object.fromEntries(Object.entries({ ...cur, [layoutKey(columns)]: { at, mapping } })
    .sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, LIMIT)))
}
