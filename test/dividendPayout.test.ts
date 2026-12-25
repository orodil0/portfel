/** P1-1/P1-2: dopłata od dywidend zagranicznych liczona osobno dla każdej wypłaty; podatek ze stycznia od grudniowej dywidendy w roku dywidendy. Dane fikcyjne. */
import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import type { Account, Tx } from '../src/core/types'

const A = 'B|1', I = 'B|2'
const accounts = new Map<string, Account>([[A, { key: A, broker: 'B', number: '1', label: 'Zwykły', wrapper: 'Zwykły' }], [I, { key: I, broker: 'B', number: '2', label: 'IKE', wrapper: 'IKE' }]])
const b = { account: A, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const div = (date: string, amount: number, symbol = 'AAA.US', account = A): Tx => ({ ...b, account, date, type: 'DIVIDEND', symbol, amount })
const wht = (date: string, amount: number, symbol = 'AAA.US', account = A): Tx => ({ ...b, account, date, type: 'WHT', symbol, amount: -amount })
const engine = (tx: Tx[], src: Record<string, 'PL' | 'zagranica'> = {}) => new TaxEngine(tx, accounts, new FX({}, { EUR: 4, USD: 4 }, null), new Map(), [], src)

describe('P1-1: zaliczenie podatku zagranicznego osobno dla każdej wypłaty', () => {
  it('100 zł z podatkiem 30 i 100 zł bez podatku: dopłata 0 + 19 = 19 zł (łącznie było 8 zł)', () => {
    const e = engine([div('2026-03-02', 100), wht('2026-03-02', 30), div('2026-09-02', 100)])
    const [d] = e.dividends(2026)
    expect([d.gross, d.wht, d.due]).toEqual([200, 30, 19])
    expect(e.pit38(2026).taxDividends).toBe(19)
  })
  it('każda wypłata z podatkiem 15%: dopłata 4% od każdej, razem jak dotąd', () => {
    const e = engine([div('2026-03-02', 100), wht('2026-03-02', 15), div('2026-09-02', 200), wht('2026-09-02', 30)])
    expect(e.dividends(2026)[0].due).toBeCloseTo(12, 9)
  })
  it('dwie dywidendy tego samego dnia i jeden wspólny podatek to jedna wypłata', () => {
    const e = engine([div('2026-03-02T10:00:00', 100), div('2026-03-02T10:00:01', 100), wht('2026-03-02T10:00:02', 30)])
    expect(e.dividends(2026)[0].due).toBeCloseTo(8, 9)
  })
  it('podatek zaksięgowany kilka dni po dywidendzie albo dzień przed nią trafia do tej wypłaty', () => {
    expect(engine([div('2026-03-02', 100), wht('2026-03-05', 15), div('2026-09-02', 100)]).dividends(2026)[0].due).toBeCloseTo(4 + 19, 9)
    expect(engine([wht('2026-03-01', 15), div('2026-03-02', 100)]).dividends(2026)[0].due).toBeCloseTo(4, 9)
  })
  it('korekta podatku w tym samym roku, długo po wypłacie, nadal należy do ostatniej wypłaty', () => {
    const e = engine([div('2026-03-02', 100), wht('2026-03-02', 30), wht('2026-08-20', -15)])
    expect(e.dividends(2026)[0]).toMatchObject({ wht: 15, due: 4 })
    expect(e.dividendIssues(2026)).toEqual([])
  })
  it('dywidenda krajowa i rachunek IKE: bez dopłaty i bez wpływu na PIT-38', () => {
    const e = engine([div('2026-03-02', 100, 'KRA.PL'), wht('2026-03-02', 19, 'KRA.PL'), div('2026-03-02', 100, 'AAA.US', I)])
    expect(e.dividends(2026).map(d => [d.symbol, d.source, d.due])).toEqual([['KRA.PL', 'PL', 0]])
    expect(e.pit38(2026).taxDividends).toBe(0)
  })
})

describe('P1-2: podatek pobrany w styczniu od dywidendy z grudnia', () => {
  const e = engine([div('2025-12-31', 100), wht('2026-01-02', 15)])
  it('dopłata za 2025 = 19 − 15 = 4 zł', () => {
    expect(e.dividends(2025)[0]).toMatchObject({ gross: 100, wht: 15, due: 4 })
  })
  it('rok 2026 nie ma ani wiersza, ani sprawy „podatek bez dywidendy”, ani pozycji na liście lat', () => {
    expect(e.dividends(2026)).toEqual([])
    expect(e.dividendIssues(2026)).toEqual([])
    expect(e.taxYears(2025)).toEqual([2025])
  })
  it('podatek z innego roku, ponad 60 dni po ostatniej wypłacie, zostaje sprawą do wyjaśnienia i nie obniża dopłaty', () => {
    const x = engine([div('2025-06-30', 100), wht('2026-03-15', 15)])
    expect(x.dividends(2025)[0].due).toBe(19)
    expect(x.dividendIssues(2026)).toEqual([{ account: A, label: 'Zwykły', symbol: 'AAA.US', amount: -15, kind: 'podatek bez dywidendy' }])
    expect(x.taxYears(2025)).toEqual([2026, 2025])
  })
  it('podatek bez żadnej dywidendy waloru: sprawa jak dotąd', () => {
    expect(engine([wht('2026-03-15', 15)]).dividendIssues(2026)).toHaveLength(1)
  })
})

describe('zwroty i storna (odbiór PR): podatek wypłaty nigdy ujemny, dopłata wypłaty nigdy ponad 19% jej brutto', () => {
  const total = (tx: Tx[], y = 2026) => +engine(tx).dividends(y).reduce((a, d) => a + (d.due ?? 0), 0).toFixed(2)
  it('zwrot 15 po kolejnej dywidendzie bez podatku wraca do wypłaty z podatkiem 30: 4 + 19 = 23 zł', () => {
    expect(total([div('2026-03-02', 100), wht('2026-03-02', 30), div('2026-06-02', 100), wht('2026-07-01', -15)])).toBe(23)
  })
  it('storno 30 i ponowne pobranie 15 tego samego dnia trafiają do tej samej wypłaty: 4 + 4 = 8 zł', () => {
    expect(total([div('2026-03-02', 100), wht('2026-03-02', 30), div('2026-06-02', 100), wht('2026-06-02', 15), wht('2026-07-01', -30), wht('2026-07-01', 15)])).toBe(8)
  })
  it('storno dywidendy i podatku innego dnia z nową, niższą dywidendą: liczy się tylko nowa wypłata (90 × 19% − 13,50 = 3,60 zł)', () => {
    const e = engine([div('2026-03-02', 100), wht('2026-03-02', 15), div('2026-03-05', -100), wht('2026-03-05', -15), div('2026-03-05T12:00:01', 90), wht('2026-03-05', 13.5)])
    expect(e.dividends(2026)[0]).toMatchObject({ gross: 90, wht: 13.5 })
    expect(e.dividends(2026)[0].due).toBeCloseTo(3.6, 9)
  })
  it('zwrot w styczniu podatku z marca poprzedniego roku koryguje wypłatę z marca, nie z grudnia: 2025 = 4 + 4 = 8 zł, 2026 bez sprawy', () => {
    const tx = [div('2025-03-02', 100), wht('2025-03-02', 30), div('2025-12-10', 100), wht('2025-12-10', 15), wht('2026-01-10', -15)]
    expect(total(tx, 2025)).toBe(8)
    expect(engine(tx).dividendIssues(2026)).toEqual([])
  })
  it('zwrot większy niż podatek jakiejkolwiek wypłaty zostaje sprawą do wyjaśnienia i nie zmienia dopłaty', () => {
    const e = engine([div('2026-03-02', 100), wht('2026-03-02', 15), wht('2026-07-01', -40)])
    expect(e.dividends(2026)[0].due).toBeCloseTo(4, 9)
    expect(e.dividendIssues(2026).map(i => [i.kind, i.amount])).toEqual([['podatek bez dywidendy', 40]])
  })
  it('pobranie 30, storno 30 i ponowne pobranie 15 w dniu dywidendy: podatek wypłaty 15, dopłata 4 zł, bez sprawy do wyjaśnienia', () => {
    const e = engine([div('2026-03-02T10:00:00', 100), wht('2026-03-02T10:00:01', 30), wht('2026-03-02T10:00:02', -30), wht('2026-03-02T10:00:03', 15)])
    expect(e.dividends(2026)[0]).toMatchObject({ gross: 100, wht: 15, due: 4 })
    expect(e.dividendIssues(2026)).toEqual([])
  })
  it('pobranie 30 i częściowy zwrot 15 tego samego dnia, trzy dni po dywidendzie: podatek 15, dopłata 4 zł', () => {
    const e = engine([div('2026-03-02', 100), wht('2026-03-05T10:00:01', 30), wht('2026-03-05T10:00:02', -15)])
    expect(e.dividends(2026)[0]).toMatchObject({ gross: 100, wht: 15, due: 4 })
    expect(e.dividendIssues(2026)).toEqual([])
  })
  it('dwa zwroty po 15 w kolejnych dniach trafiają do dwóch wypłat z podatkiem 30: 4 + 4 = 8 zł', () => {
    expect(total([div('2026-03-02', 100), wht('2026-03-02', 30), div('2026-06-02', 100), wht('2026-06-02', 30), wht('2026-07-01', -15), wht('2026-07-02', -15)])).toBe(8)
  })
  it('zwrot większy niż pobrania z tego samego dnia i bez pokrycia w wypłatach: reszta zostaje sprawą do wyjaśnienia', () => {
    const e = engine([div('2026-03-02', 100), wht('2026-03-05T10:00:01', 10), wht('2026-03-05T10:00:02', -25)])
    expect(e.dividends(2026)[0].due).toBe(19)
    expect(e.dividendIssues(2026).map(i => [i.kind, i.amount])).toEqual([['podatek bez dywidendy', 15]])
  })
  it('pełne storno w dniu drugiej wypłaty nie rusza podatku wcześniejszej wypłaty o tej samej kwocie: 4 + 4 = 8 zł', () => {
    expect(total([div('2026-03-02', 100), wht('2026-03-02', 15), div('2026-06-02T10:00:00', 100), wht('2026-06-02T10:00:01', 15), wht('2026-06-02T10:00:02', -15), wht('2026-06-02T10:00:03', 15)])).toBe(8)
    expect(total([div('2026-03-02', 100), wht('2026-03-02', 30), div('2026-06-02T10:00:00', 100), wht('2026-06-02T10:00:01', 30), wht('2026-06-02T10:00:02', -30), wht('2026-06-02T10:00:03', 15)])).toBe(4)
  })
  it('losowe historie: para „pobranie + pełne storno” dopisana w dowolnym dniu z operacją podatku albo dywidendy nie zmienia dopłaty; dopłata nigdy ponad 19% brutto', () => {
    let seed = 20261225
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)]
    for (let n = 0; n < 400; n++) {
      const tx: Tx[] = [], days: string[] = []
      for (let m = 2; m <= 11; m += 1 + Math.floor(rnd() * 3)) {
        const day = `2026-${String(m).padStart(2, '0')}-10`
        days.push(day); tx.push(div(`${day}T10:00:00`, 100))
        const taken = pick([0, 15, 15, 30])
        if (taken) tx.push(wht(`${day}T10:00:01`, taken))
      }
      const base = total(tx), gross = engine(tx).dividends(2026)[0].gross
      expect(base, `historia ${n}`).toBeLessThanOrEqual(+(0.19 * gross).toFixed(2))
      const day = pick(days), x = pick([15, 30, 7.5])
      const more = [...tx, wht(`${day}T11:00:00`, x), wht(`${day}T11:00:01`, -x)]
      expect(total(more), `historia ${n} z parą ${x} w dniu ${day}`).toBe(base)
    }
  })
  it('storno dywidendy bez wcześniejszej wypłaty liczy się w swoim dniu (jak dotąd)', () => {
    expect(engine([div('2026-03-02', 100), div('2026-03-02', -40)]).dividends(2026)[0]).toMatchObject({ gross: 60, due: 60 * 0.19 })
  })
})
