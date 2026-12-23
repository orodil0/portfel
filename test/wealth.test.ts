/** Majątek netto M1: oszczędności – czysta logika (salda z datą, dostępne środki, lokaty, szacunek odsetek, kontrola wpisu). Dane zmyślone. */
import { describe, expect, it } from 'vitest'
import { balanceAt, daysSinceUpdate, isLocked, isMatured, isStale, latest, savingsSummary, wealthProblems, withBalance, withoutBalance, yearlyInterest, type Saving } from '../src/core/wealth'

const s = (over: Partial<Saving> = {}): Saving => ({ id: 'a', kind: 'saving', type: 'konto oszczędnościowe', name: 'Konto', currency: 'PLN', balances: [{ date: '2026-12-01', amount: 25_000 }], ...over })
const TODAY = '2026-12-19'

describe('saldo z datą', () => {
  const k = s({ balances: [{ date: '2026-11-01', amount: 10_000 }, { date: '2026-09-01', amount: 8_000 }, { date: '2026-12-01', amount: 25_000 }] })
  it('ostatni wpis jest saldem bieżącym, niezależnie od kolejności zapisów', () => { expect(latest(k)).toEqual({ date: '2026-12-01', amount: 25_000 }) })
  it('saldo na dzień to ostatni wpis nie późniejszy niż ten dzień; przed pierwszym wpisem salda nie ma', () => {
    expect(balanceAt(k, '2026-11-30')!.amount).toBe(10_000)
    expect(balanceAt(k, '2026-11-01')!.amount).toBe(10_000)
    expect(balanceAt(k, '2026-08-31')).toBeNull()
  })
  it('wpis z tego samego dnia zastępuje poprzedni, historia zostaje posortowana', () => {
    const n = withBalance(k, { date: '2026-11-01', amount: 11_000 })
    expect(n.balances).toEqual([{ date: '2026-09-01', amount: 8_000 }, { date: '2026-11-01', amount: 11_000 }, { date: '2026-12-01', amount: 25_000 }])
    expect(withoutBalance(n, '2026-12-01').balances).toHaveLength(2)
    expect(k.balances).toHaveLength(3) // wejście bez zmian
  })
})

describe('przypomnienie o aktualizacji i lokaty', () => {
  it('saldo starsze niż 31 dni jest do aktualizacji; dokładnie 31 dni jeszcze nie; puste konto nie przypomina', () => {
    expect(daysSinceUpdate(s(), TODAY)).toBe(18)
    expect(isStale(s({ balances: [{ date: '2026-11-18', amount: 1 }] }), TODAY)).toBe(false) // 31 dni
    expect(isStale(s({ balances: [{ date: '2026-11-17', amount: 1 }] }), TODAY)).toBe(true)  // 32 dni
    expect(isStale(s({ balances: [{ date: '2026-01-01', amount: 0 }] }), TODAY)).toBe(false)
  })
  it('lokata jest zablokowana do dnia końca włącznie; po terminie liczy się jako dostępna', () => {
    const l = (until?: string) => s({ type: 'lokata', until })
    expect(isLocked(l('2027-03-31'), TODAY)).toBe(true)
    expect(isLocked(l(TODAY), TODAY)).toBe(true)
    expect(isLocked(l('2026-12-18'), TODAY)).toBe(false)
    expect(isMatured(l('2026-12-18'), TODAY)).toBe(true)
    expect(isLocked(l(), TODAY)).toBe(true) // bez terminu: nie zakładamy, że jest dostępna
    expect(isLocked(s({ until: '2027-03-31' }), TODAY)).toBe(false) // termin przy koncie nic nie znaczy
  })
  it('szacunek odsetek: saldo × oprocentowanie, po podatku 19%', () => {
    expect(yearlyInterest(s({ rate: 5 }))).toEqual({ gross: 1250, net: 1012.5 })
    expect(yearlyInterest(s())).toBeNull()
  })
})

describe('zestawienie oszczędności', () => {
  const items = [
    s({ id: 'a', name: 'Konto', rate: 5 }),
    s({ id: 'b', name: 'Lokata', type: 'lokata', until: '2027-03-31', balances: [{ date: '2026-10-01', amount: 40_000 }], rate: 6 }),
    s({ id: 'c', name: 'Euro', type: 'konto osobiste', currency: 'EUR', balances: [{ date: '2026-12-10', amount: 1_000 }] }),
    s({ id: 'd', name: 'Portfel', type: 'gotówka', balances: [{ date: '2026-12-15', amount: 500 }] }),
  ]
  it('dostępne = konta i gotówka przeliczone na zł; lokaty osobno; odsetki tylko z wpisów z oprocentowaniem', () => {
    const r = savingsSummary(items, TODAY, c => c === 'EUR' ? 4.25 : null)
    expect(r.available).toBe(25_000 + 4_250 + 500)
    expect(r.locked).toBe(40_000)
    expect(r.total).toBe(69_750)
    expect(r.interestNet).toBe(1012.5 + 1944)
    expect(r.unconverted).toEqual([])
    expect(r.stale.map(x => x.item.name)).toEqual(['Lokata']) // saldo z 1.10, 79 dni
    expect(r.rows.map(x => x.item.name)).toEqual(['Konto', 'Euro', 'Portfel', 'Lokata']) // dostępne malejąco, lokaty na końcu
  })
  it('wpis bez kursu waluty zostaje poza sumami i jest wymieniony osobno (bez kursu 0 ani 1)', () => {
    const r = savingsSummary(items, TODAY, () => null)
    expect(r.available).toBe(25_500)
    expect(r.unconverted.map(x => x.item.name)).toEqual(['Euro'])
    expect(r.rows.find(x => x.item.id === 'c')!.pln).toBeNull()
  })
  it('zestawienie na dzień wcześniejszy bierze saldo z tamtego dnia; wpis bez salda liczy się jako zero', () => {
    const r = savingsSummary(items, '2026-12-05', () => 4)
    expect(r.available).toBe(25_000) // euro i gotówka wpisane później
    expect(r.rows.find(x => x.item.id === 'c')).toMatchObject({ amount: 0, asOf: null })
  })
})

describe('kontrola wpisu (zapis i kopia zapasowa)', () => {
  it('poprawny wpis przechodzi', () => { expect(wealthProblems(s({ bank: 'Bank', rate: 5.5, type: 'lokata', until: '2027-03-31' }))).toEqual([]) })
  it.each([
    ['brak identyfikatora', { id: '' }],
    ['nieznany rodzaj wpisu', { kind: 'jacht' }],
    ['nieznany rodzaj oszczędności', { type: 'obligacje' }],
    ['brak nazwy', { name: '  ' }],
    ['błędna waluta', { currency: 'zł' }],
    ['oprocentowanie poza zakresem', { rate: 120 }],
    ['błędna data końca lokaty', { until: '31.03.2027' }],
    ['brak historii sald', { balances: undefined }],
    ['saldo nr 1', { balances: [{ date: '2026-13-01', amount: 1 }] }],
    ['saldo nr 1', { balances: [{ date: '2026-12-01', amount: -1 }] }],
    ['saldo nr 1', { balances: [{ date: '2026-12-01', amount: NaN }] }],
    ['drugi wpis z dnia', { balances: [{ date: '2026-12-01', amount: 1 }, { date: '2026-12-01', amount: 2 }] }],
  ] as [string, object][])('%s', (msg, over) => { expect(wealthProblems({ ...s(), ...over }).join('; ')).toContain(msg) })
  it('wiersz, który nie jest obiektem', () => { expect(wealthProblems(null)).toEqual(['zły format']); expect(wealthProblems([])).toEqual(['zły format']) })
})
