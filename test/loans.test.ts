/** Majątek netto M2: harmonogram kredytu – raty równe i malejące, zmiany stopy, nadpłaty, saldo ręczne. Dane zmyślone. */
import { describe, expect, it } from 'vitest'
import { addMonths, annuity, loanProblems, loanState, loansSummary, schedule, type Loan } from '../src/core/loans'
import { wealthProblems } from '../src/core/wealth'

const loan = (over: Partial<Loan> = {}): Loan => ({ id: 'k', kind: 'loan', type: 'hipoteczny', name: 'Kredyt', currency: 'PLN', principal: 400_000, start: '2022-06-01', months: 300,
  rates: [{ from: '2022-06-01', rate: 7.2 }], installments: 'równe', overpayments: [], balances: [], ...over })
const sum = (xs: number[]) => Math.round(xs.reduce((s, x) => s + x, 0) * 100) / 100

describe('daty rat', () => {
  it('ten sam dzień miesiąca, skrócony do końca krótszego miesiąca, bez dryfu', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2026-01-31', 2)).toBe('2026-03-31')
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29')
    expect(addMonths('2026-11-15', 2)).toBe('2027-01-15')
    expect(addMonths('2026-03-15', -3)).toBe('2025-12-15')
  })
})

describe('raty równe', () => {
  const rows = schedule(loan())
  it('rata = K × r ÷ (1 − (1 + r)^−n); 400 000 zł, 7,2%, 300 miesięcy', () => {
    const r = 0.072 / 12, a = 400_000 * r / (1 - (1 + r) ** -300)
    expect(annuity(400_000, r, 300)).toBeCloseTo(a, 8)
    expect(rows[0]).toMatchObject({ n: 1, date: '2022-07-01', payment: Math.round(a * 100) / 100, interest: 2400, balance: Math.round((400_000 - (Math.round(a * 100) / 100 - 2400)) * 100) / 100 })
    expect(rows[0].payment).toBeCloseTo(2878.35, 1)
  })
  it('300 rat, wszystkie równe poza ostatnią wyrównującą grosze; kapitał sumuje się do kwoty kredytu, saldo końcowe 0', () => {
    expect(rows).toHaveLength(300)
    expect(new Set(rows.slice(0, -1).map(x => x.payment)).size).toBe(1)
    expect(Math.abs(rows[299].payment - rows[0].payment)).toBeLessThan(5)
    expect(sum(rows.map(x => x.capital))).toBe(400_000)
    expect(rows[299]).toMatchObject({ balance: 0, date: '2047-06-01' })
    for (const x of rows) expect(x.payment).toBe(Math.round((x.capital + x.interest) * 100) / 100)
  })
  it('stopa 0%: rata = kwota ÷ liczba rat', () => {
    const z = schedule(loan({ principal: 12_000, months: 12, rates: [{ from: '2022-06-01', rate: 0 }] }))
    expect(z.map(x => x.payment)).toEqual(Array(12).fill(1000))
    expect(z[11].balance).toBe(0)
  })
})

describe('raty malejące', () => {
  const rows = schedule(loan({ principal: 120_000, months: 120, rates: [{ from: '2022-06-01', rate: 6 }], installments: 'malejące' }))
  it('stała część kapitałowa, odsetki od malejącego salda', () => {
    expect(rows).toHaveLength(120)
    expect(rows.every(x => x.capital === 1000)).toBe(true)
    expect(rows[0]).toMatchObject({ interest: 600, payment: 1600 })
    expect(rows[1]).toMatchObject({ interest: 595, payment: 1595 })
    expect(sum(rows.map(x => x.interest))).toBe(36_300) // 600 × 121 ÷ 2
    expect(rows[119].balance).toBe(0)
  })
})

describe('zmiana oprocentowania', () => {
  it('od dnia płatności: kolejna rata liczona od nowa na pozostały okres, koniec spłaty bez zmian', () => {
    const rows = schedule(loan({ principal: 100_000, months: 24, start: '2025-01-10', rates: [{ from: '2025-01-10', rate: 6 }, { from: '2025-07-10', rate: 9 }] }))
    expect(rows).toHaveLength(24)
    const k6 = rows[5].balance
    expect(rows[5].rate).toBe(6)
    expect(rows[6]).toMatchObject({ rate: 9, interest: Math.round(k6 * 0.09 / 12 * 100) / 100, payment: Math.round(annuity(k6, 0.09 / 12, 18) * 100) / 100 })
    expect(rows[6].payment).toBeGreaterThan(rows[5].payment)
    expect(rows[23]).toMatchObject({ balance: 0, date: '2027-01-10' })
  })
  it('w środku okresu: odsetki proporcjonalnie do dni przed zmianą i po niej, nowa rata od następnego okresu', () => {
    // okres 10.07–10.08 ma 31 dni: 5 dni po 6%, 26 dni po 9%
    const rows = schedule(loan({ principal: 100_000, months: 24, start: '2025-01-10', rates: [{ from: '2025-01-10', rate: 6 }, { from: '2025-07-15', rate: 9 }] }))
    const k = rows[5].balance
    expect(rows[6].interest).toBeCloseTo(k * (0.06 * 5 + 0.09 * 26) / 31 / 12, 1)
    expect(rows[6].payment).toBe(rows[5].payment)
    expect(rows[7].payment).toBe(Math.round(annuity(rows[6].balance, 0.09 / 12, 17) * 100) / 100)
    expect(rows[23].balance).toBe(0)
  })
})

