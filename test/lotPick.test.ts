import { describe, expect, it } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { valueSeries } from '../src/core/history'
import { addLot, lotIdOf, takeLots, type LotBook } from '../src/core/lots'
import type { Account, Tx } from '../src/core/types'

// XTB: każdy zakup otwiera pozycję z własnym identyfikatorem, a sprzedaż wskazuje zamykaną pozycję – niekoniecznie najstarszą.
// Dane fikcyjne, PLN.
const A = 'XTB|1'
const accounts = new Map<string, Account>([[A, { key: A, broker: 'XTB', number: '1', label: 'XTB', wrapper: 'Zwykły' }]])
const fx = new FX({}, {})
const b = { account: A, currency: 'PLN', fee: 0, amount: 0, symbol: 'ABC.US', source: 'xtb' as const }
const buy = (pos: string | null, price: number, date: string, quantity = 1): Tx => ({ ...b, date: date + 'T10:00:00.000Z', type: 'BUY', quantity, price, note: pos ? `pozycja ${pos}` : '' })
const sell = (pos: string | null, price: number, date: string, quantity = 1, extra: Partial<Tx> = {}): Tx => ({ ...b, date: date + 'T10:00:00.000Z', type: 'SELL', quantity, price, note: pos ? `pozycja ${pos}` : '', ...extra })
const run = (tx: Tx[], fifoOnly = false) => new TaxEngine(tx, accounts, fx, new Map(), [], {}, fifoOnly)
const left = (e: TaxEngine) => e.holdings('2026-12-31').reduce((s, h) => s + h.cost, 0)

describe('identyfikator pozycji XTB przy operacji', () => {
  it('czytany z notatki operacji XTB, także po dopisku planu inwestycyjnego; operacje spoza XTB go nie mają', () => {
    expect(lotIdOf({ source: 'xtb', note: 'pozycja 3001286895' })).toBe('3001286895')
    expect(lotIdOf({ source: 'xtb', note: 'Plan inwestycyjny · pozycja 77' })).toBe('77')
    expect(lotIdOf({ source: 'xtb', note: '' })).toBeUndefined()
    expect(lotIdOf({ source: 'manual', note: 'pozycja 77' })).toBeUndefined()
    expect(lotIdOf({ source: 'xtb', note: 'opozycja 5' })).toBeUndefined()
  })
})

describe('zdejmowanie partii: wskazana pozycja przed najstarszą', () => {
  const book = (): LotBook => { const m: LotBook = new Map(); for (const [id, unit] of [['1', 100], ['2', 300], ['3', 200]] as const) addLot(m, 'k', { date: '2026-01-0' + id, qty: 10, unitPln: unit, unitCcy: unit, currency: 'PLN', id }); return m }
  it('wskazana partia środkowa: z niej, reszta nietknięta; picked = różni się od FIFO', () => {
    const m = book(), r = takeLots(m, 'k', 4, '2')
    expect(r).toMatchObject({ missing: 0, picked: true, used: [{ qty: 4, unitPln: 300 }] })
    expect(m.get('k')!.map(l => [l.id, l.qty])).toEqual([['1', 10], ['2', 6], ['3', 10]])
  })
  it('wskazana partia jest najstarsza: wynik jak FIFO, picked = false', () => {
    expect(takeLots(book(), 'k', 10, '1')).toMatchObject({ picked: false, used: [{ qty: 10, unitPln: 100 }] })
  })
  it('więcej niż w partii: wskazana w całości, reszta z najstarszych', () => {
    const m = book(), r = takeLots(m, 'k', 15, '3')
    expect(r.used.map(u => [u.qty, u.unitPln])).toEqual([[10, 200], [5, 100]])
    expect(m.get('k')!.map(l => [l.id, l.qty])).toEqual([['1', 5], ['2', 10]])
  })
  it('nieznany identyfikator albo brak wskazania: FIFO', () => {
    for (const id of ['9', undefined]) expect(takeLots(book(), 'k', 12, id)).toMatchObject({ picked: false, used: [{ qty: 10, unitPln: 100 }, { qty: 2, unitPln: 300 }] })
  })
  it('sprzedaż bez pokrycia nadal zgłasza brak', () => {
    expect(takeLots(book(), 'k', 35, '2').missing).toBe(5)
  })
})

