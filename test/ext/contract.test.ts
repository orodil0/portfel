/**
 * Testy zgodności interfejsu aplikacja–moduł (HostApi 1.x):
 * 1. interfejs zbudowany z danych testowych ma dokładnie kształt z pliku typów src/ext/api-v1.d.ts i podaje liczby z silnika aplikacji,
 * 2. strażnik wersji: zmiana pliku typów bez nowego wpisu w src/ext/version.ts kończy się błędem.
 * Dane są fikcyjne.
 */
import 'fake-indexeddb/auto'
// @ts-ignore – moduły Node (repo nie ma @types/node w kontroli typów)
import { createHash } from 'node:crypto'
// @ts-ignore – moduły Node (repo nie ma @types/node w kontroli typów)
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import type { HostApi } from '../../src/ext/api-v1'
import { createHost } from '../../src/ext/host'
import { parseVersion } from '../../src/ext/semver'
import { API_RELEASES, API_VERSION, SUPPORTED_VERSIONS } from '../../src/ext/version'
import { LIMITS } from '../../src/core/wrappers'
import type { Series } from '../../src/core/sources/types'

const { db } = await import('../../src/db')
const { buildModel } = await import('../../src/model')

const TYPES = new URL('../../src/ext/api-v1.d.ts', import.meta.url)
const source: string = readFileSync(TYPES, 'utf8').replace(/\r\n/g, '\n')

