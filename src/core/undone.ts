/**
 * #71: zapis „rachunek z pliku → rachunki, z których cofnięto dopisanie” (meta 'importUndone', w kopii).
 * Kolejny import tego pliku pyta o zbieżne wpisy, które na tych rachunkach zostały.
 *
 * Starszy zapis trzymał JEDEN dawny cel (napis) i każde kolejne cofnięcie go nadpisywało – wcześniejszych celów nie da się
 * z niego odtworzyć. Dlatego źródło ze starszym zapisem jest porównywane ze WSZYSTKIMI rachunkami (`wide`), także po kolejnych
 * cofnięciach i decyzjach: decyzje zapadają dla pojedynczych wierszy, więc wiersz wczytany dopiero późniejszym plikiem
 * nadal jest sprawdzany. Nowy zapis pamięta wszystkie cele i porównuje tylko z nimi.
 */
export interface UndoneEntry { to: string[]; wide?: boolean }
export type UndoneMap = Record<string, string | UndoneEntry>

const isEntry = (v: unknown): v is UndoneEntry => !!v && typeof v === 'object' && Array.isArray((v as UndoneEntry).to) && (v as UndoneEntry).to.every(x => typeof x === 'string')
  && ((v as UndoneEntry).wide === undefined || typeof (v as UndoneEntry).wide === 'boolean')
/** Poprawny zapis w kopii: starszy (napis) albo nowy (lista celów). */
export const validUndone = (v: unknown) => typeof v === 'string' || isEntry(v)
/** Zapis w jednej postaci; starszy (napis) to jeden znany cel i szerokie porównanie. */
export const undoneOf = (v: unknown): UndoneEntry | undefined => typeof v === 'string' ? { to: [v], wide: true } : isEntry(v) ? { to: [...new Set(v.to)], ...(v.wide ? { wide: true } : {}) } : undefined
/** Zapis po cofnięciu dopisania do `to`: cel dochodzi do listy, szerokie porównanie starszych danych zostaje. */
export const undoneAfter = (prev: unknown, to: string): UndoneEntry => { const p = undoneOf(prev); return { to: [...new Set([...(p?.to ?? []), to])], ...(p?.wide ? { wide: true } : {}) } }