describe('podatek i koszt otwartych pozycji według wskazanej pozycji XTB', () => {
  const tx = [buy('1', 100, '2026-01-05'), buy('2', 300, '2026-02-05'), sell('2', 350, '2026-03-05')]
  it('sprzedaż wskazuje drugą partię: koszt 300 (nie 100), w pozycji zostaje partia za 100; data nabycia sprzedanych = druga partia', () => {
    const e = run(tx)
    expect(e.sales[0]).toMatchObject({ cost: 300, income: 50, picked: true, firstLot: '2026-02-05T10:00:00.000Z' })
    expect(left(e)).toBe(100)
    expect(e.holdings('2026-12-31')[0].firstLot).toBe('2026-01-05T10:00:00.000Z')
    expect(e.pit38(2026).income).toBe(50)
  })
  it('ta sama historia liczona tylko FIFO (do porównania): koszt 100, dochód 250, zostaje 300', () => {
    const e = run(tx, true)
    expect(e.sales[0]).toMatchObject({ cost: 100, income: 250 })
    expect(e.sales[0].picked).toBeUndefined()
    expect(left(e)).toBe(300)
  })
  it('suma dochodu po sprzedaży wszystkiego jest taka sama w obu metodach – różni się tylko rok rozliczenia', () => {
    const all = [...tx, sell('1', 400, '2027-03-05')]
    const a = run(all), f = run(all, true)
    expect(a.sales.map(s => s.income)).toEqual([50, 300])
    expect(f.sales.map(s => s.income)).toEqual([250, 100])
    expect(a.pit38(2026).income + a.pit38(2027).income).toBe(f.pit38(2026).income + f.pit38(2027).income)
  })
  it('sprzedaż bez identyfikatora, z identyfikatorem najstarszej i operacje ręczne: FIFO, bez znacznika', () => {
    for (const s of [sell(null, 350, '2026-03-05'), sell('1', 350, '2026-03-05'), sell('2', 350, '2026-03-05', 1, { source: 'manual' })]) {
      const e = run([tx[0], tx[1], s])
      expect(e.sales[0].cost).toBe(100)
      expect(e.sales[0].picked).toBeUndefined()
    }
  })
  it('częściowe zamknięcia tej samej pozycji (zapis „7/9”) i podział akcji zachowują identyfikator partii', () => {
    const e = run([buy('1', 100, '2026-01-05', 10), buy('2', 300, '2026-02-05', 10), sell('2', 350, '2026-03-05', 4), sell('2', 360, '2026-03-06', 6),
      { ...b, date: '2026-04-01T10:00:00.000Z', type: 'SPLIT', quantity: 2, price: 0, note: '' }, buy('3', 60, '2026-05-05', 10), sell('3', 70, '2026-06-05', 10)])
    expect(e.sales.map(s => s.cost)).toEqual([1200, 1800, 600])
    expect(left(e)).toBe(1000)
    expect(e.holdings('2026-12-31')[0].quantity).toBe(20)
  })
  it('wykres wartości używa tych samych partii: koszt pozostały po sprzedaży wskazanej pozycji = koszt w tabeli pozycji', () => {
    const pts = valueSeries(tx, () => true, () => null, fx, ['2026-02-10', '2026-03-10'], true).points
    // bez wpłat gotówka jest ujemna: 400 (papiery po koszcie) − 400; po sprzedaży zostaje partia za 100 i gotówka −400 + 350 (FIFO dałoby 300 − 50 = 250)
    expect(pts.map(p => p.value)).toEqual([0, 100 - 50])
  })
})
