/** A14 (limity IKE/IKZE: przelewy, zwroty nadpłaty, lata 2019–2023) i A06 (kolejność IKE i IKZE). Dane fikcyjne, wszystko w PLN. */
import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { allocate, asTaxable, contributions, limitFor, paidDetail, savings, wrapperFlows, wrapperOrder, LIMITS } from '../src/core/wrappers'
import { SETTINGS } from '../src/core/backup'
import type { Account, Tx } from '../src/core/types'

const acc = (key: string, wrapper: Account['wrapper']): Account => ({ key, broker: key.split('|')[0], number: key.split('|')[1], label: key, wrapper })
const accounts = new Map([acc('B|1', 'Zwykły'), acc('B|2', 'IKE'), acc('B|3', 'IKZE'), acc('B|4', 'IKE')].map(a => [a.key, a]))
const base = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const fx = new FX({}, {})
const engine = (tx: Tx[]) => new TaxEngine(tx.map((t, i) => ({ id: i + 1, ...t })), accounts, fx, new Map(), [])
const row = (e: TaxEngine, w: 'IKE' | 'IKZE', year: number, marks = {}, manual = {}) => contributions(e, year, false, manual, marks).find(r => r.wrapper === w)!
const sv = (e: TaxEngine, tx: Tx[], marks = {}, manual = {}, rate = 0.12) => savings(e, new TaxEngine(tx.map((t, i) => ({ id: i + 1, ...t })), asTaxable(accounts), fx, new Map(), []), rate, [], manual, false, marks)

