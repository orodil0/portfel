import type { ImportProblem } from './types'

/** Papier jest w raporcie, a historia nie zna żadnej operacji na nim: najpewniej wydzielenie (spin-off) lub przydział.
 *  Proponujemy nowe aktywo z ceną nabycia 0 na dzień raportu – do ręcznej akceptacji. */
export function spinOffProposal(symbol: string, quantity: number, asOf: string, currency: string): ImportProblem['proposal'] {
  return { label: 'Dodaj jako nowe aktywo z ceną nabycia 0', type: 'BUY', date: asOf, symbol, name: symbol, quantity, price: 0, fee: 0, amount: 0, currency, source: 'manual',
    note: 'wydzielenie / przydział – cena nabycia 0 (do weryfikacji: data i ewentualny podział kosztu ze spółki macierzystej)' }
}