/** Pola interfejsów z pliku typów: nazwa interfejsu → pole → czy opcjonalne. */
function declared(src: string): Record<string, Record<string, boolean>> {
  const out: Record<string, Record<string, boolean>> = {}
  for (const m of src.matchAll(/^export interface (\w+) \{\n([\s\S]*?)^\}/gm)) {
    const fields: Record<string, boolean> = {}
    for (const f of m[2].matchAll(/^  (?:readonly )?(\w+)(\?)?(?:<[^>]*>)?[:(]/gm)) fields[f[1]] = !!f[2]
    out[m[1]] = fields
  }
  return out
}
const SHAPES = declared(source)
/** Obiekt ma wszystkie pola wymagane przez interfejs i żadnego spoza niego. */
function conforms(value: object, name: string) {
  const fields = SHAPES[name]
  expect(fields, `interfejs ${name} w pliku typów`).toBeDefined()
  const keys = Object.keys(value)
  expect(keys.filter(k => !(k in fields)), `${name}: pola spoza pliku typów`).toEqual([])
  expect(Object.keys(fields).filter(k => !fields[k] && !keys.includes(k)), `${name}: brakujące pola`).toEqual([])
}

const NOW = '2026-12-01T12:00:00.000Z'
const t = (account: string, date: string, type: string, extra: Record<string, unknown> = {}) => ({ account, date: date + 'T10:00:00.000Z', type, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual', ...extra }) as never
const series: Series = { id: 'abc', label: 'ABC', currency: 'PLN', unit: 'price', source: 'test', fetchedAt: '2026-12-01', points: [{ date: '2026-11-27', value: 290 }, { date: '2026-11-28', value: 295 }, { date: '2026-12-01', value: 300 }] }

let host: HostApi
let changes = 0, opened = 0
const kv = new Map<string, unknown>()

beforeAll(async () => {
  await db.accounts.bulkPut([
    { key: 'Test|1', broker: 'Test', number: '1', label: 'Zwykły', wrapper: 'Zwykły', manual: true, currency: 'PLN' },
    { key: 'Test|2', broker: 'Test', number: '2', label: 'Moje IKE', wrapper: 'IKE', manual: true, currency: 'PLN' },
    { key: 'Inny|3', broker: 'Inny', number: '3', label: 'Z raportu', wrapper: 'Zwykły', manual: true, currency: 'PLN', archived: '2026-11-01' },
  ])
  await db.tx.bulkAdd([
    t('Test|1', '2025-01-10', 'DEPOSIT', { amount: 10000 }),
    t('Test|1', '2025-01-15', 'BUY', { symbol: 'ABC.PL', quantity: 10, price: 100 }),
    t('Test|1', '2025-06-01', 'BUY', { symbol: 'ABC.PL', quantity: 10, price: 200 }),
    t('Test|1', '2026-02-01', 'SELL', { symbol: 'ABC.PL', quantity: 5, price: 300 }),
    t('Test|2', '2026-03-01', 'DEPOSIT', { amount: 5000 }),
    t('Test|2', '2026-03-02', 'BUY', { symbol: 'XYZ.PL', quantity: 10, price: 50 }),
  ])
  await db.prices.bulkPut([{ symbol: 'ABC.PL', price: 300, currency: 'PLN', asOf: '2026-12-01', source: 'test' }, { symbol: 'XYZ.PL', price: 60, currency: 'PLN', asOf: '2026-12-01', source: 'test' }])
  await db.snapshots.put({ account: 'Inny|3', broker: 'Inny', number: '3', asOf: '2026-10-01T12:00:00.000Z', cash: 10,
    positions: [{ symbol: 'QQQ', name: 'Fundusz Q', quantity: 2, price: 50, currency: 'PLN', value: 100, valueCurrency: 'PLN', cost: null }] })
  const model = await buildModel()
  host = createHost({
    model: () => model, now: () => NOW,
    setting: async <T,>(key: string, def: T) => (key === 'wrapperPaid' ? {} as T : def),
    series: async symbol => (symbol === 'ABC.PL' ? series : null),
    price: async symbol => (await db.prices.get(symbol)) ?? null, wealth: async () => ({ items: [], rates: {}, index: null }),
    storage: { get: async <T,>(k: string) => kv.get(k) as T | undefined, set: async (k, v) => { kv.set(k, v) }, delete: async k => { kv.delete(k) }, keys: async () => [...kv.keys()] },
    onChange: () => { changes++; return () => { changes-- } }, openView: () => { opened++ },
  })
})

describe('HostApi: kształt zgodny z plikiem typów', () => {
  it('plik typów jest samowystarczalny i opisuje wszystkie części interfejsu', () => {
    expect(source).not.toMatch(/^\s*import\s/m)
    expect(source).not.toMatch(/\bfrom\s+['"]/)
    expect(Object.keys(SHAPES.HostApi).sort()).toEqual(['fx', 'prices', 'snapshot', 'storage', 'tax', 'ui', 'version', 'wealth', 'wrappers'])
    for (const name of ['HostAccount', 'HostPosition', 'HostLot', 'HostClassification', 'HostCash', 'HostExcluded', 'PortfolioSnapshot', 'HostTaxYear', 'SaleRequest', 'SaleSimulation',
      'HostWrapperLimit', 'HostPriceSeries', 'HostPricePoint', 'HostFxRate', 'HostTax', 'HostWrappers', 'HostPrices', 'HostFx', 'HostStorage', 'HostUi', 'ExtManifest', 'SlotContext', 'ExtInstance', 'ExtModule',
      'HostOki', 'HostQuote', 'HostSaving', 'HostInstallment', 'HostLoan', 'HostRentYear', 'HostProperty', 'HostNetWorth', 'HostWealth', 'HostWealthApi',
      'HostContribution', 'HostContributionAccount', 'HostContributions', 'HostManualContribution'])
      expect(SHAPES[name], name).toBeDefined()
  })
  it('obiekt interfejsu i jego części mają dokładnie zadeklarowane pola', () => {
    conforms(host, 'HostApi')
    conforms(host.tax, 'HostTax'); conforms(host.wrappers, 'HostWrappers'); conforms(host.prices, 'HostPrices')
    conforms(host.fx, 'HostFx'); conforms(host.storage, 'HostStorage'); conforms(host.ui, 'HostUi'); conforms(host.wealth, 'HostWealthApi')
    expect(host.version).toBe(API_VERSION)
  })
  it('stan portfela: rachunki, pozycje z partiami, gotówka', () => {
    const s = host.snapshot()
    conforms(s, 'PortfolioSnapshot')
    expect(s).toMatchObject({ asOf: NOW, scope: '*', excluded: [] })
    for (const a of s.accounts) conforms(a, 'HostAccount')
    for (const p of s.positions) { conforms(p, 'HostPosition'); conforms(p.classification, 'HostClassification'); for (const l of p.lots) conforms(l, 'HostLot') }
    for (const c of s.cash) conforms(c, 'HostCash')
    expect([...s.accounts].sort((a, b) => a.label.localeCompare(b.label, 'pl'))).toEqual([
      { key: 'Test|2', label: 'Moje IKE', broker: 'Test', wrapper: 'IKE', taxed: false, currency: 'PLN', archived: false, source: 'history' },
      { key: 'Inny|3', label: 'Z raportu', broker: 'Inny', wrapper: 'Zwykły', taxed: true, currency: 'PLN', archived: true, source: 'report' },
      { key: 'Test|1', label: 'Zwykły', broker: 'Test', wrapper: 'Zwykły', taxed: true, currency: 'PLN', archived: false, source: 'history' },
    ])
    const abc = s.positions.find(p => p.symbol === 'ABC.PL')!
    expect(abc).toMatchObject({ account: 'Test|1', quantity: 15, valuePln: 4500, costPln: 2500, costBasis: 'history', price: 300, priceCurrency: 'PLN', priceAsOf: '2026-12-01' })
    expect(abc.lots.map(l => [l.date.slice(0, 10), l.quantity, l.costPln])).toEqual([['2025-01-15', 5, 500], ['2025-06-01', 10, 2000]])
    expect(abc.classification).toMatchObject({ assetClass: 'Akcje', region: 'Polska', exposure: 'PLN' })
    // pozycja znana tylko z raportu, bez kosztu: wartość jest, koszt nieznany, partii brak
    expect(s.positions.find(p => p.symbol === 'QQQ')).toMatchObject({ account: 'Inny|3', name: 'Fundusz Q', quantity: 2, valuePln: 100, costPln: null, costBasis: 'unknown', lots: [] })
    const cash = (a: string) => s.cash.filter(c => c.account === a).map(c => [c.currency, c.amount, c.pln])
    expect(cash('Test|1')).toEqual([['PLN', 8500, 8500]])
    expect(cash('Test|2')).toEqual([['PLN', 4500, 4500]])
    expect(cash('Inny|3')).toEqual([['PLN', 10, 10]])
  })
  it('zakres: jeden rachunek albo instytucja; stan jest tylko do odczytu i liczony raz na przeliczenie', () => {
    const one = host.snapshot('Test|2')
    expect(one.accounts.map(a => a.key)).toEqual(['Test|2'])
    expect(one.positions.map(p => p.symbol)).toEqual(['XYZ.PL'])
    expect(one.cash.map(c => c.account)).toEqual(['Test|2'])
    expect(host.snapshot('b:Test').accounts.map(a => a.key).sort()).toEqual(['Test|1', 'Test|2'])
    expect(host.snapshot('Test|2')).toBe(one)
    expect(Object.isFrozen(one) && Object.isFrozen(one.positions) && Object.isFrozen(one.positions[0]) && Object.isFrozen(one.positions[0].lots)).toBe(true)
    expect(() => { (one.positions[0] as { quantity: number }).quantity = 1 }).toThrow(TypeError)
    expect(Object.isFrozen(host) && Object.isFrozen(host.tax)).toBe(true)
  })
  it('podatek: rok, próbna sprzedaż i skutek dodatkowego dochodu – liczby z silnika aplikacji', () => {
    const y = host.tax.year(2026)
    conforms(y, 'HostTaxYear')
    expect(y).toEqual({ year: 2026, income: 1000, lossDeduction: 0, base: 1000, taxSales: 190, taxDividends: 0, taxTotal: 190, complete: true })
    expect(host.tax.year()).toEqual(y) // domyślnie rok bieżący
    const sale = host.tax.simulateSale({ account: 'Test|1', symbol: 'ABC.PL', quantity: 5 })
    conforms(sale, 'SaleSimulation'); for (const l of sale.lots) conforms(l, 'HostLot')
    expect(sale).toEqual({ revenuePln: 1500, costPln: 500, gainPln: 1000, taxDelta: 190, taxed: true, lots: [host.snapshot().positions.find(p => p.symbol === 'ABC.PL')!.lots[0]], short: 0, rate: 1, rateSource: 'pln' })
    // sprzedaż przez dwie partie, z podaną ceną: (5×100 − 500) + (5×100 − 1000) = −500 → podatek roku spada o 95 zł
    expect(host.tax.simulateSale({ account: 'Test|1', symbol: 'ABC.PL', quantity: 10, price: 100, currency: 'PLN' })).toMatchObject({ gainPln: -500, taxDelta: -95, short: 0 })
    expect(host.tax.simulateSale({ account: 'Test|1', symbol: 'ABC.PL', quantity: 20 })).toMatchObject({ short: 5 })
    // IKE: bez wpływu na PIT-38
    expect(host.tax.simulateSale({ account: 'Test|2', symbol: 'XYZ.PL', quantity: 10 })).toMatchObject({ gainPln: 100, taxDelta: 0, taxed: false })
    expect(() => host.tax.simulateSale({ account: 'Test|1', symbol: 'ABC.PL', quantity: 0 })).toThrow(RangeError)
    expect(() => host.tax.simulateSale({ account: 'Test|1', symbol: 'NIEMA', quantity: 1 })).toThrow(/Brak ceny/)
    expect(host.tax.deltaForIncome(1000, 2026)).toBe(190)
    expect(host.tax.deltaForIncome(-1000, 2026)).toBe(-190)
    expect(host.tax.deltaForIncome(-5000, 2026)).toBe(-190) // podatek nie spada poniżej zera
    expect(() => host.tax.deltaForIncome(NaN)).toThrow(RangeError)
    // próbne wyliczenia niczego nie zmieniają
    expect(host.tax.year(2026)).toEqual(y)
  })
  it('limity IKE/IKZE/OKI roku', async () => {
    const rows = await host.wrappers.limits(2026)
    for (const r of rows) conforms(r, 'HostWrapperLimit')
    expect(rows.map(r => r.wrapper)).toEqual(['IKE', 'IKZE', 'OKI'])
    expect(rows[0]).toEqual({ wrapper: 'IKE', year: 2026, limit: LIMITS[2026].IKE, paid: 5000, left: LIMITS[2026].IKE - 5000 })
    expect(rows[2]).toMatchObject({ wrapper: 'OKI', limit: null, left: null })
  })
  it('notowania i kursy', async () => {
    const h = (await host.prices.history('ABC.PL', '2026-11-28'))!
    conforms(h, 'HostPriceSeries'); for (const p of h.points) conforms(p, 'HostPricePoint')
    expect(h).toEqual({ symbol: 'ABC.PL', currency: 'PLN', points: [{ date: '2026-11-28', close: 295 }, { date: '2026-12-01', close: 300 }] })
    expect((await host.prices.history('ABC.PL'))!.points).toHaveLength(3)
    expect(await host.prices.history('NIEMA')).toBeNull()
    const pln = host.fx.rate('PLN')!
    conforms(pln, 'HostFxRate')
    expect(pln).toEqual({ rate: 1, source: 'pln', day: null })
    expect(host.fx.rate('XXX', '2026-01-01', 'tax')).toBeNull() // brak kursu to null, nie wyjątek
  })
  it('dane modułu i zdarzenia interfejsu przechodzą do aplikacji', async () => {
    await host.storage.set('plan', { a: 1 })
    expect(await host.storage.get('plan')).toEqual({ a: 1 })
    expect(await host.storage.keys()).toEqual(['plan'])
    const off = host.ui.onChange(() => {})
    expect(changes).toBe(1); off(); expect(changes).toBe(0)
    host.ui.openView(); expect(opened).toBe(1)
  })
})

describe('strażnik wersji interfejsu', () => {
  const sha: string = createHash('sha256').update(source).digest('hex')
  it('plik typów odpowiada ostatniemu wpisowi w version.ts – zmiana typów wymaga nowej wersji', () => {
    const last = API_RELEASES[API_RELEASES.length - 1]
    expect(last.types).toBe('api-v1.d.ts')
    expect(last.sha256, `Plik src/ext/api-v1.d.ts zmienił się. Dopisz w src/ext/version.ts NOWY wpis z wyższą wersją (dodanie pola: wersja podrzędna; usunięcie lub zmiana znaczenia: główna) i skrótem ${sha}.`).toBe(sha)
    expect(API_VERSION).toBe(last.version)
  })
  it('wpisy wersji rosną, a skróty się nie powtarzają', () => {
    const vs = API_RELEASES.map(r => parseVersion(r.version))
    expect(vs.every(Boolean)).toBe(true)
    for (let i = 1; i < vs.length; i++) expect(vs[i]![0] - vs[i - 1]![0] || vs[i]![1] - vs[i - 1]![1] || vs[i]![2] - vs[i - 1]![2], API_RELEASES[i].version).toBeGreaterThan(0)
    expect(new Set(API_RELEASES.map(r => r.sha256)).size).toBe(API_RELEASES.length)
    expect(SUPPORTED_VERSIONS).toContain(API_VERSION)
  })
})