describe('A14: wykorzystanie limitu IKE i IKZE', () => {
  it('przelew 20 000 zł na IKE bez klasyfikacji: wykorzystanie 20 000 zł z dopiskiem „do potwierdzenia (1)”; oznaczony jako przeniesienie: 0 zł; jako wpłata: 20 000 zł bez dopisku', () => {
    const e = engine([{ ...base, account: 'B|2', date: '2026-02-01', type: 'TRANSFER', amount: 20000 }])
    expect(row(e, 'IKE', 2026)).toMatchObject({ paid: 20000, pending: 1, pendingAmount: 20000, left: 8260 })
    expect(wrapperFlows(e, 'IKE', 2026)).toMatchObject([{ key: 'id:1', kind: 'przelew', pln: 20000 }])
    expect(row(e, 'IKE', 2026, { 'id:1': 'przeniesienie' })).toMatchObject({ paid: 0, pending: 0, left: 28260 })
    expect(row(e, 'IKE', 2026, { 'id:1': 'wpłata' })).toMatchObject({ paid: 20000, pending: 0 })
  })

  it('przelew na IKZE bez decyzji liczy się do limitu, ale nie do odliczenia; po oznaczeniu „wpłata” daje zwrot', () => {
    const tx: Tx[] = [{ ...base, account: 'B|3', date: '2026-02-01', type: 'TRANSFER', amount: 5000 }]
    const e = engine(tx)
    expect(paidDetail(e, 'IKZE', 2026)).toEqual({ used: 5000, deductible: 0, pending: 1, pendingAmount: 5000 })
    expect(sv(e, tx).ikzeRefund).toBe(0)
    expect(sv(e, tx, { 'id:1': 'wpłata' }).ikzeRefund).toBeCloseTo(600)
    expect(sv(e, tx, { 'id:1': 'przeniesienie' }).ikzeRefund).toBe(0)
  })

  it('przelew między dwoma rachunkami IKE (para w tym samym opakowaniu) nie jest wpłatą i nie wymaga decyzji; przelew wychodzący nie obniża wykorzystania', () => {
    const e = engine([
      { ...base, account: 'B|2', date: '2026-01-05', type: 'DEPOSIT', amount: 10000 },
      { ...base, account: 'B|2', date: '2026-02-01', type: 'TRANSFER', amount: -3000 },
      { ...base, account: 'B|4', date: '2026-02-01', type: 'TRANSFER', amount: 3000 }])
    expect(row(e, 'IKE', 2026)).toMatchObject({ paid: 10000, pending: 0 })
    expect(wrapperFlows(e, 'IKE', 2026)).toEqual([])
  })

  it('wpłata ujemna (dane sprzed kontroli) nie obniża wykorzystania; wypłata oznaczona „zwrot nadpłaty” obniża je, zwykła wypłata nie', () => {
    const e = engine([
      { ...base, account: 'B|2', date: '2026-01-05', type: 'DEPOSIT', amount: 30000 },
      { ...base, account: 'B|2', date: '2026-01-06', type: 'DEPOSIT', amount: -2000 },
      { ...base, account: 'B|2', date: '2026-03-01', type: 'WITHDRAWAL', amount: -1740 }])
    expect(row(e, 'IKE', 2026)).toMatchObject({ paid: 30000, over: 1740 })
    expect(wrapperFlows(e, 'IKE', 2026)).toMatchObject([{ key: 'id:3', kind: 'wypłata', pln: 1740 }])
    expect(row(e, 'IKE', 2026, { 'id:3': 'zwrot nadpłaty' })).toMatchObject({ paid: 28260, over: 0, left: 0 })
    // oznaczenie nie pasujące do rodzaju operacji jest ignorowane
    expect(row(e, 'IKE', 2026, { 'id:3': 'przeniesienie' }).paid).toBe(30000)
  })

  it('limity 2019–2023; przed 2021 r. działalność ma zwykły limit IKZE', () => {
    expect([2019, 2020, 2021, 2022, 2023].map(y => [LIMITS[y].IKE, LIMITS[y].IKZE, LIMITS[y].IKZE_JDG])).toEqual([
      [14295, 5718, 5718], [15681, 6272.4, 6272.4], [15777, 6310.8, 9466.2], [17766, 7106.4, 10659.6], [20805, 8322, 12483]])
    for (const y of [2019, 2020, 2021, 2022, 2023]) { expect(LIMITS[y].IKZE).toBeCloseTo(LIMITS[y].IKE * 0.4); if (y >= 2021) expect(LIMITS[y].IKZE_JDG).toBeCloseTo(LIMITS[y].IKE * 0.6) }
    expect(limitFor('IKZE', 2018, false)).toBeNull()
  })

  it('IKZE 2023, wpłaty 9000 zł, bez działalności: odliczenie 8322 zł', () => {
    const tx: Tx[] = [{ ...base, account: 'B|3', date: '2023-05-01', type: 'DEPOSIT', amount: 9000 }]
    const y = sv(engine(tx), tx).years.find(r => r.year === 2023)!
    expect(y).toMatchObject({ ikzePaid: 9000, ikzeDeductible: 8322 })
    expect(y.ikzeRefund).toBeCloseTo(998.64)
    expect(y.noLimit).toBeUndefined()
  })

  it('IKZE 2018, wpłaty 5000 zł: zwrot 0 i znacznik braku limitu (dawniej liczony bez ograniczenia)', () => {
    const tx: Tx[] = [{ ...base, account: 'B|3', date: '2018-05-01', type: 'DEPOSIT', amount: 5000 }]
    expect(sv(engine(tx), tx).years.find(r => r.year === 2018)).toMatchObject({ ikzePaid: 5000, ikzeDeductible: 0, ikzeRefund: 0, noLimit: true })
    expect(sv(engine(tx), tx, {}, { 'IKZE|2018': 4000 }).years.find(r => r.year === 2018)).toMatchObject({ ikzeRefund: 0, noLimit: true })
  })

  it('kwota wpisana ręcznie zastępuje historię razem z dopiskiem o przelewach', () => {
    const e = engine([{ ...base, account: 'B|2', date: '2026-02-01', type: 'TRANSFER', amount: 20000 }])
    expect(row(e, 'IKE', 2026, {}, { 'IKE|2026': 5000 })).toMatchObject({ paid: 5000, imported: 20000, pending: 0, manual: 5000 })
  })

  it('kopia zapasowa: oznaczenia przelewów i lata do emerytury są sprawdzane', () => {
    expect(SETTINGS.wrapperFlows({ 'id:1': 'wpłata', 'xtb:1:2': 'przeniesienie', 'id:3': 'zwrot nadpłaty' })).toBe(true)
    expect(SETTINGS.wrapperFlows({ 'id:1': 'inne' })).toBe(false)
    expect([20, 1, 60].every(v => SETTINGS.retireYears(v))).toBe(true)
    expect([0, 61, 2.5, '20'].some(v => SETTINGS.retireYears(v))).toBe(false)
  })
})

