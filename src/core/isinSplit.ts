/**
 * #68 wariant B, etap 1: PODGLĄD rozdziału symbolu, pod którym są dwa różne ISIN. Niczego nie zapisuje i nie zmienia historii.
 *
 * Pokazuje, jak zakupy, sprzedaże i ceny rozeszłyby się między instrumenty (ISIN), z których partii schodzi dziś każda sprzedaż
 * na rachunku mieszającym oba instrumenty (wspólna kolejka rachunek + symbol) i z których schodziłaby po rozdziale (kolejka rachunek + ISIN),
 * oraz operacje, których nie da się przypisać bez decyzji użytkownika (brak ISIN na rachunku z dwoma instrumentami).
 * Zapis rozdziału to osobny etap i osobna decyzja.
 */
import { AMOUNT_ASSET, costKey } from './reports'
import { LOT_EPS, txOrder } from './lots'
import type { AccountPrices, SymbolConflict } from './identity'
import type { Price, Snapshot, Tx } from './types'

export interface SplitOp { id?: number; account: string; date: string; type: Tx['type']; quantity: number; price: number; currency: string; source: Tx['source']; isin?: string
  /** ISIN przyjęty z rachunku (operacja bez ISIN na rachunku, który pod tym symbolem zna tylko jeden instrument). */ inferred?: boolean }
export interface SplitHolding { account: string; /** Sztuki z operacji przypisanych do instrumentu. */ quantity: number
  /** Sztuki tego ISIN w ręcznym stanie albo raporcie rachunku, jeśli tam występuje. */ reported?: number }
export interface SplitInstrument { isin: string; names: string[]; ops: SplitOp[]; buys: number; sells: number; holdings: SplitHolding[]
  /** Ceny, które da się przypisać bez zgadywania: cena wpisana dla rachunku znającego tylko ten instrument. */ prices: { account: string; price: number; currency: string; asOf: string }[] }
export interface LotUse { /** ISIN partii; pusty = partia z operacji bez ISIN. */ isin: string; date: string; quantity: number; unitCost: number; currency: string }
export interface SaleShift { op: SplitOp
  /** Dziś: wspólna kolejka rachunek + symbol. */ now: LotUse[]; nowMissing: number
  /** Po rozdziale: kolejka rachunek + ISIN sprzedaży. */ after: LotUse[]; afterMissing: number
  /** Koszt zdjętych partii w walucie operacji; null, gdy partie są w różnych walutach. */ costNow: number | null; costAfter: number | null
  /** Sprzedaż schodzi dziś z partii innego instrumentu albo po rozdziale miałaby inny koszt lub brak pokrycia. */ changed: boolean
  /** Na rachunku są operacje nieprzypisane – wynik po rozdziale zależy od ich rozstrzygnięcia. */ uncertain: boolean }
export interface SplitPreview { symbol: string; instruments: SplitInstrument[]
  /** Operacje bez ISIN na rachunku z dwoma instrumentami – do rozstrzygnięcia przez użytkownika. */ unresolved: SplitOp[]
  sales: SaleShift[]; mixedAccounts: string[]
  /** Jedna cena we wspólnej tabeli: nie wystarcza do wyceny obu instrumentów i nie wiadomo, do którego należy. */ commonPrice?: Price
  /** Ceny wpisane dla rachunku, którego nie da się przypisać jednemu instrumentowi. */ unassignedPrices: { account: string; price: number; currency: string; asOf: string }[] }

const norm = (s: string | undefined) => (s ?? '').trim().toUpperCase()
const TRADE = new Set<Tx['type']>(['BUY', 'SELL', 'SPLIT'])
const toOp = (t: Tx, isin: string, inferred: boolean): SplitOp => ({ ...(t.id === undefined ? {} : { id: t.id }), account: t.account, date: t.date, type: t.type, quantity: t.quantity, price: t.price, currency: t.currency,
  source: t.source, ...(isin ? { isin } : {}), ...(inferred ? { inferred: true } : {}) })

interface QLot extends LotUse { left: number }
function take(q: QLot[], quantity: number): { used: LotUse[]; missing: number } {
  let need = quantity
  const used: LotUse[] = []
  while (need > LOT_EPS && q.length) {
    const lot = q[0], n = Math.min(need, lot.left)
    used.push({ isin: lot.isin, date: lot.date, quantity: n, unitCost: lot.unitCost, currency: lot.currency })
    lot.left -= n; need -= n
    if (lot.left <= LOT_EPS) q.shift()
  }
  return { used, missing: need > LOT_EPS ? need : 0 }
}
const cost = (used: LotUse[], currency: string) => (used.every(u => u.currency === currency) ? used.reduce((s, u) => s + u.quantity * u.unitCost, 0) : null)
const split = (q: QLot[], ratio: number) => { if (ratio > 0 && Number.isFinite(ratio)) for (const l of q) { l.left *= ratio; l.quantity *= ratio; l.unitCost /= ratio } }

