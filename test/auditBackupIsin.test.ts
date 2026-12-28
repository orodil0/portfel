/** #68: podgląd przywracania kopii ostrzega o dwóch ISIN pod jednym symbolem. Dane fikcyjne. */
import { expect, it } from 'vitest'
import { checkBackup } from '../src/core/backup'

const A = 'DE0000000001', B = 'DE0000000002'
const buy = (id: number, isin: string) => ({ id, account: 'X|1', date: `2026-03-0${id}T12:00:00.000Z`, type: 'BUY', symbol: 'ABC', isin, name: 'ABC', quantity: 1, price: 10, currency: 'PLN', fee: 0, amount: 0, source: 'csv' })
const pos = (isin: string) => ({ symbol: 'ABC', isin, name: 'ABC', quantity: 1, price: 10, currency: 'PLN', value: 10, valueCurrency: 'PLN', cost: 10 })
const file = (tx: unknown[], snapshots: unknown[] = [], extra: object = {}, version = 2) =>
  ({ app: 'portfel', version, accounts: [{ key: 'X|1', broker: 'X', number: '1', label: 'X', wrapper: 'Zwykły' }], tx, snapshots, prices: [], losses: [], issues: [], ...(version === 2 ? { settings: {} } : {}), ...extra })
const report = (...isins: string[]) => ({ account: 'X|1', broker: 'X', number: '1', asOf: '2026-03-09T12:00:00.000Z', positions: isins.map(pos) })
const warnings = (f: object) => checkBackup(f).warnings
const split = { symbolSplits: { ABC: { symbol: 'ABC', parts: [{ id: `ABC~${B}`, name: 'Drugi', isins: [B] }], accounts: {}, ops: {}, at: '2026-03-10T10:00:00.000Z' } } }

it('dwa ISIN w operacjach, tylko w raporcie oraz w kopii v1', () => {
  for (const f of [file([buy(1, A), buy(2, B)]), file([], [report(A, B)]), file([buy(1, A), buy(2, B)], [], {}, 1)]) {
    expect(warnings(f)).toEqual([expect.stringContaining(`Symbol ABC ma w kopii różne numery ISIN: ${A} i ${B}.`)])
  }
})
it('bez alarmu: ten sam ISIN albo zapisany rozdział', () => {
  expect(warnings(file([buy(1, A), buy(2, A)], [report(A)]))).toEqual([])
  expect(warnings(file([buy(1, A), buy(2, B)], [], split))).toEqual([])
})
it('odpowiedź „dwa różne” obejmuje ISIN znany tylko ze spisu walorów', () => {
  const extra = (different: boolean) => ({ instruments: { ABC: [{ field: 'isin', from: 'operacja', value: B, broker: 'X', day: '2025-01-01', imports: ['i1'] }] }, instrumentAnswers: { ABC: { isins: [A, B], different } } })
  expect(warnings(file([buy(1, A)], [], extra(true)))).toHaveLength(1)
  expect(warnings(file([buy(1, A)], [], extra(false)))).toEqual([])
})

const C = 'FR0000000003', id = `ABC~${B}`
const dec = (isins: string[], ops: Record<string, string> = {}) => ({ symbolSplits: { ABC: { symbol: 'ABC', parts: [{ id, name: 'Drugi', isins }], accounts: {}, ops, at: '2026-03-10T10:00:00.000Z' } } })

it('trzy ISIN, wydzielony jeden: zostają dwa pod symbolem (zakupy i sam raport)', () => {
  for (const f of [file([buy(1, A), buy(2, B), buy(3, C)], [], dec([B])), file([], [report(A, B, C)], dec([B]))])
    expect(warnings(f)).toEqual([expect.stringContaining(`Pod symbolem ABC mimo rozdziału zostają w kopii różne numery ISIN: ${A} i ${C}.`)])
})
it('bez alarmu: trzy ISIN w pełni rozdzielone albo ręczne przypisanie operacji usuwa konflikt', () => {
  const two = dec([B]); two.symbolSplits.ABC.parts.push({ id: `ABC~${C}`, name: 'Trzeci', isins: [C] })
  expect(warnings(file([buy(1, A), buy(2, B), buy(3, C)], [], two))).toEqual([])
  expect(warnings(file([buy(1, A), buy(2, B), buy(3, A)], [], dec([B])))).toEqual([])
  expect(warnings(file([buy(1, A), buy(2, B), buy(3, C)], [], dec([B], { '#3': id })))).toEqual([expect.stringContaining(`Wydzielony walor „Drugi” (rozdział ABC) ma w kopii różne numery ISIN: ${B} i ${C}.`)])
})
it('wydzielony walor z dwoma ISIN i odpowiedź „dwa różne” razem z rozdziałem', () => {
  expect(warnings(file([buy(1, B), buy(2, C)], [], dec([B, C])))).toEqual([expect.stringContaining(`${B} i ${C}`)])
  const fact = (value: string) => ({ field: 'isin', from: 'operacja', value, broker: 'X', day: '2025-01-01', imports: ['i1'] })
  const extra = { ...dec([B]), instruments: { ABC: [fact(B), fact(C)] }, instrumentAnswers: { ABC: { isins: [A, C], different: true } } }
  expect(warnings(file([buy(1, A), buy(2, B)], [], extra))).toEqual([expect.stringContaining(`Pod symbolem ABC mimo rozdziału zostają w kopii różne numery ISIN: ${A} i ${C}.`)])
})

const limit = 'Ekran rozdziału wydziela tylko jeden dodatkowy walor, więc nie wszystkie numery da się rozdzielić.'
const price = 'Jedna zapisana cena może dotyczyć tylko jednego z tych papierów.'
it('wydzielony walor z dwoma ISIN: przy trzech papierach w rozdziale komunikat nazywa ograniczenie, przy dwóch nie', () => {
  expect(warnings(file([buy(1, A), buy(2, B), buy(3, C)], [], dec([B, C])))).toEqual([
    `Wydzielony walor „Drugi” (rozdział ABC) ma w kopii różne numery ISIN: ${B} i ${C}. ${price} Po przywróceniu sprawdź ten rozdział w „Więcej”. ${limit}`])
  expect(warnings(file([buy(1, A), buy(2, B)], [], dec([A, B])))).toEqual([
    `Wydzielony walor „Drugi” (rozdział ABC) ma w kopii różne numery ISIN: ${A} i ${B}. ${price} Po przywróceniu sprawdź i popraw ten rozdział w „Więcej”.`])
})
