/**
 * Przeniesienie aktywa wycenianego kwotą (#106 B) z ręcznego stanu rachunku inwestycyjnego do nieruchomości (tabela `wealth`).
 * Zmiana usuwa pozycję ze stanu rachunku dokładnie tak, jak usunięcie wiersza w formularzu „Ręczny stan rachunku”
 * (dotychczasowy stan zostaje jako poprzedni – do przywrócenia), a kwotę zapisuje jako wycenę ręczną nieruchomości.
 * Przenosimy tylko pozycje, przy których nie trzeba niczego zgadywać; pozostałe są pokazywane z powodem pominięcia.
 */
import { isAssetId } from './assetId'
import type { Property } from './property'
import type { Snapshot, Tx } from './types'
import { round2 } from './wealthCommon'

const AMOUNT = 'Aktywo (kwota)'
const key = (account: string, symbol: string) => `${account}§${symbol}`

export interface MovableAsset {
  account: string; symbol: string; name: string
  /** Kwota ze stanu rachunku (zł); null = pozycja bez wyceny. */
  value: number | null
  /** Dzień stanu rachunku. */
  asOf: string
  /** Koszt i dzień zakupu zapisane przy pozycji – podpowiedź do formularza. */
  cost: number | null
  bought: string | null
  /** Powód, dla którego pozycji nie da się przenieść bez zgadywania. */
  skip?: string
}
export interface AssetMoveMeta { reportCosts?: Record<string, number>; reportDates?: Record<string, string> }

/** Aktywa wyceniane kwotą w bieżących stanach rachunków – z podpowiedziami i powodem pominięcia. */
export function movableAssets(snapshots: Snapshot[], tx: Pick<Tx, 'account' | 'symbol'>[], meta: AssetMoveMeta = {}): MovableAsset[] {
  const out: MovableAsset[] = []
  for (const s of snapshots) for (const p of s.positions) {
    if (p.category !== AMOUNT) continue
    const skip = !s.manual ? 'stan pochodzi z raportu brokera – kolejny import przywróciłby pozycję'
      : !isAssetId(p.symbol) ? 'najpierw nadaj aktywu własny identyfikator (karta „Aktywa wyceniane kwotą”)'
      : s.positions.filter(x => x.symbol === p.symbol).length > 1 ? 'pod tym identyfikatorem jest więcej niż jedna pozycja'
      : p.valueCurrency !== 'PLN' ? `kwota jest w ${p.valueCurrency}, a nieruchomości są prowadzone w złotych`
      : tx.some(t => t.account === s.account && t.symbol === p.symbol) ? 'pod tym aktywem są operacje albo bilans otwarcia – rachunek liczy je z historii, więc usunięcie ze stanu nie wystarczy'
      : undefined
    const cost = meta.reportCosts?.[key(s.account, p.symbol)] ?? p.cost
    const bought = meta.reportDates?.[key(s.account, p.symbol)] ?? null
    out.push({ account: s.account, symbol: p.symbol, name: p.name || 'Aktywo wyceniane kwotą', value: p.noPrice ? null : p.value, asOf: s.asOf.slice(0, 10), cost: cost ?? null,
      bought: bought && /^\d{4}-\d{2}-\d{2}/.test(bought) ? bought.slice(0, 10) : null, ...(skip ? { skip } : {}) })
  }
  return out
}

/** Stan rachunku bez pozycji; dotychczasowy stan (bez własnego poprzednika) zostaje jako poprzedni – jak po zapisie formularza. */
export function withoutAsset(s: Snapshot, symbol: string): Snapshot {
  return { ...s, positions: s.positions.filter(p => !(p.symbol === symbol && p.category === AMOUNT)), previous: { ...s, previous: undefined } }
}

/**
 * Wycena ręczna z kwoty na rachunku: kwota to wartość części użytkownika, a wyceny nieruchomości dotyczą całości,
 * więc przy udziale poniżej 100% jest przeliczana na całą nieruchomość. Brak wyceny albo stan sprzed zakupu – bez wpisu.
 */
export function valuationFromAsset(a: Pick<MovableAsset, 'value' | 'asOf'>, d: Pick<Property, 'bought' | 'share'>): Property['valuations'] {
  if (a.value === null || !(a.value > 0) || a.asOf < d.bought || !(d.share > 0)) return []
  return [{ date: a.asOf, amount: round2(a.value * 100 / d.share) }]
}
