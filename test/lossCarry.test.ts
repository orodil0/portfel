/** A02: strata z lat ubiegłych – potwierdzenie, łańcuch odliczeń, odliczenie jednorazowe, kwoty z zeznań, migracja. Dane fikcyjne, wszystko w PLN. */
import { describe, it, expect } from 'vitest'
import { TaxEngine } from '../src/core/tax'
import { FX } from '../src/core/fx'
import { lossProblems, normLoss } from '../src/core/losses'
import { savings } from '../src/core/wrappers'
import type { Account, Loss, Tx } from '../src/core/types'

const acc = (key: string, wrapper: Account['wrapper'] = 'Zwykły'): Account => ({ key, broker: key.split('|')[0], number: key, label: key, wrapper })
const accounts = new Map([acc('Test|1'), acc('Inny|2'), acc('IKE|3', 'IKE')].map(a => [a.key, a]))
const b = { quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual' as const }
const fx = new FX({}, {})
/** Wynik `result` zł ze sprzedaży w roku `year` (dodatni = dochód, ujemny = strata): zakup i sprzedaż jednej sztuki. */
const result = (year: number, value: number, account = 'Test|1', tag = ''): Tx[] => [
  { ...b, account, date: `${year}-01-10`, type: 'BUY', symbol: `S${year}${tag}`, quantity: 1, price: 1_000_000 },
  { ...b, account, date: `${year}-06-10`, type: 'SELL', symbol: `S${year}${tag}`, quantity: 1, price: 1_000_000 + value }]
const engine = (tx: Tx[], losses: Loss[] = [], assumed = false) => new TaxEngine(tx, accounts, fx, new Map(), losses, {}, false, assumed)
const confirm = (e: TaxEngine, year: number): Loss => ({ year, amount: e.lossCandidates().get(year)!, origin: 'aplikacja', confirmedAmount: e.lossCandidates().get(year)! })

describe('A02: strata z historii wymaga potwierdzenia', () => {
  it('dowód audytu: strata 8000 zł z 2025 r., dochód 2026 r. 10 000 zł – przed potwierdzeniem odliczenie 0 i podatek 1900 zł z zapowiedzią 760 zł; po „Uwzględnij” odliczenie 4000, podstawa 6000, podatek 1140', () => {
    const tx = [...result(2025, -8000), ...result(2026, 10000)]
    const before = engine(tx)
    expect([...before.lossCandidates()]).toEqual([[2025, 8000]])
    const p = before.pit38(2026)
    expect([p.income, p.lossDeduction, p.base, p.taxSales]).toEqual([10000, 0, 10000, 1900])
    expect(p.lossPending).toEqual([{ year: 2025, amount: 8000, taxEffect: 760 }])
    expect(p.lossUsage).toEqual([])
    expect(before.lossTable(2026)).toMatchObject([{ lossYear: 2025, amount: 8000, origin: 'aplikacja', confirmed: false, taxEffect: 760, expiresAfter: 2030, partialFrom: '2025-01-10' }])
    const after = engine(tx, [confirm(before, 2025)])
    const q = after.pit38(2026)
    expect([q.lossDeduction, q.base, q.taxSales, q.lossPending.length]).toEqual([4000, 6000, 1140, 0])
    expect(q.lossUsage).toEqual([{ lossYear: 2025, amount: 8000, origin: 'aplikacja', usedThisYear: 4000, usedBefore: 0, left: 4000, expiresAfter: 2030 }])
  })

  it('zmiana historii po potwierdzeniu: kwota spada o 500 zł – strata wraca do „potwierdź ponownie”, odliczenie 0 do czasu potwierdzenia', () => {
    const tx = [...result(2025, -8000), ...result(2026, 10000)]
    const saved = confirm(engine(tx), 2025)
    const changed = [...tx, ...result(2025, 500, 'Test|1', 'b')] // import dokłada sprzedaż z zyskiem 500 zł
    const e = engine(changed, [saved])
    expect(e.lossCandidates().get(2025)).toBe(7500)
    const p = e.pit38(2026)
    expect([p.lossDeduction, p.taxSales]).toEqual([0, 1900])
    expect(p.lossPending).toEqual([{ year: 2025, amount: 7500, taxEffect: 712, changedFrom: 8000 }]) // podstawa 6250 zł → podatek 1188 zł zamiast 1900 zł
    expect(engine(changed, [confirm(e, 2025)]).pit38(2026).lossDeduction).toBe(3750)
  })

  it('różnica do 1 zł nie unieważnia potwierdzenia', () => {
    const tx = [...result(2025, -8000), ...result(2026, 10000)]
    expect(engine(tx, [{ year: 2025, amount: 8000.6, origin: 'aplikacja', confirmedAmount: 8000.6 }]).pit38(2026).lossDeduction).toBe(4000)
    expect(engine(tx, [{ year: 2025, amount: 8002, origin: 'aplikacja', confirmedAmount: 8002 }]).pit38(2026).lossDeduction).toBe(0)
  })

  it('wpis „zeznanie” zastępuje kandydata z tego roku i jest potwierdzony z definicji', () => {
    const tx = [...result(2025, -8000), ...result(2026, 10000)]
    const p = engine(tx, [{ year: 2025, amount: 12000, origin: 'zeznanie' }]).pit38(2026)
    expect([p.lossDeduction, p.base, p.lossPending.length]).toEqual([6000, 4000, 0])
    expect(p.lossUsage).toMatchObject([{ lossYear: 2025, amount: 12000, origin: 'zeznanie' }])
  })

  it('strata poniżej 1 zł jest pomijana; strata na rachunku IKE nie jest kandydatem', () => {
    expect([...engine([...result(2025, -0.5), ...result(2025, -5000, 'IKE|3')]).lossCandidates()]).toEqual([])
  })

  it('symulacja „gdyby wszystko było zwykłe” traktuje kandydatów jako potwierdzonych; bez strat wynik oszczędności się nie zmienia', () => {
    const tx = [...result(2025, -8000), ...result(2026, 10000)]
    expect(engine(tx, [], true).pit38(2026).lossDeduction).toBe(4000)
    const plain = [...result(2025, 3000), ...result(2026, 10000, 'IKE|3')]
    const real = engine(plain), hypoOld = new TaxEngine(plain, new Map([...accounts].map(([k, a]) => [k, { ...a, wrapper: 'Zwykły' as const }])), fx, new Map(), [])
    const hypoNew = new TaxEngine(plain, new Map([...accounts].map(([k, a]) => [k, { ...a, wrapper: 'Zwykły' as const }])), fx, new Map(), [], {}, false, true)
    expect(savings(real, hypoNew, 12, [])).toEqual(savings(real, hypoOld, 12, []))
    expect(savings(real, hypoNew, 12, []).years.find(y => y.year === 2026)!.sales).toBe(1900)
  })
})

describe('A02: łańcuch odliczeń rok po roku', () => {
  const filed = (year: number, amount: number, extra: Partial<Loss> = {}): Loss => ({ year, amount, origin: 'zeznanie', ...extra })

  it('przeniesienie: strata 10 000 zł z 2022 r., dochody 3000 (2023), 8000 (2024), 8000 (2025) – odliczenia 3000, 5000, 2000; w 2026 r. zostało 0', () => {
    const e = engine([...result(2023, 3000), ...result(2024, 8000), ...result(2025, 8000), ...result(2026, 5000)], [filed(2022, 10000)])
    expect([2023, 2024, 2025, 2026].map(y => e.pit38(y).lossDeduction)).toEqual([3000, 5000, 2000, 0])
    expect(e.pit38(2026).lossUsage).toEqual([{ lossYear: 2022, amount: 10000, origin: 'zeznanie', usedThisYear: 0, usedBefore: 10000, left: 0, expiresAfter: 2027 }])
  })

  it('wygaśnięcie: strata 10 000 zł z 2020 r., brak dochodu w 2021–2025 – w 2026 r. odliczenie 0, wiersz „wygasła po 2025”', () => {
    const e = engine(result(2026, 20000), [filed(2020, 10000)])
    expect(e.pit38(2026).lossDeduction).toBe(0)
    expect(e.pit38(2026).lossUsage).toEqual([])
    expect(e.lossTable(2026)).toMatchObject([{ lossYear: 2020, expired: true, expiresAfter: 2025, left: 10000, usedBefore: 0 }])
    // rok wcześniej strata jeszcze działała
    expect(engine(result(2025, 20000), [filed(2020, 10000)]).pit38(2025).lossDeduction).toBe(5000)
  })

  it('rok bez sprzedaży w środku okresu nie przedłuża terminu', () => {
    const e = engine([...result(2022, 2000), ...result(2026, 50000)], [filed(2021, 10000)])
    expect([2022, 2026, 2027].map(y => e.pit38(y).lossDeduction)).toEqual([2000, 5000, 0])
  })

  it('jednorazowe: strata 100 000 zł z 2025 r., odliczenie jednorazowe 2026 na 100 000 zł, dochód 120 000 zł – odliczenie 100 000, podstawa 20 000', () => {
    const p = engine(result(2026, 120000), [filed(2025, 100000, { oneOff: { year: 2026, amount: 100000 } })]).pit38(2026)
    expect([p.lossDeduction, p.base]).toEqual([100000, 20000])
  })

  it('jednorazowe ponad dochód: 70 000 zł przy dochodzie 60 000 – odliczenie 60 000; w 2027 r. przy dochodzie 80 000 odliczenie 40 000', () => {
    const e = engine([...result(2026, 60000), ...result(2027, 80000)], [filed(2025, 100000, { oneOff: { year: 2026, amount: 70000 } })])
    expect([e.pit38(2026).lossDeduction, e.pit38(2027).lossDeduction]).toEqual([60000, 40000])
  })

  it('jednorazowe nigdy ponad 5 mln zł', () => {
    const p = engine(result(2026, 9_000_000), [filed(2025, 8_000_000, { oneOff: { year: 2026, amount: 8_000_000 } })]).pit38(2026)
    expect(p.lossDeduction).toBe(5_000_000)
  })

  it('dwie straty: 4000 zł z 2023 r. i 6000 zł z 2024 r., dochód 2026 r. 4000 zł – odliczenie 2000 z 2023 i 2000 z 2024 (najstarsza pierwsza)', () => {
    const p = engine(result(2026, 4000), [filed(2023, 4000), filed(2024, 6000)]).pit38(2026)
    expect(p.lossDeduction).toBe(4000)
    expect(p.lossUsage.map(u => [u.lossYear, u.usedThisYear, u.left])).toEqual([[2023, 2000, 2000], [2024, 2000, 4000]])
  })

  it('migracja: stary wpis 2024 r., strata 2000 zł, usedBefore 1000 zł – zostało 1000; w 2026 r. przy dochodzie 5000 zł odliczenie 1000', () => {
    const old = { year: 2024, amount: 2000, usedBefore: 1000 } as Loss
    expect(normLoss(old)).toEqual({ year: 2024, amount: 2000, origin: 'zeznanie', usedUnknown: 1000 })
    const p = engine(result(2026, 5000), [old]).pit38(2026)
    expect(p.lossDeduction).toBe(1000)
    expect(p.lossUsage).toEqual([{ lossYear: 2024, amount: 2000, origin: 'zeznanie', usedThisYear: 1000, usedBefore: 1000, left: 0, expiresAfter: 2029 }])
  })

  it('kwoty z zeznań mają pierwszeństwo: wpisane odliczenie za 2025 r. zastępuje wyliczenie i zmniejsza resztę na 2026 r.; przekroczenie limitu daje ostrzeżenie, nie blokadę', () => {
    const tx = [...result(2025, 8000), ...result(2026, 8000)]
    const e = engine(tx, [filed(2024, 10000, { filed: { 2025: 1000 } })])
    expect([e.pit38(2025).lossDeduction, e.pit38(2026).lossDeduction]).toEqual([1000, 5000])
    const over = engine(tx, [filed(2024, 10000, { filed: { 2025: 7000 } })])
    expect(over.pit38(2025).lossDeduction).toBe(7000)
    expect(over.pit38(2025).lossWarnings.join(' ')).toMatch(/przekracza 50% straty/)
    expect(over.pit38(2026).lossDeduction).toBe(3000)
  })

  it('odliczenie jednorazowe w roku z kwotą z zeznania: wygrywa zeznanie, z ostrzeżeniem', () => {
    const p = engine(result(2026, 50000), [filed(2025, 20000, { oneOff: { year: 2026, amount: 20000 }, filed: { 2026: 4000 } })]).pit38(2026)
    expect(p.lossDeduction).toBe(4000)
    expect(p.lossWarnings.join(' ')).toMatch(/odliczenie jednorazowe nie jest stosowane/)
  })

  it('odliczenie nie tworzy straty i nie przechodzi na dywidendy', () => {
    const div: Tx = { ...b, account: 'Test|1', date: '2026-05-05', type: 'DIVIDEND', symbol: 'ZAGR', amount: 1000, currency: 'USD' }
    const usd = new FX({ USD: { '2026-05-04': 4 } }, {})
    const e = new TaxEngine([...result(2026, 1000), div], accounts, usd, new Map(), [filed(2025, 100000, { filed: { 2026: 9000 } })])
    const p = e.pit38(2026)
    expect([p.lossDeduction, p.base, p.taxSales]).toEqual([1000, 0, 0])
    expect(p.taxDividends).toBe(760) // 19% z 4000 zł, bez odliczenia straty
    expect(p.lossWarnings.join(' ')).toMatch(/przekraczają dochód/)
  })

  it('symulacja sprzedaży w roku bieżącym nie zmienia łańcucha w latach przeszłych', () => {
    const e = engine([...result(2025, 2000), ...result(2026, 1000)], [filed(2024, 10000)])
    expect(e.pit38(2025).lossDeduction).toBe(2000)
    const sim = e.pit38(2026, 50000)
    expect(sim.lossDeduction).toBe(5000)
    expect(sim.lossUsage[0].usedBefore).toBe(2000)
    expect(e.pit38(2025).lossDeduction).toBe(2000)
  })

  it('podpowiedź odliczenia jednorazowego: tylko gdy dochód roku przekracza odliczenie przy 50% i daje niższy podatek', () => {
    const big = engine(result(2026, 120000), [filed(2025, 100000)])
    expect(big.pit38(2026).lossDeduction).toBe(50000)
    expect(big.lossTable(2026)[0].oneOffEffect).toBe(9500) // dodatkowe 50 000 zł odliczenia × 19%
    const small = engine(result(2026, 30000), [filed(2025, 100000)])
    expect(small.lossTable(2026)[0].oneOffEffect).toBeUndefined()
  })

  it('strata z samych opłat (rok bez sprzedaży) jest kandydatem z adnotacją; #160: rok ze sprzedażą bez kosztu – strata oznaczona jako niepełna', () => {
    const fee: Tx = { ...b, account: 'Test|1', date: '2024-03-03', type: 'FEE', amount: -120 }
    const e = engine([fee, ...result(2026, 1000)])
    expect(e.lossTable(2026)).toMatchObject([{ lossYear: 2024, amount: 120, feesOnly: true, confirmed: false }])
    const gap: Tx[] = [{ ...b, account: 'Test|1', date: '2025-02-02', type: 'SELL', symbol: 'BRAK', quantity: 1, price: 10 }, ...result(2025, -500), ...result(2026, 1000)]
    expect(engine(gap).lossTable(2026)).toMatchObject([{ lossYear: 2025, amount: 490, incomplete: true }])
  })
})

describe('A02: walidacja zapisu straty (formularz i kopia)', () => {
  it('stary i nowy format są poprawne', () => {
    expect(lossProblems({ year: 2024, amount: 2000, usedBefore: 1000 })).toEqual([])
    expect(lossProblems({ year: 2025, amount: 8000, origin: 'aplikacja', confirmedAmount: 8000, oneOff: { year: 2026, amount: 8000 }, filed: { 2027: 100 } })).toEqual([])
  })
  it('błędy: kwota nieskończona, jednorazowe ponad 5 mln albo poza oknem Y+1…Y+5, zła kwota z zeznania, nieznane źródło', () => {
    expect(lossProblems({ year: 2025, amount: Infinity })).toHaveLength(1)
    expect(lossProblems({ year: 2025, amount: 1, oneOff: { year: 2026, amount: 5_000_001 } }).join()).toMatch(/5 000 000/)
    expect(lossProblems({ year: 2025, amount: 1, oneOff: { year: 2031, amount: 10 } }).join()).toMatch(/2026–2030/)
    expect(lossProblems({ year: 2025, amount: 1, oneOff: { year: 2025, amount: 10 } }).join()).toMatch(/2026–2030/)
    expect(lossProblems({ year: 2025, amount: 1, filed: { 2026: -5 } })).toHaveLength(1)
    expect(lossProblems({ year: 2025, amount: 1, origin: 'inne' })).toHaveLength(1)
  })
})

describe('A02: kopia zapasowa przyjmuje stary i nowy format strat', () => {
  const file = (losses: unknown[]) => ({ app: 'portfel', version: 2, exportedAt: '2026-12-01T10:00:00.000Z', settings: {}, tx: [], accounts: [], snapshots: [], prices: [], issues: [], valuations: [], losses })
  it('stary wpis i wpis z nowymi polami przechodzą; odliczenie jednorazowe ponad 5 mln zł i poza oknem jest odrzucane z opisem', async () => {
    const { checkBackup } = await import('../src/core/backup')
    expect(checkBackup(file([{ year: 2024, amount: 2000, usedBefore: 1000 }, { year: 2025, amount: 8000, origin: 'aplikacja', confirmedAmount: 8000, filed: { 2026: 100 } }])).counts.losses).toBe(2)
    const bad = () => checkBackup(file([{ year: 2025, amount: 8000, origin: 'zeznanie', oneOff: { year: 2031, amount: 6_000_000 } }]))
    expect(bad).toThrow(/strata nr 1: odliczenie jednorazowe przekracza 5 000 000 zł/)
    expect(bad).toThrow(/poza latami 2026–2030/)
  })
})

describe('strata już rozliczona w złożonym zeznaniu nie obniża podatku drugi raz', () => {
  const filedLoss = (year: number, amount: number, extra: Partial<Loss> = {}): Loss => ({ year, amount, origin: 'zeznanie', ...extra })

  it('zgłoszenie właściciela: strata 8000 zł z 2024 r. rozliczona już w zeznaniu za 2025 r. (w historii aplikacji 2025 r. bez dochodu) – bez oznaczenia aplikacja odlicza 4000 zł w 2026 r., po oznaczeniu „w całości” 0 zł i podatek 1900 zł', () => {
    const tx = result(2026, 10000)
    expect(engine(tx, [filedLoss(2024, 8000)]).pit38(2026)).toMatchObject({ lossDeduction: 4000, taxSales: 1140 })
    const e = engine(tx, [filedLoss(2024, 8000, { settled: { all: true } })])
    expect(e.pit38(2026)).toMatchObject({ lossDeduction: 0, base: 10000, taxSales: 1900, lossPending: [], lossWarnings: [] })
    expect(e.pit38(2026).lossUsage).toEqual([{ lossYear: 2024, amount: 8000, origin: 'zeznanie', usedThisYear: 0, usedBefore: 8000, left: 0, expiresAfter: 2029 }])
    expect(e.lossTable(2026)).toMatchObject([{ lossYear: 2024, left: 0, usedBefore: 8000, settledAll: {}, confirmed: true }])
    expect(e.lossTable(2026)[0].oneOffEffect).toBeUndefined()
  })

  it('rozliczona w całości w zeznaniu za wskazany rok: resztę widać jako odliczenie tamtego roku, potem nic nie zostaje', () => {
    const e = engine([...result(2025, 10000), ...result(2026, 10000)], [filedLoss(2024, 8000, { settled: { all: true, year: 2025 } })])
    expect(e.pit38(2025)).toMatchObject({ lossDeduction: 8000, base: 2000 })
    expect(e.pit38(2025).lossWarnings.join(' ')).toMatch(/przekracza 50% straty/) // całość w jednym roku = odliczenie jednorazowe
    expect(e.pit38(2026)).toMatchObject({ lossDeduction: 0, taxSales: 1900 })
    // strata odliczana wcześniej przez aplikację: w roku zamknięcia zostaje tylko reszta
    const two = engine([...result(2024, 3000), ...result(2025, 10000), ...result(2026, 10000)], [filedLoss(2023, 8000, { settled: { all: true, year: 2025 } })])
    expect([2024, 2025, 2026].map(y => two.pit38(y).lossDeduction)).toEqual([3000, 5000, 0])
  })

  it('rozliczona w części bez roku: do odliczenia zostaje tylko reszta (3000 zł z 8000 → w 2026 r. 4000 zł, zostaje 1000 zł; 6000 zł z 8000 → w 2026 r. 2000 zł)', () => {
    const tx = result(2026, 10000)
    const a = engine(tx, [filedLoss(2024, 8000, { usedUnknown: 3000 })]).pit38(2026)
    expect([a.lossDeduction, a.lossUsage[0].usedBefore, a.lossUsage[0].left]).toEqual([4000, 3000, 1000])
    const b = engine(tx, [filedLoss(2024, 8000, { usedUnknown: 6000 })]).pit38(2026)
    expect([b.lossDeduction, b.lossUsage[0].left]).toEqual([2000, 0])
  })

  it('rozliczona w części w zeznaniu za 2025 r.: kwota z zeznania dla tej straty, a druga strata liczona z dochodu, który został (nie zeruje się)', () => {
    const e = engine([...result(2025, 6000), ...result(2026, 10000)], [filedLoss(2023, 4000), filedLoss(2024, 8000, { filed: { 2025: 3000 } })])
    const p = e.pit38(2025)
    expect(p.lossDeduction).toBe(5000)
    expect(p.lossUsage.map(u => [u.lossYear, u.usedThisYear])).toEqual([[2023, 2000], [2024, 3000]])
    // 2026: strata 2023 – zostało 2000 (limit 2000), strata 2024 – zostało 5000 (limit 4000)
    expect(e.pit38(2026).lossUsage.map(u => [u.lossYear, u.usedThisYear, u.left])).toEqual([[2023, 2000, 0], [2024, 4000, 1000]])
  })

  it('strata z historii oznaczona jako rozliczona nie czeka na „Uwzględnij” – także po zmianie kwoty przez import', () => {
    const tx = [...result(2024, -8000), ...result(2026, 10000)]
    const row: Loss = { year: 2024, amount: 8000, origin: 'aplikacja', confirmedAmount: 8000, settled: { all: true } }
    expect(engine(tx, [row]).pit38(2026)).toMatchObject({ lossDeduction: 0, taxSales: 1900, lossPending: [] })
    const changed = engine([...tx, ...result(2024, 500, 'Test|1', 'b')], [row])
    expect(changed.lossCandidates().get(2024)).toBe(7500)
    expect(changed.pit38(2026)).toMatchObject({ lossDeduction: 0, lossPending: [] })
    // rozliczona częściowo: zmiana kwoty wymaga ponownego potwierdzenia jak zwykle
    const part: Loss = { year: 2024, amount: 8000, origin: 'aplikacja', confirmedAmount: 8000, usedUnknown: 3000 }
    expect(engine(tx, [part]).pit38(2026).lossDeduction).toBe(4000)
    expect(engine([...tx, ...result(2024, 500, 'Test|1', 'b')], [part]).pit38(2026)).toMatchObject({ lossDeduction: 0, lossPending: [{ year: 2024, amount: 7500, changedFrom: 8000 }] })
  })

  it('symulacja sprzedaży i optymalizacja (harvest) nie korzystają z rozliczonej straty; symulacja „gdyby wszystko było zwykłe” też nie', () => {
    const tx = result(2026, 10000), losing = { wrapper: 'Zwykły', gain: -4000 }
    const open = engine(tx, [filedLoss(2024, 8000)]), closed = engine(tx, [filedLoss(2024, 8000, { settled: { all: true } })])
    // dodatkowy dochód 10 000 zł: z otwartą stratą odliczenie 4000 zł, z rozliczoną 0
    expect([open.pit38(2026, 10000).lossDeduction, closed.pit38(2026, 10000).lossDeduction]).toEqual([4000, 0])
    expect(open.harvest(2026, [losing], '2026-06-15')).toMatchObject({ taxBefore: 1140, taxAfter: 380 }) // dochód 6000 zł − odliczenie 4000 zł
    expect(closed.harvest(2026, [losing], '2026-06-15')).toMatchObject({ taxBefore: 1900, taxAfter: 1140, saving: 760 })
    const hist = [...result(2024, -8000), ...tx]
    expect(engine(hist, [], true).pit38(2026).lossDeduction).toBe(4000)
    expect(engine(hist, [{ year: 2024, amount: 8000, origin: 'aplikacja', settled: { all: true } }], true).pit38(2026).lossDeduction).toBe(0)
  })

  it('walidacja zapisu: oznaczenie w całości z rokiem w latach Y+1…Y+5; błędny zapis i rok poza oknem odrzucone (formularz i kopia)', () => {
    expect(lossProblems({ year: 2024, amount: 8000, settled: { all: true } })).toEqual([])
    expect(lossProblems({ year: 2024, amount: 8000, settled: { all: true, year: 2025 } })).toEqual([])
    expect(lossProblems({ year: 2024, amount: 8000, settled: { all: true, year: 2024 } }).join()).toMatch(/2025–2029/)
    expect(lossProblems({ year: 2024, amount: 8000, settled: { all: true, year: 2030 } }).join()).toMatch(/2025–2029/)
    expect(lossProblems({ year: 2024, amount: 8000, settled: true })).toHaveLength(1)
    expect(lossProblems({ year: 2024, amount: 8000, settled: { all: false } })).toHaveLength(1)
  })
})

describe('#213: jedna strata nie daje odliczeń większych od siebie; sprzeczny zapis widać w każdym roku', () => {
  const tx = [...result(2024, 12000), ...result(2025, 12000), ...result(2026, 12000)]
  const loss = (extra: Partial<Loss>): Loss => ({ year: 2023, amount: 8000, origin: 'zeznanie', ...extra })
  const used = (l: Loss) => { const e = engine(tx, [l]); return { d: [2024, 2025, 2026].map(y => e.pit38(y).lossDeduction), before: e.pit38(2026).lossUsage[0].usedBefore, e } }

  it('zgłoszenie audytora: 3000 zł za 2025 r., potem „w całości” za 2024 r. – w 2025 r. 0 zł (podatek 2280 zł), razem 8000 zł, ostrzeżenie także w 2026 r.', () => {
    const { d, before, e } = used(loss({ filed: { 2025: 3000 }, settled: { all: true, year: 2024 } }))
    expect(d).toEqual([8000, 0, 0]); expect(before).toBe(8000)
    expect(e.pit38(2025).taxSales).toBe(2280)
    for (const y of [2024, 2025, 2026]) expect(e.pit38(y).lossWarnings.join(' ')).toMatch(/rozliczona w całości w zeznaniu za 2024 r\., a zapisano też odliczenia: 3000,00 zł za 2025 r\./)
    expect(e.lossTable(2026)[0].conflict).toMatch(/3000,00 zł za 2025 r\./)
  })

  it('„w całości” bez roku i 3000 zł za 2025 r.: nic nie jest odliczane; 5000 + 5000 zł z zeznań: 5000 i 3000 zł', () => {
    const a = used(loss({ filed: { 2025: 3000 }, settled: { all: true } }))
    expect([a.d, a.before]).toEqual([[0, 0, 0], 8000])
    expect(a.e.pit38(2026).lossWarnings.join(' ')).toMatch(/rozliczona w całości wcześniej/)
    const b = used(loss({ filed: { 2024: 5000, 2025: 5000 } }))
    expect([b.d, b.before]).toEqual([[5000, 3000, 0], 8000])
    for (const y of [2024, 2026]) expect(b.e.pit38(y).lossWarnings.join(' ')).toMatch(/zapisane odliczenia z zeznań \(10000,00 zł\) przekraczają stratę \(8000,00 zł\)/)
    const c = used(loss({ usedUnknown: 6000, filed: { 2024: 3000 } }))
    expect([c.d, c.before]).toEqual([[2000, 0, 0], 8000])
  })

  it('zapisy zgodne zostają bez ostrzeżeń: „w całości” za 2025 r. z kwotą za 2025 albo 2024 r.; kwota z zeznania większa od reszty po wyliczeniu aplikacji jest ograniczana z uwagą w tym roku', () => {
    for (const filed of [{ 2025: 3000 }, { 2024: 3000 }] as Record<number, number>[]) {
      const x = used(loss({ filed, settled: { all: true, year: 2025 } }))
      expect(x.before).toBe(8000); expect(x.e.lossTable(2026)[0].conflict).toBeUndefined()
      expect(x.e.pit38(2026).lossWarnings).toEqual([])
    }
    // 2024: aplikacja odlicza 4000 zł; w zeznaniu za 2025 r. wpisano 5000 zł, zostało 4000 zł
    const y = used(loss({ filed: { 2025: 5000 } }))
    expect([y.d, y.before]).toEqual([[4000, 4000, 0], 8000])
    expect(y.e.pit38(2025).lossWarnings.join(' ')).toMatch(/przekracza pozostałą część straty – policzono 4000,00 zł/)
    expect(y.e.lossTable(2026)[0].conflict).toBeUndefined()
  })
})
