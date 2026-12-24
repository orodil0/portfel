/** Zapis majątku poza rachunkami (tabela `wealth`). Każdy zapis przechodzi tę samą kontrolę co wiersz z kopii zapasowej. */
import { db, type PortfelDB } from './db'
import { wealthProblems, withBalance, withoutBalance, type Balance, type Saving, type WealthItem } from './core/wealth'
import type { Loan } from './core/loans'
import type { Property } from './core/property'
import { movableAssets, valuationFromAsset, withoutAsset, type AssetMoveMeta } from './core/assetMove'

const newId = () => globalThis.crypto?.randomUUID?.() ?? `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

function checked<T extends WealthItem>(w: T): T {
  const problems = wealthProblems(w)
  if (problems.length) throw new Error(problems.join('; '))
  return w
}
/** Porządkuje pola formularza: przycięte napisy, puste pola opcjonalne znikają, termin tylko przy lokacie. */
function clean(s: Saving): Saving {
  const out: Saving = { id: s.id, kind: 'saving', type: s.type, name: s.name.trim(), currency: s.currency, balances: s.balances }
  if (s.bank?.trim()) out.bank = s.bank.trim()
  if (s.rate !== undefined) out.rate = s.rate
  if (s.type === 'lokata' && s.until) out.until = s.until
  return out
}

export type SavingDraft = Omit<Saving, 'id' | 'kind' | 'balances'> & { balance: Balance }
/** Nowy wpis oszczędności z pierwszym saldem. */
export async function addSaving(d: SavingDraft, target: PortfelDB = db): Promise<Saving> {
  const { balance, ...rest } = d
  const s = checked(clean({ ...rest, id: newId(), kind: 'saving', balances: [balance] }))
  await target.wealth.add(s)
  return s
}
/** Zmiana opisu wpisu (nazwa, bank, rodzaj, oprocentowanie, termin). Historia sald i waluta zostają. */
export async function updateSaving(id: string, patch: Partial<Omit<Saving, 'id' | 'kind' | 'balances' | 'currency'>>, target: PortfelDB = db) {
  await target.transaction('rw', target.wealth, async () => {
    const cur = await target.wealth.get(id)
    if (!cur || cur.kind !== 'saving') throw new Error('Wpis nie istnieje.')
    await target.wealth.put(checked(clean({ ...cur, ...patch })))
  })
}
/** Nowe saldo z datą; wpis z tego samego dnia jest zastępowany. */
export async function setBalance(id: string, b: Balance, target: PortfelDB = db) {
  await target.transaction('rw', target.wealth, async () => {
    const cur = await target.wealth.get(id)
    if (!cur || cur.kind !== 'saving') throw new Error('Wpis nie istnieje.')
    await target.wealth.put(checked(withBalance(cur, b)))
  })
}
/** Usuwa jeden wpis salda; ostatniego salda nie da się usunąć (wtedy usuwa się cały wpis). */
export async function removeBalance(id: string, date: string, target: PortfelDB = db) {
  await target.transaction('rw', target.wealth, async () => {
    const cur = await target.wealth.get(id)
    if (!cur || cur.kind !== 'saving') return
    const next = withoutBalance(cur, date)
    if (!next.balances.length) throw new Error('To jedyne saldo wpisu. Zamiast tego usuń cały wpis.')
    await target.wealth.put(checked(next))
  })
}
export const deleteWealth = (id: string, target: PortfelDB = db) => target.wealth.delete(id)

export type LoanDraft = Omit<Loan, 'id' | 'kind' | 'overpayments' | 'balances'>
/** Nowe zobowiązanie. Nadpłaty i salda ręczne dopisuje się potem. */
export async function addLoan(d: LoanDraft, target: PortfelDB = db): Promise<Loan> {
  const l = checked<Loan>({ ...d, name: d.name.trim(), id: newId(), kind: 'loan', overpayments: [], balances: [] })
  await target.wealth.add(l)
  return l
}
/** Zmiana zobowiązania jedną funkcją (opis, stopy, nadpłaty, salda) – wynik przechodzi kontrolę przed zapisem. */
export async function changeLoan(id: string, change: (l: Loan) => Loan, target: PortfelDB = db) {
  await target.transaction('rw', target.wealth, async () => {
    const cur = await target.wealth.get(id)
    if (!cur || cur.kind !== 'loan') throw new Error('Wpis nie istnieje.')
    await target.wealth.put(checked({ ...change(cur), id, kind: 'loan' as const }))
  })
}

export type PropertyDraft = Omit<Property, 'id' | 'kind' | 'valuations' | 'rent'>
/** Nowa nieruchomość. Wyceny ręczne i najem dopisuje się potem. */
export async function addProperty(d: PropertyDraft, target: PortfelDB = db): Promise<Property> {
  const p = checked<Property>({ ...d, name: d.name.trim(), id: newId(), kind: 'property', valuations: [], rent: [] })
  await target.wealth.add(p)
  return p
}
export async function changeProperty(id: string, change: (p: Property) => Property, target: PortfelDB = db) {
  await target.transaction('rw', target.wealth, async () => {
    const cur = await target.wealth.get(id)
    if (!cur || cur.kind !== 'property') throw new Error('Wpis nie istnieje.')
    await target.wealth.put(checked({ ...change(cur), id, kind: 'property' as const }))
  })
}
/** Usuwa nieruchomość i zdejmuje ją jako zabezpieczenie z kredytów (kredyty zostają). */
export async function deleteProperty(id: string, target: PortfelDB = db) {
  await target.transaction('rw', target.wealth, async () => {
    for (const w of await target.wealth.toArray()) if (w.kind === 'loan' && w.collateral === id) { const { collateral: _c, ...rest } = w; await target.wealth.put(rest) }
    await target.wealth.delete(id)
  })
}

/**
 * Przenosi aktywo wyceniane kwotą z ręcznego stanu rachunku do nieruchomości – jedna transakcja: nowy wpis w `wealth`
 * i stan rachunku bez tej pozycji (dotychczasowy zostaje jako poprzedni). Warunki sprawdzane są ponownie na danych z chwili zapisu;
 * gdy pozycja zniknęła, zmieniła kwotę albo doszły pod nią operacje, nic nie jest zapisywane.
 * `expected` to kwota pokazana użytkownikowi w podglądzie.
 */
export async function moveAssetToProperty(account: string, symbol: string, expected: number | null, d: PropertyDraft, target: PortfelDB = db): Promise<Property> {
  return target.transaction('rw', target.wealth, target.snapshots, target.tx, target.meta, async () => {
    const snap = await target.snapshots.get(account)
    if (!snap || snap.account !== account) throw new Error('Stan rachunku zmienił się – przerwano bez zmian.')
    const meta: AssetMoveMeta = { reportCosts: (await target.meta.get('reportCosts'))?.value as AssetMoveMeta['reportCosts'], reportDates: (await target.meta.get('reportDates'))?.value as AssetMoveMeta['reportDates'] }
    const a = movableAssets([snap], await target.tx.where('account').equals(account).toArray(), meta).find(x => x.symbol === symbol)
    if (!a) throw new Error('Tej pozycji nie ma już w stanie rachunku – przerwano bez zmian.')
    if (a.skip) throw new Error(`Nie można przenieść: ${a.skip}.`)
    if (a.value !== expected) throw new Error('Kwota pozycji zmieniła się od pokazania podglądu – przerwano bez zmian. Sprawdź podgląd ponownie.')
    const p = checked<Property>({ ...d, name: d.name.trim(), id: newId(), kind: 'property', valuations: valuationFromAsset(a, d), rent: [] })
    await target.wealth.add(p)
    await target.snapshots.put(withoutAsset(snap, symbol))
    return p
  })
}