describe('nadpłaty', () => {
  const base = loan({ principal: 100_000, months: 60, start: '2025-01-10', rates: [{ from: '2025-01-10', rate: 6 }] })
  const plain = schedule(base)
  it('skrócenie okresu: rata bez zmian, mniej rat, mniej odsetek', () => {
    const rows = schedule({ ...base, overpayments: [{ date: '2025-07-10', amount: 20_000, effect: 'okres' }] })
    expect(rows.length).toBeLessThan(60)
    expect(rows.slice(0, -1).every(x => x.payment === plain[0].payment)).toBe(true)
    expect(rows[rows.length - 1].balance).toBe(0)
    expect(sum(rows.map(x => x.capital))).toBe(80_000)
    expect(sum(rows.map(x => x.interest))).toBeLessThan(sum(plain.map(x => x.interest)))
    // liczba rat po nadpłacie wynika z salda: n = ln(A ÷ (A − K × r)) ÷ ln(1 + r)
    const k = rows[5].balance, a = plain[0].payment, r = 0.005
    expect(rows.length).toBe(6 + Math.ceil(Math.log(a / (a - k * r)) / Math.log(1 + r)))
  })
  it('niższa rata: okres bez zmian, rata od nowa od salda po nadpłacie', () => {
    const rows = schedule({ ...base, overpayments: [{ date: '2025-07-10', amount: 20_000, effect: 'rata' }] })
    expect(rows).toHaveLength(60)
    // nadpłata w dniu szóstej raty: rata nr 6 liczona już od salda po nadpłacie na 55 pozostałych okresów
    expect(rows[5].payment).toBe(Math.round(annuity(plain[4].balance - 20_000, 0.005, 55) * 100) / 100)
    expect(rows[59].balance).toBe(0)
    expect(sum(rows.map(x => x.capital))).toBe(80_000)
  })
  it('nadpłata w środku okresu: odsetki od wyższego salda tylko do dnia nadpłaty', () => {
    // okres 10.06–10.07 ma 30 dni, nadpłata 25.06 (po 15 dniach)
    const rows = schedule({ ...base, overpayments: [{ date: '2025-06-25', amount: 20_000, effect: 'okres' }] })
    const k = plain[4].balance
    expect(rows[5].interest).toBeCloseTo((k * 15 + (k - 20_000) * 15) / 30 * 0.005, 1)
  })
  it('malejące ze skróceniem okresu: część kapitałowa bez zmian', () => {
    const d = { ...base, installments: 'malejące' as const, principal: 60_000, overpayments: [{ date: '2025-07-10', amount: 10_000, effect: 'okres' as const }] }
    const rows = schedule(d)
    expect(rows.slice(0, -1).every(x => x.capital === 1000)).toBe(true)
    expect(rows).toHaveLength(50)
  })
  it('nadpłata całości w środku okresu kończy kredyt: ostatnia pozycja to same odsetki do dnia spłaty', () => {
    const rows = schedule({ ...base, overpayments: [{ date: '2025-02-25', amount: 200_000, effect: 'okres' }] })
    expect(rows).toHaveLength(2)
    expect(rows[1]).toMatchObject({ capital: 0, balance: 0 })
    expect(rows[1].interest).toBeGreaterThan(0)
    expect(rows[1].payment).toBe(rows[1].interest)
  })
})

