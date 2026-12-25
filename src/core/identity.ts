/**
 * #68 wariant A: jeden skrót (symbol) może oznaczać dwa różne instrumenty. Tabela cen ma klucz „symbol”,
 * więc przy sprzecznych danych (różne ISIN albo różne waluty notowania w raportach) wspólna cena jest wstrzymana.
 * Pełna tożsamość aktywa i notowania (wariant B) przyjdzie z przebudową importu.
 */
import { AMOUNT_ASSET, costKey } from './reports'
import type { Price, Snapshot, Tx } from './types'

export interface SymbolConflict {
  symbol: string
  /** Różne ISIN spotkane pod tym symbolem (operacje i raporty). */
  isins: string[]
  /** Różne waluty ceny w raportach – używane, gdy ISIN nie rozstrzyga. */
  currencies: string[]
  /** Rachunki, na których ten symbol występuje. */
  accounts: string[]
  /** Rachunki, na których pod jednym symbolem są dwa różne ISIN – tam niepewne jest także rozliczenie partii. */
  mixedAccounts: string[]
}
/** Cena przypisana do jednego rachunku (wyjątek dla symbolu w konflikcie): klucz rachunek§symbol. */
export type AccountPrices = Record<string, { price: number; currency: string; asOf: string }>

const norm = (s: string | undefined) => (s ?? '').trim().toUpperCase()

/** `separated` – ISIN-y symboli, które użytkownik uznał za dwa różne papiery, choć bieżące dane pokazują najwyżej jeden. */
export function symbolConflicts(tx: Tx[], snapshots: Snapshot[], separated: Record<string, string[]> = {}): Map<string, SymbolConflict> {
  const seen = new Map<string, { isins: Map<string, Set<string>>; currencies: Set<string>; accounts: Set<string> }>()
  const at = (symbol: string) => { let e = seen.get(symbol); if (!e) seen.set(symbol, e = { isins: new Map(), currencies: new Set(), accounts: new Set() }); return e }
  const isin = (e: ReturnType<typeof at>, account: string, v: string | undefined) => { const i = norm(v); if (i) (e.isins.get(account) ?? e.isins.set(account, new Set()).get(account)!).add(i) }
  for (const t of tx) if (t.symbol && (t.type === 'BUY' || t.type === 'SELL')) { const e = at(t.symbol); e.accounts.add(t.account); isin(e, t.account, t.isin) }
  for (const s of snapshots) for (const p of s.positions) {
    if (p.category === AMOUNT_ASSET) continue // lokata, nieruchomość: kwota z raportu, bez tabeli cen
    const e = at(p.symbol); e.accounts.add(s.account); isin(e, s.account, p.isin)
    if (!p.noPrice && p.price !== null && norm(p.currency)) e.currencies.add(norm(p.currency))
  }
  const out = new Map<string, SymbolConflict>()
  for (const symbol of Object.keys(separated)) at(symbol)
  for (const [symbol, e] of seen) {
    const isins = [...new Set([...[...e.isins.values()].flatMap(x => [...x]), ...(Object.prototype.hasOwnProperty.call(separated, symbol) ? separated[symbol]! : [])])].sort()
    const currencies = [...e.currencies].sort()
    if (isins.length < 2 && currencies.length < 2) continue
    out.set(symbol, { symbol, isins, currencies: isins.length < 2 ? currencies : [], accounts: [...e.accounts].sort(),
      mixedAccounts: [...e.isins].filter(([, x]) => x.size > 1).map(([a]) => a).sort() })
  }
  return out
}

/** Czy rachunek może dostać własną cenę: tak, o ile sam nie miesza dwóch instrumentów pod jednym symbolem. */
export const canPin = (c: SymbolConflict, account: string) => !c.mixedAccounts.includes(account)

/**
 * Ceny do wyceny: symbol w konflikcie traci wspólną cenę; rachunek z własną ceną dostaje ją pod kluczem rachunek§symbol.
 * Własna cena działa tylko dla symbolu w konflikcie (po ustaniu konfliktu wraca wspólna) i tylko tam, gdzie wolno ją przypiąć.
 */
export function resolvePrices(prices: Price[], conflicts: Map<string, SymbolConflict>, pinned: AccountPrices = {}): Map<string, Price> {
  const out = new Map<string, Price>()
  for (const p of prices) if (!conflicts.has(p.symbol)) out.set(p.symbol, p)
  for (const c of conflicts.values()) for (const account of c.accounts) {
    const pin = pinned[costKey(account, c.symbol)]
    if (pin && canPin(c, account)) out.set(costKey(account, c.symbol), { symbol: c.symbol, price: pin.price, currency: pin.currency, asOf: pin.asOf, source: 'ręcznie' })
  }
  return out
}


/** #106: cena we wspólnej tabeli, która MOŻE być kwotą aktywa (lokaty, nieruchomości) zapisaną przez starszą wersję formularza. */
export interface SuspectPrice { symbol: string; price: number; currency: string; asOf: string
  /** Rachunek z aktywem kwotowym o tej samej kwocie, walucie i dniu – możliwe źródło. */ from: string
  /** Rachunki, na których ta cena wycenia papier liczony w sztukach. */ used: string[] }
/**
 * Dawny zapis stanu wpisywał kwotę aktywa do tabeli cen pod symbolem z nazwy. Jeśli ta sama cena (symbol, dzień, kwota) wycenia
 * dziś papier w sztukach na innym rachunku, pokazujemy ją do potwierdzenia albo poprawy. Niczego nie usuwamy automatycznie.
 */
export function amountPriceSuspects(prices: Price[], snapshots: Snapshot[], unitHolders: { account: string; symbol: string }[]): SuspectPrice[] {
  const out: SuspectPrice[] = []
  const bySymbol = new Map(prices.map(p => [p.symbol, p]))
  for (const top of snapshots) for (const s of [top, ...(top.previous ? [top.previous] : [])]) for (const pos of s.positions) {
    if (pos.category !== AMOUNT_ASSET || pos.noPrice) continue
    const p = bySymbol.get(pos.symbol)
    // zbieżność symbolu, dnia, kwoty I WALUTY to poszlaka, nie dowód – 5 000 PLN i 5 000 EUR to różne kwoty
    if (!p || p.source !== 'ręcznie' || p.asOf !== s.asOf || p.currency !== (pos.valueCurrency ?? 'PLN') || Math.abs(p.price - pos.value) > 0.005) continue
    const used = [...new Set(unitHolders.filter(h => h.symbol === pos.symbol && h.account !== s.account).map(h => h.account))].sort()
    if (used.length && !out.some(x => x.symbol === p.symbol)) out.push({ symbol: p.symbol, price: p.price, currency: p.currency, asOf: p.asOf, from: s.account, used })
  }
  return out
}
