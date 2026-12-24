/**
 * Testy zgodności części interfejsu dodanych w wersji 1.1: majątek poza rachunkami (oszczędności, zobowiązania, nieruchomości,
 * majątek netto), notowanie dowolnego waloru i wolny limit OKI. Kształt z pliku typów, liczby z funkcji rdzenia. Dane są fikcyjne.
 */
import 'fake-indexeddb/auto'
// @ts-ignore – moduły Node (repo nie ma @types/node w kontroli typów)
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import type { HostApi } from '../../src/ext/api-v1'
import { createHost } from '../../src/ext/host'
import { annuity, loansSummary } from '../../src/core/loans'
import { propertiesSummary } from '../../src/core/property'
import { savingsSummary, type WealthItem } from '../../src/core/wealth'
import { OKI, okiRate } from '../../src/core/wrappers'
import type { Series } from '../../src/core/sources/types'

const { db } = await import('../../src/db')
const { buildModel } = await import('../../src/model')

const source: string = readFileSync(new URL('../../src/ext/api-v1.d.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const SHAPES: Record<string, Record<string, boolean>> = {}
for (const m of source.matchAll(/^export interface (\w+) \{\n([\s\S]*?)^\}/gm)) {
  SHAPES[m[1]] = {}
  for (const f of m[2].matchAll(/^  (?:readonly )?(\w+)(\?)?(?:<[^>]*>)?[:(]/gm)) SHAPES[m[1]][f[1]] = !!f[2]
}
/** Obiekt ma wszystkie pola wymagane przez interfejs i żadnego spoza niego. */
function conforms(value: object, name: string) {
  const fields = SHAPES[name]
  expect(fields, `interfejs ${name} w pliku typów`).toBeDefined()
  const keys = Object.keys(value)
  expect(keys.filter(k => !(k in fields)), `${name}: pola spoza pliku typów`).toEqual([])
  expect(Object.keys(fields).filter(k => !fields[k] && !keys.includes(k)), `${name}: brakujące pola`).toEqual([])
}

const NOW = '2026-12-01T12:00:00.000Z', DAY = '2026-12-01'
const t = (account: string, date: string, type: string, extra: Record<string, unknown> = {}) => ({ account, date: date + 'T10:00:00.000Z', type, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual', ...extra }) as never
const feed: Series = { id: 'nowy', label: 'NOWY', currency: 'EUR', unit: 'price', source: 'test', fetchedAt: DAY, points: [{ date: '2026-11-27', value: 40 }, { date: '2026-11-30', value: 42 }] }

const ITEMS: WealthItem[] = [
  { id: 's1', kind: 'saving', type: 'konto oszczędnościowe', name: 'Poduszka', bank: 'Bank A', currency: 'PLN', balances: [{ date: '2026-11-20', amount: 10000 }] },
  { id: 's2', kind: 'saving', type: 'lokata', name: 'Lokata', currency: 'PLN', balances: [{ date: '2026-06-01', amount: 5000 }], rate: 5, until: '2027-06-01' },
  { id: 's3', kind: 'saving', type: 'konto osobiste', name: 'Konto walutowe', currency: 'CHF', balances: [{ date: '2026-11-01', amount: 1000 }] },
  { id: 'k1', kind: 'loan', type: 'hipoteczny', name: 'Kredyt', currency: 'PLN', principal: 200000, start: '2026-01-10', months: 240, rates: [{ from: '2026-01-10', rate: 6 }], installments: 'równe', overpayments: [], balances: [], collateral: 'p1' },
  { id: 'k2', kind: 'loan', type: 'limit lub karta', name: 'Karta', currency: 'PLN', principal: 1500, start: '2026-10-01', rates: [{ from: '2026-10-01', rate: 18 }], installments: 'równe', overpayments: [], balances: [] },
  { id: 'p1', kind: 'property', name: 'Mieszkanie', city: 'Warszawa', price: 500000, bought: '2024-05-10', costs: 20000, share: 50, valuations: [{ date: '2026-10-01', amount: 600000 }],
    rent: [{ from: '2025-01-01', income: 3000, costs: 500 }], rentTax: { mode: 'ryczałt' } },
]
const RATES: Record<string, number | null> = { PLN: 1, CHF: null }
const rateOf = (c: string) => RATES[c] ?? null

let host: HostApi
const settings: Record<string, unknown> = { okiOverrides: { 'ABC.PL': 'inwestycyjne', 'OBL.PL': 'bezpieczne' } }

beforeAll(async () => {
  await db.accounts.bulkPut([
    { key: 'Test|1', broker: 'Test', number: '1', label: 'Zwykły', wrapper: 'Zwykły', manual: true, currency: 'PLN' },
    { key: 'Test|5', broker: 'Test', number: '5', label: 'Moje OKI', wrapper: 'OKI', manual: true, currency: 'PLN' },
  ])
  await db.tx.bulkAdd([
    t('Test|1', '2026-01-10', 'DEPOSIT', { amount: 10000 }),
    t('Test|1', '2026-01-15', 'BUY', { symbol: 'ABC.PL', quantity: 10, price: 100 }),
    t('Test|5', '2026-02-01', 'DEPOSIT', { amount: 70000 }),
    t('Test|5', '2026-02-02', 'BUY', { symbol: 'ABC.PL', quantity: 100, price: 300 }),
    t('Test|5', '2026-02-02', 'BUY', { symbol: 'OBL.PL', quantity: 300, price: 100 }),
  ])
  await db.prices.bulkPut([
    { symbol: 'ABC.PL', price: 300, currency: 'PLN', asOf: DAY, source: 'test' }, { symbol: 'OBL.PL', price: 100, currency: 'PLN', asOf: DAY, source: 'test' },
    { symbol: 'OBCY.PL', price: 12.5, currency: 'PLN', asOf: '2026-11-30', source: 'test' },
  ])
  const model = await buildModel()
  host = createHost({
    model: () => model, now: () => NOW, today: () => DAY,
    setting: async <T,>(key: string, def: T) => (key in settings ? settings[key] as T : def),
    series: async symbol => (symbol === 'NOWY.DE' ? feed : null),
    price: async symbol => (await db.prices.get(symbol)) ?? null,
    wealth: async () => ({ items: ITEMS, rates: RATES, index: null }),
    storage: { get: async () => undefined, set: async () => {}, delete: async () => {}, keys: async () => [] },
    onChange: () => () => {}, openView: () => {},
  })
})

describe('HostApi 1.1: majątek poza rachunkami', () => {
  it('kształt zestawienia zgodny z plikiem typów', async () => {
    const w = await host.wealth.summary()
    conforms(host.wealth, 'HostWealthApi'); conforms(w, 'HostWealth'); conforms(w.netWorth, 'HostNetWorth')
    for (const s of w.savings) conforms(s, 'HostSaving')
    for (const l of w.loans) { conforms(l, 'HostLoan'); for (const r of l.upcoming) conforms(r, 'HostInstallment') }
    for (const p of w.properties) { conforms(p, 'HostProperty'); conforms(p.rentYear, 'HostRentYear') }
    expect(Object.isFrozen(w) && Object.isFrozen(w.loans[0].upcoming)).toBe(true)
  })
  it('oszczędności: kolejność jak w aplikacji, saldo, blokada lokaty, wpis bez kursu poza sumami', async () => {
    const w = await host.wealth.summary(), core = savingsSummary(ITEMS, DAY, rateOf)
    expect(w.asOf).toBe(DAY)
    expect(w.savings.map(s => [s.id, s.amount, s.pln, s.locked])).toEqual([['s1', 10000, 10000, false], ['s3', 1000, null, false], ['s2', 5000, 5000, true]])
    expect(w.savings[0]).toMatchObject({ name: 'Poduszka', type: 'konto oszczędnościowe', bank: 'Bank A', currency: 'PLN', asOf: '2026-11-20', until: null, ratePct: null, interestNetYearPln: null })
    expect(w.savings[2]).toMatchObject({ bank: null, until: '2027-06-01', ratePct: 5, interestNetYearPln: core.rows[2].interestNet })
    expect(w.savings[2].interestNetYearPln).toBeCloseTo(5000 * 0.05 * 0.81, 2)
    expect(w.unconverted).toEqual(['s3'])
    expect(w.netWorth.savings).toBe(15000)
    expect(w.netWorth.locked).toBe(5000)
  })
  it('zobowiązania: saldo i najbliższe raty z harmonogramu aplikacji', async () => {
    const w = await host.wealth.summary(), core = loansSummary(ITEMS, DAY, rateOf)
    const [k1, k2] = w.loans, row = core.rows.find(r => r.item.id === 'k1')!
    expect(k1).toMatchObject({ id: 'k1', type: 'hipoteczny', currency: 'PLN', balance: row.state.balance, pln: row.pln, ratePct: 6, end: row.state.end, interestYear: row.state.interestYear, collateral: 'p1', nextPaymentPln: row.paymentPln })
    expect(k1.balance).toBeLessThan(200000)
    expect(k1.upcoming).toHaveLength(12)
    expect(k1.upcoming[0].date > DAY).toBe(true)
    expect(k1.upcoming.map(r => r.date)).toEqual(row.state.rows.filter(r => r.date > DAY).slice(0, 12).map(r => r.date))
    expect(k1.upcoming[0].payment).toBeCloseTo(annuity(200000, 0.06 / 12, 240), 1)
    for (const r of k1.upcoming) expect(r.interest + r.capital).toBeCloseTo(r.payment, 2)
    // zobowiązanie bez harmonogramu: saldo z kwoty początkowej, brak rat, stopa z historii oprocentowania
    expect(k2).toMatchObject({ id: 'k2', upcoming: [], end: null, ratePct: 18, collateral: null, nextPaymentPln: null })
    expect(w.netWorth.loans).toBe(core.total)
  })
  it('nieruchomości: wycena udziału, najem, zadłużenie i LTV', async () => {
    const w = await host.wealth.summary(), loans = loansSummary(ITEMS, DAY, rateOf)
    const core = propertiesSummary(ITEMS, null, DAY, id => loans.rows.filter(r => r.item.collateral === id).reduce((s, r) => s + (r.pln ?? 0), 0))
    const p = w.properties[0], row = core.rows[0]
    expect(w.properties).toHaveLength(1)
    expect(p).toMatchObject({ id: 'p1', name: 'Mieszkanie', city: 'Warszawa', sharePct: 50, valuePln: 300000, valuationMethod: row.valuation.method, costPln: row.cost,
      rentMonthlyIncome: 1500, rentMonthlyCosts: 250, rentTax: 'ryczałt', rentTaxRatePct: null, debtPln: row.debt, ltv: row.ltv, taxFreeSaleFrom: '2030-01-01' })
    expect(p.rentYear).toEqual({ income: row.rentYear.income, costs: row.rentYear.costs, tax: row.rentYear.tax, net: row.rentYear.net })
    expect(p.debtPln).toBe(w.loans[0].pln)
    expect(p.ltv).toBeCloseTo(w.loans[0].pln! / 300000, 6)
    expect(w.netWorth.properties).toBe(300000)
    expect(w.propertyPrices).toBe(false)
  })
  it('majątek netto: inwestycje ze wszystkich rachunków + oszczędności + nieruchomości − zobowiązania', async () => {
    const w = await host.wealth.summary(), s = host.snapshot()
    const cash = s.cash.reduce((x, c) => x + c.pln, 0), invested = s.positions.reduce((x, p) => x + (p.valuePln ?? 0), 0) + cash
    expect(invested).toBe(82000) // 110 × 300 + 300 × 100 + wolne środki 9000 + 10 000
    expect(w.netWorth.investments).toBeCloseTo(invested, 2)
    expect(w.netWorth.total).toBeCloseTo(invested + 15000 + 300000 - w.netWorth.loans, 2)
    expect(w.netWorth.available).toBeCloseTo(cash + 10000, 2)
  })
})

describe('HostApi 1.1: notowanie dowolnego waloru', () => {
  it('walor z rachunków, walor spoza rachunków z ceną w aplikacji i z samego źródła notowań', async () => {
    const held = (await host.prices.quote('ABC.PL'))!
    conforms(held, 'HostQuote'); conforms(held.classification, 'HostClassification')
    expect(held).toMatchObject({ symbol: 'ABC.PL', price: 300, currency: 'PLN', asOf: DAY, source: 'app', okiKind: 'inwestycyjne' })
    expect(held.classification).toEqual(host.snapshot().positions.find(p => p.symbol === 'ABC.PL')!.classification)
    const other = (await host.prices.quote('OBCY.PL'))!
    conforms(other, 'HostQuote')
    expect(other).toMatchObject({ symbol: 'OBCY.PL', price: 12.5, currency: 'PLN', asOf: '2026-11-30', source: 'app' })
    expect(host.snapshot().positions.some(p => p.symbol === 'OBCY.PL')).toBe(false)
    const fed = (await host.prices.quote('NOWY.DE'))!
    conforms(fed, 'HostQuote')
    expect(fed).toMatchObject({ symbol: 'NOWY.DE', price: 42, currency: 'EUR', asOf: '2026-11-30', source: 'feed', okiKind: 'niekwalifikowane' })
    expect(await host.prices.quote('NIEMA')).toBeNull()
  })
})

describe('HostApi 1.1: wolny limit OKI', () => {
  it('wartości części i wolne limity według reguł aplikacji', async () => {
    const o = await host.wrappers.oki()
    conforms(o, 'HostOki')
    // 100 × 300 zł część inwestycyjna, 300 × 100 zł część bezpieczna (5 tys. ponad jej limit)
    expect(o).toEqual({ year: OKI.from, active: true, exemptLimit: 100000, safeLimit: 25000, investment: 30000, safe: 30000, nonQualifying: 0,
      freeInvestment: 45000, freeSafe: 0, taxRate: okiRate(OKI.from), taxBase: 5000, tax: 5000 * okiRate(OKI.from) })
    expect((await host.wrappers.oki(2026)).active).toBe(false)
    expect((await host.wrappers.oki(2028)).taxRate).toBe(okiRate(2028))
  })
  it('poprawka kwalifikacji użytkownika zmienia podział', async () => {
    settings.okiOverrides = { 'ABC.PL': 'niekwalifikowane', 'OBL.PL': 'bezpieczne' }
    const o = await host.wrappers.oki()
    expect(o).toMatchObject({ investment: 0, nonQualifying: 30000, freeInvestment: 75000, taxBase: 35000 })
    settings.okiOverrides = { 'ABC.PL': 'inwestycyjne', 'OBL.PL': 'bezpieczne' }
  })
})
