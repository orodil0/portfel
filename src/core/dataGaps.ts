/**
 * 10: jedna lista braków danych dla pulpitu. Każdy rodzaj braku ma jeden komunikat (karty i wykresy biorą tekst stąd,
 * żeby ten sam brak nie był opisany w kilku miejscach różnymi słowami) oraz liczbę i kwotę, której dotyczy.
 */
export type GapKind = 'price' | 'cost' | 'fx' | 'quotes' | 'history' | 'pendingFlow' | 'loading'

export interface DataGap {
  kind: GapKind
  /** Ile pozycji, rachunków albo walorów dotyczy brak (0 = nie dotyczy liczenia). */
  count: number
  /** Kwota w zł, której dotyczy brak (koszt pozycji bez ceny, wartość rachunków bez historii wpłat); null = nieznana. */
  amount: number | null
  text: string
  /** Miejsce, w którym brak da się uzupełnić. */
  href?: string
  action?: string
}

export interface GapInput {
  /** Pozycje bez bieżącej ceny (perf.missingPrices) i ich koszt zakupu (perf.unpricedCost). */
  missingPrices: number
  unpricedCost: number
  /** Z nich pozycje z raportu bez kosztu: nie wchodzą ani do znanej wartości, ani do szacunku po koszcie. */
  missingNoCost: number
  /** Rachunki bez kosztu zakupu albo historii wpłat (perf.untrackedAccounts) i ich wartość (perf.untracked). */
  untrackedAccounts: number
  untracked: number
  /** Brak kursu waluty: opis z obliczeń (np. „USD 2026-12-01”); null = kursy są. */
  fx: string | null
  /** Są operacje na papierach, ale w wybranym okresie nie ma notowań: liczba walorów liczonych szacunkiem (0 przy braku serii w ogóle). */
  hasTx: boolean
  quotesMissing: boolean
  unquoted: number
  /** Widok ma rachunki znane z raportu brokera. */
  hasReports: boolean
  /** Rachunki z wpisanymi wpłatami, które czekają na nowszą wycenę (#93). */
  pendingFlows: number
  /** Notowania są w trakcie wczytywania. */
  loading: boolean
}

const ORDER: GapKind[] = ['price', 'cost', 'fx', 'quotes', 'history', 'pendingFlow', 'loading']
const accounts = (n: number) => `${n} ${n === 1 ? 'rachunek' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'rachunki' : 'rachunków'}`

/** Braki danych widoku w kolejności ważności: cena > koszt > kurs > notowania > brak operacji > wpłata czekająca > wczytywanie. */
export function dataGaps(i: GapInput): DataGap[] {
  const out: DataGap[] = []
  if (i.missingPrices > 0) out.push({ kind: 'price', count: i.missingPrices, amount: i.unpricedCost,
    text: `Brak bieżącej ceny: ${i.missingPrices} poz.${i.missingNoCost > 0 ? ` (${i.missingNoCost === i.missingPrices ? '' : `w tym ${i.missingNoCost}: `}brak ceny i kosztu)` : ''}`, href: '#brakujace-ceny', action: 'Uzupełnij ceny' })
  if (i.untrackedAccounts > 0 && i.untracked > 0) out.push({ kind: 'cost', count: i.untrackedAccounts, amount: i.untracked,
    text: `Brak kosztu zakupu albo historii wpłat: ${accounts(i.untrackedAccounts)}`, href: '#wplaty-bez-historii', action: 'Uzupełnij wpłaty' })
  if (i.fx) out.push({ kind: 'fx', count: 1, amount: null, text: `Brak kursu waluty: ${i.fx}` })
  if (i.hasTx && !i.loading && (i.quotesMissing || i.unquoted > 0)) out.push({ kind: 'quotes', count: i.unquoted, amount: null, text: 'Masz operacje, brakuje notowań za wybrany okres' })
  if (!i.hasTx && !i.hasReports) out.push({ kind: 'history', count: 0, amount: null, text: 'Brak operacji – nie da się policzyć wyniku ani odtworzyć wartości w czasie' })
  if (i.pendingFlows > 0) out.push({ kind: 'pendingFlow', count: i.pendingFlows, amount: null, text: `Wpisane wpłaty czekają na nowszą wycenę: ${accounts(i.pendingFlows)}`, href: '#wplaty-bez-historii', action: 'Wpłaty na rachunki bez historii' })
  if (i.loading && (i.hasTx || i.hasReports)) out.push({ kind: 'loading', count: 0, amount: null, text: 'Wczytuję notowania…' })
  return out.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
}

/** Tekst braku danego rodzaju albo undefined. */
export const gapText = (gaps: DataGap[], ...kinds: GapKind[]) => gaps.find(g => kinds.includes(g.kind))?.text

/** „bez 1 ceny”, „bez 3 cen” – dopisek sumy częściowej w pasku. */
export const withoutPrices = (n: number) => `bez ${n} ${n === 1 ? 'ceny' : 'cen'}`
