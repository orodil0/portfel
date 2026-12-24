const nf0 = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 0 })
const nf2 = new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
/**
 * Wspólne formaty liczb – reguły w docs/slownik-miar.md:
 * – zero ma zawsze postać „0,00 zł” i „0,00%”: wartość o module poniżej 0,005 jest zerowana przed formatowaniem (koniec „−0,00 zł”),
 * – minus to znak „−” (U+2212); plus tylko przy wyniku i zmianie (`pct`, `pp`, `zlSigned`), nigdy przy wartości i wpłatach (`zl`).
 */
const none = (v: number | null | undefined): v is null | undefined => v === null || v === undefined || !Number.isFinite(v)
/** Reguła zera: |v| < próg → 0 (bez znaku). */
export const zero = (v: number, eps = 0.005) => (Math.abs(v) < eps ? 0 : v)
const MINUS = '−'
/** Intl daje w zależności od środowiska „-” albo „−” – ujednolicamy do „−”. */
const fmt = (f: Intl.NumberFormat, v: number) => f.format(v).replace('-', MINUS)
export const zl = (v: number | null | undefined) => (none(v) ? '—' : `${fmt(nf2, zero(v))} zł`)
/** Kwota bez groszy – tylko tam, gdzie brakuje miejsca (np. małe kafle mapy). */
export const zl0 = (v: number | null | undefined) => (none(v) ? '—' : `${fmt(nf0, zero(v, 0.5))} zł`)
/** Kwota ze znakiem – dla wyniku i zmiany: „+1 402,59 zł”, „−41,64 zł”, „0,00 zł”. */
export const zlSigned = (v: number | null | undefined) => (none(v) ? '—' : `${zero(v) > 0 ? '+' : ''}${fmt(nf2, zero(v))} zł`)
export const n2 = (v: number | null | undefined) => (none(v) ? '—' : fmt(nf2, zero(v)))
/** Liczba do pliku CSV: jak `n2`, ale ze zwykłym minusem („-”), który arkusze kalkulacyjne czytają jako liczbę. */
export const n2csv = (v: number | null | undefined) => n2(v).replace(MINUS, '-')
export const qty = (v: number) => new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 6 }).format(v)
const signed2 = (v: number) => { const x = zero(v); return `${x > 0 ? '+' : x < 0 ? MINUS : ''}${Math.abs(x).toFixed(2).replace('.', ',')}` }
/** Procent ze znakiem: „+1,25%”, „−0,37%”, „0,00%”; brak wartości i wartość nieskończona (A16: dzielenie przez koszt 0) to „—”. */
export const pct = (v: number | null | undefined) => (none(v) ? '—' : `${signed2(v)}%`)
/** Różnica w punktach procentowych: „+1,25 p.p.”; `abs` – sama wielkość bez znaku (po słowach „lepiej o”, „gorzej o”). */
export const pp = (v: number | null | undefined, abs = false) => (none(v) ? '—' : `${abs ? Math.abs(zero(v)).toFixed(2).replace('.', ',') : signed2(v)} p.p.`)
/** Data do pokazania: DD.MM.RRRR (jak `dayPl`). Do plików i pól formularzy – `isoDate`. */
export const date = (s?: string | null) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : '—')
export const isoDate = (s?: string | null) => (s ? s.slice(0, 10) : '—')
/** Klasa koloru wyniku; wartość zerowana regułą zera nie ma koloru. */
export const sign = (v: number | null | undefined) => (v === null || v === undefined ? '' : v <= -0.005 ? 'neg' : v >= 0.005 ? 'pos' : '')

/** Kwota w walucie obcej, np. „12 345,67 USD”. */
export const inCcy = (v: number | null | undefined, ccy: string) => (none(v) ? '—' : `${fmt(nf2, zero(v))} ${ccy}`)
/** Kwota skrócona na osie i końce wykresów: „1,25 mln”, „45 tys.”, „900”. */
export const moneyShort = (v: number) => Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(2).replace('.', ',')} mln` : Math.abs(v) >= 1e4 ? `${Math.round(v / 1e3)} tys.` : `${Math.round(v)}`
