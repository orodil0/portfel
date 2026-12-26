/**
 * #68 B: identyfikator wydzielonego waloru to symbol z pliku, znak „~” i wyróżnik (np. `ABC.DE~DE0000000002`).
 * Wydzielonym walorem jest tylko symbol z zapisanej decyzji: sam znak „~” może wystąpić w symbolu z pliku.
 * Ten plik nie ma zależności – korzystają z niego miejsca, które czytają coś z samego napisu symbolu (końcówka giełdy,
 * seria obligacji): dla wydzielonego waloru liczy się w nich symbol z pliku.
 */
export const PART_MARK = '~'
export const isPartId = (symbol: string | undefined | null): symbol is string => typeof symbol === 'string' && names.has(symbol)
/** Symbol z pliku: dla wydzielonego waloru część przed znakiem rozdziału, dla pozostałych symbol bez zmian. */
export const fileSymbol = (symbol: string) => (isPartId(symbol) ? symbol.slice(0, symbol.indexOf(PART_MARK)) : symbol)

/** Nazwy wydzielonych walorów – do wyświetlania (ustawiane przy budowie modelu, jak nazwy aktywów kwotowych). */
const names = new Map<string, string>()
export function setPaperNames(list: Iterable<readonly [string, string]>) { names.clear(); for (const [id, name] of list) names.set(id, name) }
/** To, co widzi użytkownik zamiast identyfikatora: symbol z pliku i nazwa waloru. */
export const paperLabel = (id: string) => { const name = names.get(id); return name && name !== fileSymbol(id) ? `${fileSymbol(id)} · ${name}` : fileSymbol(id) }