/** Podgląd dla wszystkich symboli z co najmniej dwoma ISIN. Czysta funkcja – tylko czyta dane. */
export function isinSplitPreview(tx: Tx[], snapshots: Snapshot[], conflicts: Map<string, SymbolConflict>, prices: Price[] = [], pinned: AccountPrices = {}): SplitPreview[] {
  const out: SplitPreview[] = []
  for (const c of conflicts.values()) {
    if (c.isins.length < 2) continue
    const ops = tx.filter(t => t.symbol === c.symbol && TRADE.has(t.type)).sort(txOrder)
    const pos = snapshots.flatMap(s => s.positions.filter(p => p.symbol === c.symbol && p.category !== AMOUNT_ASSET).map(p => ({ account: s.account, isin: norm(p.isin), quantity: p.quantity, name: p.name })))
    // ISIN znane na rachunku: z operacji i ze stanu
    const known = new Map<string, Set<string>>()
    const note = (account: string, isin: string) => { if (isin) (known.get(account) ?? known.set(account, new Set()).get(account)!).add(isin) }
    for (const t of ops) note(t.account, norm(t.isin))
    for (const p of pos) note(p.account, p.isin)
    const only = (account: string) => { const k = known.get(account); return k?.size === 1 ? [...k][0] : '' }

    const inst = new Map<string, SplitInstrument>(c.isins.map(isin => [isin, { isin, names: [], ops: [], buys: 0, sells: 0, holdings: [], prices: [] }]))
    const unresolved: SplitOp[] = [], sales: SaleShift[] = []
    const qty = new Map<string, number>() // rachunek§ISIN → sztuki z operacji
    const shared = new Map<string, QLot[]>(), own = new Map<string, QLot[]>() // kolejki: rachunek / rachunek§ISIN
    const queue = (m: Map<string, QLot[]>, k: string) => m.get(k) ?? m.set(k, []).get(k)!
    const pending = new Set<string>() // rachunki z operacjami do rozstrzygnięcia
    for (const t of ops) if (!norm(t.isin) && !only(t.account)) pending.add(t.account)

    for (const t of ops) {
      const given = norm(t.isin), isin = given || only(t.account), mixed = c.mixedAccounts.includes(t.account)
      const op = toOp(t, isin, !given && !!isin)
      const i = isin ? inst.get(isin) : undefined
      if (i) {
        i.ops.push(op)
        if (t.name && t.name !== c.symbol && !i.names.includes(t.name)) i.names.push(t.name)
        const k = t.account + '§' + isin, q = qty.get(k) ?? 0
        if (t.type === 'BUY') { i.buys += t.quantity; qty.set(k, q + t.quantity) }
        else if (t.type === 'SELL') { i.sells += t.quantity; qty.set(k, q - t.quantity) }
        else if (t.quantity > 0) qty.set(k, q * t.quantity)
      } else unresolved.push(op)

      // kolejki partii – tylko rachunki mieszające dwa instrumenty (gdzie indziej wspólna kolejka i tak ma jeden instrument)
      if (!mixed) continue
      const all = queue(shared, t.account), mine = isin ? queue(own, t.account + '§' + isin) : undefined
      if (t.type === 'BUY') {
        const unitCost = t.quantity > 0 ? (t.quantity * t.price + t.fee) / t.quantity : 0
        const lot = () => ({ isin, date: t.date, quantity: t.quantity, left: t.quantity, unitCost, currency: t.currency })
        all.push(lot()); mine?.push(lot())
      } else if (t.type === 'SPLIT') {
        // dziś podział mnoży wszystkie partie pod symbolem; po rozdziale – tylko partie swojego instrumentu
        split(all, t.quantity); if (mine) split(mine, t.quantity)
      } else {
        const a = take(all, t.quantity), b = mine ? take(mine, t.quantity) : { used: [], missing: t.quantity }
        const costNow = cost(a.used, t.currency), costAfter = mine ? cost(b.used, t.currency) : null
        const foreign = a.used.some(u => u.isin !== isin)
        sales.push({ op, now: a.used, nowMissing: a.missing, after: b.used, afterMissing: b.missing, costNow, costAfter,
          changed: foreign || Math.abs(a.missing - b.missing) > LOT_EPS || costNow === null || costAfter === null || Math.abs(costNow - costAfter) > 0.005,
          uncertain: pending.has(t.account) || !isin })
      }
    }

    for (const [k, q] of qty) { const [account, isin] = k.split('§'); inst.get(isin)?.holdings.push({ account, quantity: q }) }
    for (const p of pos) {
      const i = inst.get(p.isin)
      if (!i) continue
      if (p.name && p.name !== c.symbol && !i.names.includes(p.name)) i.names.push(p.name)
      const h = i.holdings.find(x => x.account === p.account)
      if (h) h.reported = (h.reported ?? 0) + p.quantity; else i.holdings.push({ account: p.account, quantity: 0, reported: p.quantity })
    }
    const unassignedPrices: SplitPreview['unassignedPrices'] = []
    for (const account of c.accounts) {
      const pin = pinned[costKey(account, c.symbol)]
      if (!pin) continue
      const row = { account, price: pin.price, currency: pin.currency, asOf: pin.asOf }
      const i = inst.get(only(account))
      if (i) i.prices.push(row); else unassignedPrices.push(row)
    }
    for (const i of inst.values()) i.holdings.sort((a, b) => a.account.localeCompare(b.account))
    const commonPrice = prices.find(p => p.symbol === c.symbol)
    out.push({ symbol: c.symbol, instruments: [...inst.values()], unresolved, sales, mixedAccounts: c.mixedAccounts, ...(commonPrice ? { commonPrice } : {}), unassignedPrices })
  }
  return out.sort((a, b) => a.symbol.localeCompare(b.symbol))
}
