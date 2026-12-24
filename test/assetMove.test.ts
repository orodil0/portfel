/** #106 B: przeniesienie aktywa wycenianego kwotą z ręcznego stanu rachunku do nieruchomości. Dane zmyślone. */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../src/db'
import { movableAssets, valuationFromAsset, withoutAsset } from '../src/core/assetMove'
import { propertiesSummary, type Property } from '../src/core/property'
import { buildModel } from '../src/model'
import { moveAssetToProperty } from '../src/wealth'

const A = 'T|1', ID = '@AB12CD'
const pos = (over: object = {}) => ({ symbol: ID, name: 'Mieszkanie', quantity: 1, price: 300_000, currency: 'PLN', value: 300_000, valueCurrency: 'PLN', cost: null, category: 'Aktywo (kwota)', ...over })
const paper = { symbol: 'ABC', name: 'ABC', quantity: 10, price: 50, currency: 'PLN', value: 500, valueCurrency: 'PLN', cost: 400 }
const snap = (positions: object[] = [pos(), paper], over: object = {}) => ({ account: A, broker: 'T', number: '1', asOf: '2026-12-10T23:59:59', manual: true, cash: 1_000, positions, ...over }) as any
const draft = (over: object = {}) => ({ name: 'Mieszkanie', city: 'Kraków', price: 250_000, bought: '2020-03-01', costs: 10_000, share: 100, rentTax: { mode: 'ryczałt' as const }, ...over })

describe('które aktywa da się przenieść', () => {
  it('aktywo z identyfikatorem w ręcznym stanie, w złotych, bez operacji – z podpowiedzią kosztu i dnia zakupu', () => {
    const [a] = movableAssets([snap()], [], { reportCosts: { [`${A}§${ID}`]: 260_000 }, reportDates: { [`${A}§${ID}`]: '2020-03-01' } })
    expect(a).toEqual({ account: A, symbol: ID, name: 'Mieszkanie', value: 300_000, asOf: '2026-12-10', cost: 260_000, bought: '2020-03-01' })
    expect(movableAssets([snap([paper])], [])).toEqual([]) // papier w sztukach nie jest aktywem kwotowym
  })
  it.each([
    ['raportu brokera', snap([pos()], { manual: undefined }), []],
    ['własny identyfikator', snap([pos({ symbol: 'MIESZKANIE' })]), []],
    ['w EUR', snap([pos({ currency: 'EUR', valueCurrency: 'EUR' })]), []],
    ['operacje albo bilans otwarcia', snap(), [{ account: A, symbol: ID }]],
  ] as [string, any, any[]][])('pominięte: %s', (reason, s, tx) => { expect(movableAssets([s], tx)[0].skip).toContain(reason) })
  it('operacja pod tym samym identyfikatorem na innym rachunku nie blokuje', () => {
    expect(movableAssets([snap()], [{ account: 'T|2', symbol: ID }])[0].skip).toBeUndefined()
  })
  it('pozycja bez wyceny: kwota nieznana, bez wyceny ręcznej', () => {
    const [a] = movableAssets([snap([pos({ price: null, value: 0, noPrice: true })])], [])
    expect(a.value).toBeNull()
    expect(valuationFromAsset(a, { bought: '2020-03-01', share: 100 })).toEqual([])
  })
  it('wycena z kwoty: przy udziale 50% dotyczy całej nieruchomości; stan sprzed zakupu nie daje wyceny', () => {
    const a = { value: 300_000, asOf: '2026-12-10' }
    expect(valuationFromAsset(a, { bought: '2020-03-01', share: 100 })).toEqual([{ date: '2026-12-10', amount: 300_000 }])
    expect(valuationFromAsset(a, { bought: '2020-03-01', share: 50 })).toEqual([{ date: '2026-12-10', amount: 600_000 }])
    expect(valuationFromAsset(a, { bought: '2026-12-10', share: 100 })).toHaveLength(1)
    expect(valuationFromAsset(a, { bought: '2026-12-11', share: 100 })).toEqual([])
  })
  it('stan bez pozycji: reszta bez zmian, dotychczasowy stan jako poprzedni (bez własnego poprzednika)', () => {
    const old = snap(undefined, { previous: snap([paper]) }), next = withoutAsset(old, ID)
    expect(next.positions).toEqual([paper])
    expect(next.cash).toBe(1_000)
    expect(next.previous).toEqual({ ...old, previous: undefined })
  })
})