describe('A06: kolejność wpłat IKE i IKZE zależy od stawki i horyzontu', () => {
  it('stawka 8,5%, 20 lat, 30 000 zł w 2026 r., bez działalności: IKE 28 260 zł, potem IKZE 1740 zł', () => {
    const a = allocate(30000, 2026, false, {}, 0.3, 0, 0.085, 20)
    expect(a.map(x => [x.wrapper, x.amount])).toEqual([['IKE', 28260], ['IKZE', 1740]])
    expect(a[0].why).toMatch(/przy stawce 8,5% i 20 latach z 1000 zł: IKE 4660,96 zł, IKZE 45\d\d,\d\d zł/)
  })
  it('stawka 32%, te same dane: IKZE 11 304 zł, potem IKE 18 696 zł', () => {
    expect(allocate(30000, 2026, false, {}, 0.3, 0, 0.32, 20).map(x => [x.wrapper, x.amount])).toEqual([['IKZE', 11304], ['IKE', 18696]])
  })
  it('stawka 0: IKZE bez zwrotu, IKE pierwsze, z wyjaśnieniem', () => {
    const a = allocate(30000, 2026, false, {}, 0.3, 0, 0, 20)
    expect(a.map(x => x.wrapper)).toEqual(['IKE', 'IKZE'])
    expect(a[1].why).toMatch(/bez dochodu do odliczenia nie ma zwrotu/)
    expect(wrapperOrder(0, 20)).toMatchObject({ first: 'IKE', negligible: false })
  })
  it('granica: IKZE pierwsze dopiero przy przewadze ponad 0,5%; w przedziale ±0,5% IKE pierwsze z opisem „różnica pomijalna”', () => {
    // szukamy stawki, przy której wyniki są niemal równe (20 lat)
    let lo = 0.085, hi = 0.19
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2, o = wrapperOrder(mid, 20); if (o.ikze < o.ike) lo = mid; else hi = mid }
    const even = wrapperOrder(hi, 20)
    expect(even).toMatchObject({ first: 'IKE', negligible: true })
    expect(allocate(30000, 2026, false, {}, 0, 0, hi, 20)[0].why).toMatch(/różnica pomijalna/)
    expect(wrapperOrder(hi + 0.02, 20)).toMatchObject({ first: 'IKZE', negligible: false })
    expect(wrapperOrder(hi - 0.02, 20)).toMatchObject({ first: 'IKE', negligible: false })
  })
  it('po odjęciu wcześniejszych wpłat i z OKI od 2027 r. kolejność dalsza bez zmian', () => {
    const a = allocate(100000, 2027, false, { IKE: 30099, IKZE: 2039.6 }, 0.3, 0, 0.32, 20)
    expect(a.map(x => x.wrapper)).toEqual(['IKZE', 'OKI', 'Zwykły'])
    expect(a[0].amount).toBeCloseTo(10000)
  })
})

