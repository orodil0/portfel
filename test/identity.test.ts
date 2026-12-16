import { describe, expect, it } from 'vitest'
import { canPin, resolvePrices, symbolConflicts } from '../src/core/identity'
import { costKey, reportHoldings } from '../src/core/reports'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { checkBackup, SETTINGS } from '../src/core/backup'
import type { Account, Price, Snapshot, Tx } from '../src/core/types'

// #68 wariant A. Dane fikcyjne: ABC = PL0000000001 na rachunku A i DE0000000002 na rachunku B.
const acc = (key: string): Account => ({ key, broker: key, number: '1', label: key, wrapper: 'Zwykły', manual: true, currency: 'PLN' })
const accounts = new Map(['A|1', 'B|1', 'C|1'].map(k => [k, acc(k)]))
const buy = (account: string, isin?: string, symbol = 'ABC'): Tx => ({ account, date: '2026-01-10T10:00:00Z', type: 'BUY', symbol, isin, quantity: 1, price: 90, currency: 'PLN', fee: 0, amount: 0, source: 'manual' })
const price = (p: number, symbol = 'ABC'): Price => ({ symbol, price: p, currency: 'PLN', asOf: '2026-02-01', source: 'ręcznie' })
const fx = new FX({}, {})
const values = (tx: Tx[], prices: Price[], pinned = {}) => {
  const c = symbolConflicts(tx, [])
  const e = new TaxEngine(tx, accounts, fx, resolvePrices(prices, c, pinned), [])
  return Object.fromEntries(e.holdings('2026-02-02').map(h => [h.account, h.value]))
}

describe('#68: jeden symbol, różne instrumenty', () => {
  const tx = [buy('A|1', 'PL0000000001'), buy('B|1', 'DE0000000002')]
  it('konflikt ISIN: wspólna cena wstrzymana w obu kolejnościach zapisu (nie 200 + 200)', () => {
    for (const order of [[price(100), price(200)], [price(200), price(100)]]) {
      const table = [order.at(-1)!] // tabela cen ma klucz „symbol”: drugi zapis wypiera pierwszy
      expect(values(tx, table)).toEqual({ 'A|1': null, 'B|1': null })
    }
  })
  it('ceny przypisane do rachunków dają 100 + 200; usunięcie ceny A nie zmienia B', () => {
    const pin = (p: number) => ({ price: p, currency: 'PLN', asOf: '2026-02-01' })
    const both = { [costKey('A|1', 'ABC')]: pin(100), [costKey('B|1', 'ABC')]: pin(200) }
    expect(values(tx, [price(200)], both)).toEqual({ 'A|1': 100, 'B|1': 200 })
    expect(values(tx, [price(200)], { [costKey('B|1', 'ABC')]: pin(200) })).toEqual({ 'A|1': null, 'B|1': 200 })
  })
  it('to samo notowanie na dwóch rachunkach nadal współdzieli cenę; brak ISIN nie tworzy konfliktu', () => {
    expect(values([buy('A|1', 'PL0000000001'), buy('B|1', 'pl0000000001 ')], [price(150)])).toEqual({ 'A|1': 150, 'B|1': 150 })
    expect(values([buy('A|1', 'PL0000000001'), buy('B|1')], [price(150)])).toEqual({ 'A|1': 150, 'B|1': 150 })
  })
  it('dwa ISIN na jednym rachunku: ceny nie da się przypiąć, wycena wstrzymana', () => {
    const mixed = [buy('A|1', 'PL0000000001'), buy('A|1', 'DE0000000002')]
    const c = symbolConflicts(mixed, []).get('ABC')!
    expect(c.mixedAccounts).toEqual(['A|1']); expect(canPin(c, 'A|1')).toBe(false)
    expect(values(mixed, [price(100)], { [costKey('A|1', 'ABC')]: { price: 100, currency: 'PLN', asOf: '2026-02-01' } })).toEqual({ 'A|1': null })
  })
  it('przypięta cena nie działa, gdy konfliktu nie ma (wraca wspólna)', () => {
    expect(values([buy('A|1', 'PL0000000001')], [price(150)], { [costKey('A|1', 'ABC')]: { price: 1, currency: 'PLN', asOf: '2026-02-01' } })).toEqual({ 'A|1': 150 })
  })
  it('raporty: konflikt po walucie ceny bez ISIN; pozycja z raportu zostaje przy wycenie z raportu, nie bierze cudzej ceny', () => {
    const snap = (account: string, currency: string, p: number): Snapshot => ({ account, broker: account, number: '1', asOf: '2026-02-01T23:59:59',
      positions: [{ symbol: 'ABC', name: 'ABC', quantity: 1, price: p, currency, value: p, valueCurrency: currency, cost: null }] })
    const snaps = [snap('A|1', 'PLN', 100), snap('B|1', 'EUR', 50)]
    const c = symbolConflicts([], snaps)
    expect(c.get('ABC')!.currencies).toEqual(['EUR', 'PLN'])
    const prices = resolvePrices([{ ...price(999), asOf: '2026-03-01' }], c)
    const e = new TaxEngine([], accounts, new FX({}, { EUR: 4 }), prices, [])
    expect(reportHoldings(snaps[0], e, new FX({}, { EUR: 4 }), prices)[0].value).toBe(100)
    expect(reportHoldings(snaps[1], e, new FX({}, { EUR: 4 }), prices)[0].value).toBe(200)
    expect(symbolConflicts([], [snap('A|1', 'PLN', 100), snap('B|1', 'PLN', 101)]).size).toBe(0)
  })
  it('kopia: ceny rachunków są ustawieniem i mają walidację', () => {
    expect(SETTINGS.accountPrices({ 'A|1§ABC': { price: 100, currency: 'PLN', asOf: '2026-02-01' } })).toBe(true)
    expect(SETTINGS.accountPrices({ 'A|1§ABC': { price: 0, currency: 'PLN', asOf: 'x' } })).toBe(false)
    expect(typeof checkBackup).toBe('function')
  })
})