describe('saldo wpisane ręcznie wygrywa z wyliczeniem', () => {
  const base = loan({ principal: 100_000, months: 60, start: '2025-01-10', rates: [{ from: '2025-01-10', rate: 6 }] })
  const manual = { ...base, balances: [{ date: '2025-07-20', amount: 93_000 }] }
  it('od dnia wpisu saldo bieżące to wpisana kwota, a harmonogram liczy się dalej od niej do tego samego końca', () => {
    expect(loanState(base, '2025-07-25').balance).toBe(schedule(base)[5].balance)
    const s = loanState(manual, '2025-07-25')
    expect(s.balance).toBe(93_000)
    expect(s.manual).toEqual({ date: '2025-07-20', amount: 93_000 })
    expect(loanState(manual, '2025-07-19').balance).toBe(schedule(base)[5].balance) // przed wpisem: wyliczenie
    expect(s.rows).toHaveLength(60)
    expect(s.rows[59]).toMatchObject({ balance: 0, date: '2030-01-10' })
    expect(s.next!.date).toBe('2025-08-10')
    expect(s.next!.balance).toBeLessThan(93_000)
  })
  it('zobowiązanie bez harmonogramu (limit, karta): saldo tylko z wpisów', () => {
    const card = loan({ type: 'limit lub karta', principal: 5_000, start: '2026-01-01', months: undefined, rates: [], balances: [{ date: '2026-03-01', amount: 3_200 }, { date: '2026-02-01', amount: 4_100 }] })
    expect(loanProblems(card as any)).toEqual([])
    expect(schedule(card)).toEqual([])
    expect(loanState(card, '2026-01-15').balance).toBe(5_000)
    expect(loanState(card, '2026-02-15').balance).toBe(4_100)
    expect(loanState(card, '2026-12-19')).toMatchObject({ balance: 3_200, next: null, end: null, interestYear: 0 })
  })
})

describe('#207: saldo z banku w dniu raty to stan po racie (kolejność: nadpłata, rata, saldo)', () => {
  const k = (installments: Loan['installments'], rate: number, over: Partial<Loan> = {}) => loan({ principal: 1200, months: 12, start: '2025-01-01', rates: [{ from: '2025-01-01', rate }], installments, ...over })
  for (const type of ['równe', 'malejące'] as const) {
    it(`raty ${type}, 0%: saldo 1100 zł wpisane w dniu pierwszej raty zostaje 1100 zł, kolejne raty po 100 zł`, () => {
      const s = loanState(k(type, 0, { balances: [{ date: '2025-02-01', amount: 1100 }] }), '2025-02-01')
      expect(s.balance).toBe(1100)
      expect(s.manual).toEqual({ date: '2025-02-01', amount: 1100 })
      expect(s.next).toMatchObject({ date: '2025-03-01', payment: 100, balance: 1000 })
      expect(s.rows).toHaveLength(12)
      expect(loansSummary([k(type, 0, { balances: [{ date: '2025-02-01', amount: 1100 }] })], '2025-02-01', () => null).total).toBe(1100)
    })
    it(`raty ${type}, 0%: to samo saldo wpisane dzień później daje ten sam stan`, () => {
      expect(loanState(k(type, 0, { balances: [{ date: '2025-02-02', amount: 1100 }] }), '2025-02-02')).toMatchObject({ balance: 1100, next: { payment: 100 } })
    })
    it(`raty ${type}, 6%: potwierdzenie salda równego wyliczonemu nie zmienia zadłużenia ani żadnej kolejnej raty`, () => {
      const plain = schedule(k(type, 6))
      const confirmed = k(type, 6, { balances: [{ date: '2025-02-01', amount: plain[0].balance }] })
      expect(schedule(confirmed)).toEqual(plain)
      expect(loanState(confirmed, '2025-02-01').balance).toBe(plain[0].balance)
      expect(plain[0].balance).toBe(type === 'równe' ? 1102.72 : 1100)
    })
    it(`raty ${type}, 0%: nadpłata 300 zł i saldo 800 zł w dniu raty – zadłużenie 800 zł`, () => {
      const l = k(type, 0, { overpayments: [{ date: '2025-02-01', amount: 300, effect: 'rata' }], balances: [{ date: '2025-02-01', amount: 800 }] })
      expect(loanState(l, '2025-02-01').balance).toBe(800)
      expect(loanState(l, '2025-01-31').balance).toBe(1200) // stan wcześniejszy bez zmian
    })
    for (const rate of [0, 6]) {
      it(`raty ${type}, ${rate}%: dodatnie saldo w dniu ostatniej raty nie znika – zostaje do spłaty miesiąc później`, () => {
        const l = k(type, rate, { balances: [{ date: '2026-01-01', amount: 90 }] })
        const s = loanState(l, '2026-01-01')
        expect(s.balance).toBe(90)
        expect(s.next).toMatchObject({ date: '2026-02-01', capital: 90, balance: 0 })
        expect(loanState(l, '2026-02-01')).toMatchObject({ balance: 0, next: null })
      })
      it(`raty ${type}, ${rate}%: saldo 0 zł w dniu raty kończy spłatę`, () => {
        const s = loanState(k(type, rate, { balances: [{ date: '2025-06-01', amount: 0 }] }), '2025-06-01')
        expect(s).toMatchObject({ balance: 0, next: null })
        expect(s.rows).toHaveLength(5)
      })
    }
  }
  it('korekta w dniu raty: kolejne raty liczone od wpisanego salda, do pierwotnego końca spłaty', () => {
    const s = loanState(k('równe', 0, { balances: [{ date: '2025-02-01', amount: 550 }] }), '2025-02-01')
    expect(s.balance).toBe(550)
    expect(s.next).toMatchObject({ payment: 50 })
    expect(s.end).toBe('2026-01-01')
  })
})