/** #195 wariant B: zapisana decyzja o przelewie ma pierwszeństwo przed podpowiedzią pary; para w tej samej walucie wymaga dwóch rachunków. */
describe('#195: decyzja o wpłacie nie znika po dopisaniu podobnego wypływu', () => {
  const day = (n: number) => `2026-02-${String(1 + n).padStart(2, '0')}`
  const marks = { 'id:1': 'wpłata' as const }
  for (const [w, key, other] of [['IKE', 'B|2', 'B|4'], ['IKZE', 'B|3', 'B|5']] as const) for (const n of [1, 3, 4]) {
    it(`${w}: wpływ 5000 oznaczony „wpłata” i wypływ 5000 z tego samego rachunku ${n} dni później – wpłacono 5000 zł, decyzja widoczna`, () => {
      const tx: Tx[] = [{ ...base, account: key, date: day(0), type: 'TRANSFER', amount: 5000 }, { ...base, account: key, date: day(n), type: 'TRANSFER', amount: -5000 }]
      const e = engine(tx)
      expect(row(e, w, 2026, marks)).toMatchObject({ paid: 5000, pending: 0 })
      expect(wrapperFlows(e, w, 2026, marks)).toEqual([{ key: 'id:1', date: day(0), account: key, label: key, pln: 5000, kind: 'przelew', mark: 'wpłata' }])
      if (w === 'IKZE') expect(sv(e, tx, marks).ikzeRefund).toBeCloseTo(600)
      // bez decyzji: ten sam rachunek to nie para – przelew czeka na potwierdzenie i liczy się do limitu
      expect(row(e, w, 2026)).toMatchObject({ paid: 5000, pending: 1 })
    })
    it(`${w}: wypływ 5000 z INNEGO rachunku tego opakowania ${n} dni później – decyzja zostaje, a przy przelewie ${n <= 3 ? 'jest' : 'nie ma'} informacji o możliwej parze`, () => {
      const all = new Map([...accounts, ['B|5', acc('B|5', 'IKZE')]])
      const e = new TaxEngine([{ ...base, account: key, date: day(0), type: 'TRANSFER', amount: 5000 }, { ...base, account: other, date: day(n), type: 'TRANSFER', amount: -5000 }].map((t, i) => ({ id: i + 1, ...t })) as Tx[], all, fx, new Map(), [])
      const f = wrapperFlows(e, w, 2026, marks)
      expect(f).toMatchObject([{ key: 'id:1', mark: 'wpłata', pln: 5000 }])
      expect(f[0].pair).toEqual(n <= 3 ? { date: day(n), label: other, pln: 5000, lost: [] } : undefined)
      expect(contributions(e, 2026, false, {}, marks).find(r => r.wrapper === w)).toMatchObject({ paid: 5000, pending: 0 })
      // poprawienie błędnego oznaczenia: bez decyzji obie strony łączą się w przelew wewnętrzny (do 3 dni)
      expect(wrapperFlows(e, w, 2026)).toHaveLength(n <= 3 ? 0 : 1)
    })
  }

  for (const w of ['IKE', 'IKZE'] as const) it(`${w}: dwa wpływy i dwa wypływy – wskazówka podaje wypływ, z którym przelew naprawdę się połączy, i wpływ, który straci parę`, () => {
    const keys = ['W|A', 'W|B', 'W|C', 'W|D']
    const all = new Map(keys.map(k => [k, acc(k, w)]))
    const tx = [{ account: 'W|C', date: '2026-02-01', amount: -5000 }, { account: 'W|A', date: '2026-02-03', amount: 5000 },
      { account: 'W|B', date: '2026-02-04', amount: -5000 }, { account: 'W|D', date: '2026-02-05', amount: 5000 }]
      .map((t, i) => ({ ...base, ...t, type: 'TRANSFER', id: i + 1 })) as Tx[]
    const e = new TaxEngine(tx, all, fx, new Map(), [])
    const hint = wrapperFlows(e, w, 2026, { 'id:2': 'wpłata' })[0].pair!
    expect(hint).toEqual({ date: '2026-02-04', label: 'W|B', pln: 5000, lost: [{ date: '2026-02-05', label: 'W|D', pln: 5000 }] })
    // po zdjęciu decyzji dokładnie to się dzieje: A łączy się z B, a D czeka na potwierdzenie
    expect(wrapperFlows(e, w, 2026)).toMatchObject([{ account: 'W|D', kind: 'przelew' }])
  })

  it('dwa podobne wpływy na podkonto 1 (pierwszy oznaczony „wpłata”) i wypływ z podkonta 2: wpłata zostaje z decyzją, parę tworzy drugi wpływ', () => {
    const e = engine([
      { ...base, account: 'B|2', date: '2026-02-01', type: 'TRANSFER', amount: 5000 },
      { ...base, account: 'B|2', date: '2026-02-02', type: 'TRANSFER', amount: 5000 },
      { ...base, account: 'B|4', date: '2026-02-02', type: 'TRANSFER', amount: -5000 }])
    // wskazówka zapowiada też skutek: po zdjęciu decyzji pierwszy wpływ zabierze wypływ, a drugi zostanie bez pary
    expect(wrapperFlows(e, 'IKE', 2026, marks)).toEqual([{ key: 'id:1', date: '2026-02-01', account: 'B|2', label: 'B|2', pln: 5000, kind: 'przelew', mark: 'wpłata',
      pair: { date: '2026-02-02', label: 'B|4', pln: 5000, lost: [{ date: '2026-02-02', label: 'B|2', pln: 5000 }] } }])
    expect(row(e, 'IKE', 2026, marks)).toMatchObject({ paid: 5000, pending: 0 })
  })

  it('oznaczona wpłata na podkonto 1, potem prawdziwy transfer 1 → 2: wpłacono 5000 zł, transfer wewnętrzny bez pytania', () => {
    const e = engine([
      { ...base, account: 'B|2', date: '2026-02-01', type: 'TRANSFER', amount: 5000 },
      { ...base, account: 'B|2', date: '2026-02-02', type: 'TRANSFER', amount: -5000 },
      { ...base, account: 'B|4', date: '2026-02-02', type: 'TRANSFER', amount: 5000 }])
    expect(wrapperFlows(e, 'IKE', 2026, marks)).toMatchObject([{ key: 'id:1', mark: 'wpłata' }])
    expect(wrapperFlows(e, 'IKE', 2026, marks)[0].pair).toBeUndefined()
    expect(row(e, 'IKE', 2026, marks)).toMatchObject({ paid: 5000, pending: 0 })
  })

  it('przeniesienie z innej instytucji też zostaje po podobnym wypływie: 0 zł do limitu, decyzja widoczna', () => {
    const e = engine([{ ...base, account: 'B|2', date: '2026-02-01', type: 'TRANSFER', amount: 5000 }, { ...base, account: 'B|2', date: '2026-02-02', type: 'TRANSFER', amount: -5000 }])
    expect(wrapperFlows(e, 'IKE', 2026, { 'id:1': 'przeniesienie' })).toMatchObject([{ key: 'id:1', mark: 'przeniesienie' }])
    expect(row(e, 'IKE', 2026, { 'id:1': 'przeniesienie' })).toMatchObject({ paid: 0, pending: 0 })
  })
})
