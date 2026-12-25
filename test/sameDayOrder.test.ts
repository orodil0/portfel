/** P1-3: zakup i sprzedaż tego samego waloru w jednym dniu, gdy jedna operacja nie ma godziny (plik bez czasu = południe). Dane fikcyjne. */
import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { sortTx, timeless } from '../src/core/lots'
import { warsawIso } from '../src/core/warsaw'
import type { Account, Tx } from '../src/core/types'

const A = 'B|1'
const accounts = new Map<string, Account>([[A, { key: A, broker: 'B', number: '1', label: 'Zwykły', wrapper: 'Zwykły' }]])
const b = { account: A, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const buy = (date: string, price = 100, symbol = 'X'): Tx => ({ ...b, date, type: 'BUY', symbol, quantity: 1, price })
const sell = (date: string, price = 120, symbol = 'X'): Tx => ({ ...b, date, type: 'SELL', symbol, quantity: 1, price })
const engine = (tx: Tx[]) => new TaxEngine(tx, accounts, new FX({}, {}, null), new Map(), [], {})
const pit = (tx: Tx[]) => { const e = engine(tx), p = e.pit38(2026); return [p.revenue, p.cost, e.warnings.length] }

describe('P1-3: sprzedaż bez godziny nie wyprzedza zakupu z tego samego dnia', () => {
  it('zakup 15:00, sprzedaż z samą datą: sprzedaż ma pokrycie (było: sprzedaż bez kupna, koszt 0)', () => {
    expect(pit([buy('2026-05-04T15:00:00'), sell('2026-05-04')])).toEqual([120, 100, 0])
  })
  it('sprzedaż z południem wpisanym przez import: czas polski zapisany jako UTC oraz czas ścienny', () => {
    expect(pit([buy('2026-05-04T13:30:00.000Z'), sell(warsawIso('2026-05-04'))])).toEqual([120, 100, 0])
    expect(pit([buy('2026-05-04T15:00:00.000'), sell('2026-05-04T12:00:00.000')])).toEqual([120, 100, 0])
    expect(pit([buy('2026-05-04T15:00:00.000Z'), sell('2026-05-04T12:00:00.000Z')])).toEqual([120, 100, 0])
  })
  it('zakup bez godziny i sprzedaż z godziną przed południem: zakup pierwszy', () => {
    expect(pit([sell('2026-05-04T09:30:00.000Z'), buy('2026-05-04')])).toEqual([120, 100, 0])
  })
  it('obie operacje z godziną: kolejność według czasu – sprzedaż przed zakupem nadal jest sprzedażą bez kupna', () => {
    expect(pit([buy('2026-05-04T15:00:00.000Z'), sell('2026-05-04T09:30:00.000Z')])).toEqual([120, 0, 1])
  })
  it('sprzedaż bez godziny zdejmuje najpierw starszą partię (FIFO bez zmian), a zakup z tego dnia zostaje', () => {
    const e = engine([buy('2026-01-10', 50), buy('2026-05-04T15:00:00', 100), sell('2026-05-04')])
    expect(e.pit38(2026).cost).toBe(50)
    expect(e.holdings().map(h => [h.quantity, h.cost])).toEqual([[1, 100]])
  })
  it('inny walor i inny dzień nie zmieniają miejsca; operacje gotówkowe zostają na swoich pozycjach', () => {
    const dep: Tx = { ...b, date: '2026-05-04T13:00:00', type: 'DEPOSIT', amount: 10 }
    const list = [buy('2026-05-04T15:00:00'), sell('2026-05-04T12:00:00'), dep, buy('2026-05-04T14:00:00', 100, 'Y'), sell('2026-05-05T12:00:00', 120, 'Y')]
    expect(sortTx([...list]).map(t => `${t.type} ${t.symbol ?? ''} ${t.date.slice(8, 16)}`)).toEqual(
      ['BUY X 04T15:00', 'DEPOSIT  04T13:00', 'BUY Y 04T14:00', 'SELL X 04T12:00', 'SELL Y 05T12:00'])
  })
  it('timeless: sama data, południe ścienne i południe polskie w UTC; inna godzina – nie', () => {
    expect([timeless('2026-05-04'), timeless('2026-05-04T12:00:00.000Z'), timeless(warsawIso('2026-05-04')), timeless(warsawIso('2026-12-04')), timeless('2026-05-04T12:00:01.000Z'), timeless('2026-05-04T09:00:00.000Z')])
      .toEqual([true, true, true, true, false, false])
  })
})
