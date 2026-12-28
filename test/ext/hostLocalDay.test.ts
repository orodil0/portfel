/**
 * HostApi po północy czasu lokalnego: symulacja sprzedaży i rok domyślny liczą od dnia użytkownika – tak samo jak ekran aplikacji.
 * Strefa ustawiona jawnie: w UTC dzień lokalny i dzień UTC są takie same i test nie odróżniłby błędu. Dane fikcyjne.
 */
// @ts-ignore – zmienna środowiskowa Node
process.env.TZ = 'Europe/Warsaw'
import { describe, expect, it } from 'vitest'
import { createHost } from '../../src/ext/host'
import { TaxEngine } from '../../src/core/tax'
import { FX } from '../../src/core/fx'
import { localDay } from '../../src/core/day'
import type { Account, Tx } from '../../src/core/types'
import type { Model } from '../../src/model'

const account: Account = { key: 'Test|1', broker: 'Test', number: '1', label: 'Test', wrapper: 'Zwykły' }
const b = { account: account.key, quantity: 1, fee: 0, amount: 0, currency: 'PLN', source: 'manual' as const }
// zrealizowany zysk 100 zł w 2026 r. i pozycja B.PL kupiona za 200 zł, dziś warta 100 zł
const tx: Tx[] = [
  { ...b, date: '2026-01-03', type: 'BUY', symbol: 'A.PL', price: 100 }, { ...b, date: '2026-01-04', type: 'SELL', symbol: 'A.PL', price: 200 },
  { ...b, date: '2026-01-05', type: 'BUY', symbol: 'B.PL', price: 200 }]
const engine = new TaxEngine(tx, new Map([[account.key, account]]), new FX({}, {}), new Map(), [], {})
const model = { engine, holdings: [{ account: account.key, symbol: 'B.PL', price: 100, priceCurrency: 'PLN' }] } as unknown as Model
/** Interfejs z zegarem ustawionym na chwilę podaną w czasie warszawskim. */
const hostAt = (warsaw: string) => { const now = new Date(`${warsaw}+01:00`).toISOString(); return { now, host: createHost({ model: () => model, now: () => now } as Parameters<typeof createHost>[0]) } }
const sale = { account: account.key, symbol: 'B.PL', quantity: 1 }

describe('HostApi: dzień użytkownika, nie dzień UTC', () => {
  it('28.12.2026 o 23:59: sprzedaż rozliczy się jeszcze w 2026 – zmiana podatku −19 zł', () => {
    expect(hostAt('2026-12-28T23:59:00').host.tax.simulateSale(sale).taxDelta).toBe(-19)
  })
  it('29.12.2026 o 00:30 (w UTC jeszcze 28.12): sprzedaż należy już do 2027 – zmiana podatku 0 zł, tak samo jak symulator na ekranie', () => {
    const { now, host } = hostAt('2026-12-29T00:30:00')
    expect(now.slice(0, 10)).toBe('2026-12-28') // dzień UTC różni się od dnia użytkownika
    const day = localDay(new Date(now)), screen = engine.simulateSale(account.key, 'B.PL', 1, 100, 'PLN', day, day)
    expect([day, screen.year, screen.taxDelta]).toEqual(['2026-12-29', 2027, 0])
    expect(host.tax.simulateSale(sale)).toMatchObject({ taxDelta: screen.taxDelta, gainPln: screen.gain })
    expect(host.tax.simulateSale(sale).taxDelta).toBe(0)
  })
  it('data podana przez moduł ma pierwszeństwo przed zegarem', () => {
    expect(hostAt('2026-12-29T00:30:00').host.tax.simulateSale({ ...sale, date: '2026-12-28' }).taxDelta).toBe(-19)
  })
  it('1.01.2027 o 00:30 (w UTC jeszcze 31.12.2026): rok domyślny to 2027', () => {
    const { now, host } = hostAt('2027-01-01T00:30:00')
    expect(now.slice(0, 4)).toBe('2026')
    expect(host.tax.year().year).toBe(2027)
    expect(host.tax.year(2026).taxTotal).toBe(19)
    // dochód dopisany bez podania roku trafia do 2027, w którym nie ma jeszcze podatku: 19% × 100 zł
    expect(host.tax.deltaForIncome(100)).toBe(19)
  })
})