describe('stan kredytu na dzień', () => {
  const k = loan({ principal: 100_000, months: 60, start: '2025-01-10', rates: [{ from: '2025-01-10', rate: 6 }] })
  const rows = schedule(k)
  it('saldo po ostatniej zapłaconej racie, najbliższa rata, odsetki zapłacone w roku i narastająco, koniec spłaty', () => {
    const s = loanState(k, '2026-03-09')
    expect(s.balance).toBe(rows[12].balance) // 13 rat: 10.02.2025–10.02.2026
    expect(s.next).toEqual(rows[13])
    expect(s.interestYear).toBe(sum(rows.slice(11, 13).map(x => x.interest))) // raty z 10.01 i 10.02.2026
    expect(s.interestPaid).toBe(sum(rows.slice(0, 13).map(x => x.interest)))
    expect(s.end).toBe('2030-01-10')
  })
  it('przed uruchomieniem saldo 0; w dniu raty rata jest już zapłacona; po końcu saldo 0 i brak kolejnej raty', () => {
    expect(loanState(k, '2025-01-09').balance).toBe(0)
    expect(loanState(k, '2025-01-10').balance).toBe(100_000)
    expect(loanState(k, '2025-02-10').balance).toBe(rows[0].balance)
    expect(loanState(k, '2031-01-01')).toMatchObject({ balance: 0, next: null })
  })
  it('zestawienie: suma sald i rat w złotych, waluta bez kursu poza sumą', () => {
    const chf = loan({ id: 'c', name: 'Frank', currency: 'CHF', principal: 10_000, months: 10, start: '2026-01-10', rates: [{ from: '2026-01-10', rate: 0 }] })
    const all = loansSummary([k, chf, { kind: 'saving' }], '2026-03-09', c => c === 'CHF' ? 4.5 : null)
    expect(all.rows.map(r => r.item.name)).toEqual(['Kredyt', 'Frank'])
    expect(all.total).toBe(sum([rows[12].balance, 9_000 * 4.5]))
    expect(all.monthly).toBe(sum([rows[13].payment, 1_000 * 4.5]))
    const none = loansSummary([k, chf], '2026-03-09', () => null)
    expect(none.total).toBe(rows[12].balance)
    expect(none.unconverted.map(r => r.item.name)).toEqual(['Frank'])
  })
})

describe('kontrola wpisu', () => {
  it('poprawny kredyt przechodzi kontrolę wspólną dla tabeli wealth', () => {
    expect(wealthProblems(loan({ overpayments: [{ date: '2026-03-15', amount: 20_000, effect: 'okres' }], balances: [{ date: '2026-06-01', amount: 350_000 }], collateral: 'n1' }))).toEqual([])
  })
  it.each([
    ['nieznany rodzaj zobowiązania', { type: 'leasing' }],
    ['kwota musi być większa od zera', { principal: 0 }],
    ['błędna data uruchomienia', { start: '01.06.2022' }],
    ['okres poza zakresem', { months: 0 }],
    ['okres poza zakresem', { months: 12.5 }],
    ['nieznany rodzaj rat', { installments: 'balonowe' }],
    ['harmonogram wymaga oprocentowania', { rates: [] }],
    ['oprocentowanie nr 1', { rates: [{ from: '2022-06-01', rate: -1 }] }],
    ['druga stopa od dnia', { rates: [{ from: '2022-06-01', rate: 5 }, { from: '2022-06-01', rate: 6 }] }],
    ['nadpłata nr 1', { overpayments: [{ date: '2026-03-15', amount: 0, effect: 'okres' }] }],
    ['nadpłata nr 1', { overpayments: [{ date: '2026-03-15', amount: 10, effect: 'inny' }] }],
    ['saldo ręczne nr 1', { balances: [{ date: '2026-03-15', amount: -1 }] }],
    ['błędne zabezpieczenie', { collateral: 5 }],
  ] as [string, object][])('%s', (msg, over) => { expect(wealthProblems({ ...loan(), ...over }).join('; ')).toContain(msg) })
})