describe('zapis przeniesienia', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map(t => t.clear()))
    await db.accounts.put({ key: A, broker: 'T', number: '1', label: 'Testowy', wrapper: 'Zwykły', manual: true } as any)
    await db.snapshots.put(snap())
  })
  /** Wartość pozycji portfela inwestycji według modelu aplikacji. */
  const total = async () => (await buildModel()).holdings.reduce((s, h) => s + (h.value ?? 0), 0)

  it('jedna transakcja: nieruchomość z wyceną ręczną i stan rachunku bez pozycji; łączny majątek bez zmian', async () => {
    const before = await total()
    const p = await moveAssetToProperty(A, ID, 300_000, draft())
    expect(await db.wealth.toArray()).toEqual([{ ...draft(), id: p.id, kind: 'property', valuations: [{ date: '2026-12-10', amount: 300_000 }], rent: [] }])
    const s = (await db.snapshots.get(A))!
    expect(s.positions.map(x => x.symbol)).toEqual(['ABC'])
    expect(s.previous!.positions.map(x => x.symbol)).toEqual([ID, 'ABC'])
    const after = await total()
    expect(before - after).toBeCloseTo(300_000, 2) // portfel inwestycji mniejszy dokładnie o kwotę aktywa
    const prop = propertiesSummary(await db.wealth.toArray(), null, '2026-12-23')
    expect(after + prop.value).toBeCloseTo(before, 2)
    expect(prop.rows[0].result).toBe(40_000) // 300 000 − (250 000 + 10 000)
  })
  it('udział 50%: wartość części użytkownika zostaje równa kwocie z rachunku', async () => {
    await moveAssetToProperty(A, ID, 300_000, draft({ share: 50, price: 500_000, costs: 0 }))
    expect(propertiesSummary(await db.wealth.toArray(), null, '2026-12-23').value).toBe(300_000)
  })
  it('cofnięcie: poprzedni stan rachunku zawiera pozycję w niezmienionej postaci', async () => {
    await moveAssetToProperty(A, ID, 300_000, draft())
    const s = (await db.snapshots.get(A))!
    expect(s.previous).toEqual(snap())
  })
  const untouched = async () => { expect(await db.wealth.count()).toBe(0); expect(await db.snapshots.get(A)).toEqual(snap()) }
  it('błędne dane nieruchomości: nic nie jest zapisane', async () => {
    await expect(moveAssetToProperty(A, ID, 300_000, draft({ price: 0 }))).rejects.toThrow(/cena zakupu/)
    await untouched()
  })
  it('kwota zmieniona po pokazaniu podglądu: nic nie jest zapisane', async () => {
    await expect(moveAssetToProperty(A, ID, 290_000, draft())).rejects.toThrow(/Kwota pozycji zmieniła się/)
    await untouched()
  })
  it('operacja dopisana pod aktywem po pokazaniu podglądu: nic nie jest zapisane', async () => {
    await db.tx.add({ account: A, date: '2026-12-01T10:00:00.000Z', type: 'BUY', symbol: ID, quantity: 1, price: 1, currency: 'PLN', fee: 0, amount: 0, source: 'manual' } as any)
    await expect(moveAssetToProperty(A, ID, 300_000, draft())).rejects.toThrow(/operacje albo bilans otwarcia/)
    expect(await db.wealth.count()).toBe(0)
  })
  it('pozycja usunięta wcześniej albo drugi raz to samo: nic nie jest zapisane', async () => {
    await moveAssetToProperty(A, ID, 300_000, draft())
    await expect(moveAssetToProperty(A, ID, 300_000, draft())).rejects.toThrow(/nie ma już w stanie rachunku/)
    expect(await db.wealth.count()).toBe(1)
    await expect(moveAssetToProperty('T|9', ID, 300_000, draft())).rejects.toThrow(/Stan rachunku zmienił się/)
  })
})
