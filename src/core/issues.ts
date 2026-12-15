import type { ImportProblem } from './types'

/** Papier jest w raporcie, a historia nie zna żadnej operacji na nim: najpewniej wydzielenie (spin-off) lub przydział.
 *  Proponujemy nowe aktywo z ceną nabycia 0 na dzień raportu – do ręcznej akceptacji. */
export function spinOffProposal(symbol: string, quantity: number, asOf: string, currency: string): ImportProblem['proposal'] {
  return { label: 'Dodaj jako nowe aktywo z ceną nabycia 0', type: 'BUY', date: asOf, symbol, name: symbol, quantity, price: 0, fee: 0, amount: 0, currency, source: 'manual',
    note: 'wydzielenie / przydział – cena nabycia 0 (do weryfikacji: data i ewentualny podział kosztu ze spółki macierzystej)' }
}


/** Wiersz, którego parser nie rozpoznał: z tego, co udało się odczytać (data, papier, kwota), składamy propozycję operacji.
 *  Typ jest zgadywany (papier + wydatek = kupno, papier + wpływ = sprzedaż, bez papieru: wpływ = wpłata, wydatek = opłata),
 *  ilość i cenę uzupełnia użytkownik. Nic nie jest zapisywane bez jego akceptacji. */
export function rowProposal(p: ImportProblem, file: string): ImportProblem['proposal'] {
  if (p.proposal || p.level !== 'error' || (!p.date && p.amount === undefined)) return p.proposal
  const a = p.amount ?? 0
  const type = p.symbol ? (a <= 0 ? 'BUY' : 'SELL') : (a >= 0 ? 'DEPOSIT' : 'FEE')
  return { label: 'Przejrzyj propozycję z wiersza', type, date: p.date ? (p.date.length === 10 ? `${p.date}T12:00:00.000Z` : p.date) : new Date().toISOString(), symbol: p.symbol, name: p.symbol,
    quantity: 0, price: 0, fee: 0, amount: p.symbol ? 0 : a, currency: p.currency ?? 'PLN', source: 'manual',
    note: `z nierozpoznanego wiersza (${file}, ${p.where}) – sprawdź typ${p.symbol ? `, uzupełnij ilość i cenę (kwota w pliku: ${a})` : ' i kwotę'}` }
}
