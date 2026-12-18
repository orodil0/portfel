import type { Account } from './types'

/**
 * Zalecenie 01: rachunek, na który trafi nowa operacja.
 * (1) rachunek z filtra listy transakcji, jeśli istnieje i nie jest w archiwum;
 * (2) jedyny aktywny rachunek, gdy jest tylko jeden;
 * (3) w pozostałych przypadkach brak wartości domyślnej – formularz prosi o wybór, bez „pierwszego z brzegu”.
 * Rachunek w archiwum nie przyjmuje nowych operacji, więc nigdy nie jest celem.
 */
export function defaultAccount({ filter, accounts }: { filter: string; accounts: Iterable<Account> }): string | undefined {
  const active = [...accounts].filter(a => !a.archived)
  if (filter && active.some(a => a.key === filter)) return filter
  return active.length === 1 ? active[0].key : undefined
}
