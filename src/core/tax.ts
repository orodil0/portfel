/**
 * Silnik podatkowy (stan prawny 2026 – weryfikuj co roku):
 * - FIFO w ramach rachunku (art. 24 ust. 10 i art. 30b ust. 7 ustawy o PIT); sprzedaż XTB ze wskazaną pozycją zdejmuje tę pozycję,
 * - kurs średni NBP z dnia roboczego przed transakcją (art. 11a), prowizje w kosztach; sprzedaż na rachunku opodatkowanym: rok i kurs
 *   według dnia rozrachunku (przeniesienie własności, art. 17 ust. 1ab pkt 1) – core/settlement.ts; kurs zakupu według dnia transakcji,
 * - IKE/IKZE/OKI poza PIT-38,
 * - strata: 5 kolejnych lat, do 50% straty w roku albo jednorazowo do 5 mln zł; strata z historii dopiero po potwierdzeniu (core/losses.ts),
 * - dywidendy zagraniczne: 19% minus podatek u źródła, osobno dla każdej wypłaty (art. 30a ust. 9).
 * To szacunek, nie doradztwo podatkowe.
 */
import type { Account, Loss, Price, Tx } from './types'
import { fileSymbol } from './paperId'
import { addLot, lotIdOf, takeLots, type Lot, splitLots } from './lots'
import type { FX } from './fx'
import { sortTx } from './lots'
import { CARRY_YEARS, MIN_LOSS, lossChain, lossConflict, lossItems, type LossItem } from './losses'
import { feeIsCost, feeKey, feeKindOf, type FeeKind } from './fees'
import { settlementOf } from './settlement'
import { localDay } from './day'

export const RATE = 0.19
const TAXED = new Set(['Zwykły'])
const EPS = 1e-9
const rnd = (x: number) => Math.floor(x + 0.5)

export interface Sale { year: number; date: string; account: string; broker: string; wrapper: string; symbol: string; quantity: number; revenue: number; cost: number; income: number; firstLot?: string; currency: string; rate: number
  /** Sprzedaż wskazała partię inną niż najstarsza (wybór pozycji w XTB) – koszt różni się od FIFO. */
  picked?: boolean
  /** W walucie transakcji: przychód, koszt (z prowizją przy zakupie i sprzedaży) i zysk. null, gdy partie kupiono w innej walucie. */
  revenueCcy: number; costCcy: number | null; incomeCcy: number | null
  /**
   * #160: liczba sprzedanych sztuk, dla których w historii nie ma zakupu (brak partii). Ich koszt jest NIEZNANY – w `cost` nie ma go wcale,
   * więc `income` jest zawyżony co najwyżej o przychód z tej części (`missingRevenue`, zł). Zakup z ceną 0 to partia o znanym koszcie 0, nie brak.
   */
  missing?: number; missingRevenue?: number
  /**
   * Rachunek opodatkowany: dzień rozrachunku (przeniesienia własności). Z niego są rok podatkowy (`year`) i kurs NBP sprzedaży (`rate`).
   * Na pozostałych rachunkach pola nie ma – rok i kurs są z dnia transakcji.
   */
  settle?: string
  /** Dzień rozrachunku, gdy wypada w innym roku niż transakcja (sprzedaż z ostatnich sesji roku) – sprzedaż należy do tego następnego roku. */
  settles?: string
  /** Rozrachunek jeszcze nie nastąpił: kurs NBP jest wstępny (ostatni znany), właściwa tabela dopiero się ukaże. */
  rateOpen?: boolean }
/** Sprzedaż z przełomu roku: zlecenie w jednym roku, rozrachunek w następnym. `year` – rok podatkowy (rok rozrachunku). */
export interface YearEdgeSale { date: string; settles: string; account: string; label: string; broker: string; symbol: string; revenue: number; income: number; year: number }
export interface CashEv { year: number; date: string; account: string; wrapper: string; type: Tx['type']; symbol?: string; amount: number; currency: string; pln: number; source?: Tx['source']
  /** Klucz operacji do decyzji użytkownika zapisanych poza wpisem (A13, A14): identyfikator z importu albo numer wpisu. */
  key?: string
  /** A13 (tylko opłaty): rodzaj opłaty i opis z importu. */
  feeKind?: FeeKind; note?: string }
/** A13: opłata roku na rachunku opodatkowanym – czy jest kosztem podatkowym i skąd to wynika. */
export interface FeeRow { key: string; date: string; account: string; label: string; note?: string; amount: number; currency: string; pln: number; kind: FeeKind
  /** Wchodzi do kosztów PIT-38. */ cost: boolean; /** Decyzja użytkownika (brak = reguła domyślna). */ chosen?: boolean }
export interface Holding { account: string; broker: string; label: string; wrapper: string; symbol: string; name?: string; quantity: number; cost: number; value: number | null; price: number | null; priceCurrency: string | null; priceAsOf: string | null; firstLot: string; gain: number | null; gainPct: number | null
  /** Pozycja z raportu brokera (rachunek bez historii operacji) – data raportu. */
  fromReport?: string
  /** Raport nie podaje kosztu i nikt go nie wpisał – `cost` to tylko zastępcza wartość pozycji. */
  costUnknown?: boolean
  /** Ręczny koszt wpisany przy innym składzie pozycji – nie jest liczony do czasu potwierdzenia. */
  costStale?: number; category?: string
  /** Koszt policzony z ceny emisyjnej obligacji (liczba × 100 zł), bo raport go nie podaje. */
  costNominal?: boolean
  /** Koszt wpisany ręcznie przez użytkownika (pozycja tylko z raportu). */
  costManual?: boolean
  /** Ręczny koszt, którego użytkownik nie potwierdził przy zapisanym składzie (sprzed tej kontroli albo ze starszej kopii) – liczony, ale oznaczony. */
  costUnchecked?: boolean
  /** Niesprawdzony jest koszt z raportu (przejęty między raportami przy dwóch ISIN), nie kwota wpisana ręcznie. */
  costDoubt?: boolean
  /** dwa raporty z tej samej chwili podają różne koszty */
  costClash?: boolean
  /** #68: symbol oznacza różne instrumenty – wspólna cena wstrzymana. 'lots' = dwa ISIN na tym samym rachunku (niepewne też partie). */
  ambiguous?: 'price' | 'lots' }
/** Wykorzystanie jednej straty z lat ubiegłych w rozliczeniu roku. */
export interface LossUse { lossYear: number; amount: number; origin: 'aplikacja' | 'zeznanie'; usedThisYear: number; usedBefore: number; left: number; expiresAfter: number }
/** Strata z historii, która czeka na potwierdzenie; `taxEffect` – o ile spadnie podatek roku po jej uwzględnieniu. */
export interface LossPending { year: number; amount: number; taxEffect: number; /** Była potwierdzona w tej kwocie – historia się zmieniła. */ changedFrom?: number }
/** Wiersz karty „Straty z lat ubiegłych” dla wybranego roku rozliczenia. */
export interface LossRow extends LossUse { confirmed: boolean; changedFrom?: number; /** Okno 5 lat minęło przed rokiem rozliczenia. */ expired: boolean
  oneOff?: { year: number; amount: number }; filed?: Record<number, number>
  /** Część odliczona w nieznanych latach i oznaczenie „rozliczona w całości” (do pokazania i edycji w karcie). */ usedUnknown?: number; settledAll?: { year?: number }
  /** Sprzeczny zapis odliczeń tej straty (#213) – opis do pokazania przy stracie. */ conflict?: string
  /** Strata niepotwierdzona: o ile spadnie podatek roku po uwzględnieniu. */ taxEffect?: number
  /** O ile spadnie podatek roku, gdy pozostała część zostanie odliczona jednorazowo w tym roku (tylko gdy daje to korzyść). */ oneOffEffect?: number
  /** Historia zaczyna się w roku straty – strata może być niepełna (data pierwszej operacji). */ partialFrom?: string
  /** Strata wynika z samych opłat, bez żadnej sprzedaży w roku – wykazanie jej w zeznaniu bywa kwestionowane. */ feesOnly?: boolean
  /** #160: w roku straty jest sprzedaż bez znanego kosztu – po uzupełnieniu zakupu strata będzie większa. */ incomplete?: boolean }
/** Próbna zmiana ustawień strat – do policzenia skutku podatkowego bez zapisu. */
export interface LossPatch { confirm?: number; oneOff?: { lossYear: number; year: number; amount: number } }
export interface Pit38 { year: number; revenue: number; cost: number; income: number; lossDeduction: number; base: number; taxSales: number; taxDividends: number; taxTotal: number; lossToCarry: number
  /** A13: opłaty w kosztach razem, w tym poza transakcjami (prowadzenie rachunku, przelewy, opłaty dopuszczone przez użytkownika). */
  fees: number; feesOther: number
  /** A13: opłaty nieznanego rodzaju bez decyzji – nie są w kosztach; liczba i kwota (zł). */
  feesToVerify: number; feesToVerifyAmount: number
  /** Wypłaty, których nie da się rozliczyć bez decyzji użytkownika (źródło nieznane, podatek bez dywidendy) – szacunek jest niepełny (#61). */
  dividendsToVerify: number
  /** #160: sprzedaże roku bez znanego kosztu części albo całości sztuk – koszt, dochód, podatek i strata do przeniesienia są niepełne. */
  uncosted: number; /** Przychód (zł) ze sztuk bez znanego kosztu: dochód jest zawyżony najwyżej o tę kwotę. */ uncostedRevenue: number
  /** A02: potwierdzone straty dostępne w tym roku (z lat rok−5…rok−1) i ich wykorzystanie. */
  lossUsage: LossUse[]
  /** A02: straty z historii jeszcze nieuwzględnione (bez potwierdzenia nie obniżają podatku). */
  lossPending: LossPending[]
  /** A02: ostrzeżenia łańcucha odliczeń dla tego roku (np. kwota z zeznania ponad limit). */
  lossWarnings: string[] }

/** A07: końcówki symboli giełd zagranicznych – dywidenda z takiego symbolu jest zagraniczna także przy wypłacie w zł. */
const FOREIGN_SUFFIX = /\.(US|UK|DE|FR|NL|ES|IT|BE|PT|IE|AT|CH|DK|SE|NO|FI|CZ|HU)$/
/** Źródło dywidendy: krajowa (podatek pobrany u źródła, bez PIT-38) albo zagraniczna (dopłata do 19%). */
export type DivSource = 'PL' | 'zagranica'
export interface DividendRow { account: string; label: string; symbol: string; gross: number; wht: number
  /** null = źródło nieznane: nie zgadujemy z waluty rozliczenia, dopłata nieustalona. */
  source: DivSource | null
  /** Skąd decyzja o źródle: wybór użytkownika albo propozycja aplikacji. */
  /**
   * A07: „użytkownik”, „ISIN (kraj XX)”, „giełda zagraniczna (.US)”, „symbol GPW (.PL), pobrany podatek 19%”,
   * „wypłata w walucie obcej”, „brak danych”; przy źródle nieustalonym dla symbolu GPW: „symbol GPW, pobrany podatek X%”.
   */
  basis: string
  domestic: boolean; due: number | null }
export interface DividendIssue { account: string; label: string; symbol: string | null; amount: number; /** A07: dlaczego aplikacja nie proponuje źródła. */ note?: string
  kind: 'źródło do potwierdzenia' | 'podatek bez dywidendy' | 'podatek bez symbolu' | 'dywidenda bez symbolu' }

/** Najdłuższy odstęp (dni) między dywidendą a podatkiem od niej zaksięgowanym już w następnym roku. */
const WHT_LAG_DAYS = 60
/** Tolerancja porównań kwot w walucie operacji. */
const CCY_EPS = 0.005
interface DivPayout { account: string; symbol: string | null; day: string; year: number; gross: number; wht: number; /** W walucie operacji – do dopasowania zwrotów i storn. */ grossCcy: number; whtCcy: number; currencies: Set<string> }
interface DivGroup { account: string; symbol: string | null; gross: number; wht: number; currencies: Set<string>; payouts: number
  /** Suma dopłat liczonych osobno dla każdej wypłaty (zagranica). */ due: number; /** Podatek bez przypisanej wypłaty (już wliczony w `wht`). */ orphan: number }

export class TaxEngine {
  lots = new Map<string, Lot[]>()
  sales: Sale[] = []
  cash: CashEv[] = []
  warnings: string[] = []
  names = new Map<string, string>()

  constructor(private tx: Tx[], private accounts: Map<string, Account>, private fx: FX, private prices: Map<string, Price>, private losses: Loss[],
    /** Źródło dywidend potwierdzone przez użytkownika: symbol → kraj (#61). */
    private divSource: Record<string, DivSource> = {},
    /** true = zawsze najstarsze partie, bez względu na wskazanie brokera – do porównania metod. */
    private fifoOnly = false,
    /** A02: symulacja („gdyby wszystko było zwykłe”) – straty z historii liczą się bez potwierdzenia. */
    private lossesAssumed = false,
    /** A13: decyzje „koszt podatkowy” przy opłatach (klucz opłaty → tak/nie). */
    private feeCost: Record<string, boolean> = {}) {
    this.run()
  }

  /** Zakupy, sprzedaże i podziały w kolejności księgowania – do odtworzenia liczby sztuk na dany dzień. */
  trades(): Tx[] { return sortTx(this.tx.filter(t => t.type === 'BUY' || t.type === 'SELL' || t.type === 'SPLIT')) }
  wrapper = (acc: string) => this.accounts.get(acc)?.wrapper ?? 'Zwykły'
  label = (acc: string) => this.accounts.get(acc)?.label?.trim() || acc.replace('|', ' …').replace(/(\d{4})$/, '$1')
  broker = (acc: string) => acc.split('|')[0]

  /**
   * Kurs NBP sprzedaży na rachunku opodatkowanym – jedno miejsce dla zapisanej sprzedaży i dla symulacji, żeby ta sama sprzedaż
   * miała ten sam kurs przed zapisem i po nim. Po rozrachunku: tabela z dnia roboczego przed rozrachunkiem. Rozrachunek przed nami
   * (`open`): właściwej tabeli może jeszcze nie być – kurs wstępny, ostatni znany na dziś.
   */
  private saleRate(currency: string, day: string, settle: string, today: string) {
    const open = settle > today
    const fx = !open ? this.fx.lookup(currency, settle) : today >= day ? this.fx.lookup(currency, today, false) : this.fx.lookup(currency, day)
    return { ...fx, open: open && currency.toUpperCase() !== 'PLN' }
  }

  private run() {
    const tx = sortTx([...this.tx]) // wspólna kolejność i księga partii z wykresem wartości (#63)
    const today = localDay()
    for (const r of tx) {
      const key = `${r.account}§${r.symbol}`
      if (r.name && r.symbol) this.names.set(r.symbol, r.name)
      if (r.type === 'BUY') {
        const rate = this.fx.rate(r.currency, r.date)
        const total = r.quantity * r.price + r.fee
        addLot(this.lots, key, { date: r.date, qty: r.quantity, unitPln: (total * rate) / r.quantity, unitCcy: total / r.quantity, currency: r.currency, id: lotIdOf(r) })
      } else if (r.type === 'SELL') {
        // rachunek opodatkowany: przychód powstaje w dniu rozrachunku – stamtąd rok i kurs NBP (dzień roboczy przed rozrachunkiem)
        const taxed = TAXED.has(this.wrapper(r.account)), day = r.date.slice(0, 10)
        const settle = taxed ? settlementOf(r) : day
        const { rate, open } = taxed ? this.saleRate(r.currency, day, settle, today) : { rate: this.fx.rate(r.currency, r.date), open: false }
        const { used, missing: need, picked } = takeLots(this.lots, key, r.quantity, this.fifoOnly ? undefined : lotIdOf(r))
        let cost = 0, costCcy: number | null = 0
        for (const u of used) { cost += u.qty * u.unitPln; costCcy = costCcy === null || u.currency !== r.currency ? null : costCcy + u.qty * u.unitCcy }
        const first: string | undefined = used[0]?.date
        if (need > EPS) this.warnings.push(`${this.label(r.account)} ${r.symbol}: sprzedaż ${+need.toFixed(6)} szt. bez kupna w rejestrze (${r.date.slice(0, 10)}) – dodaj bilans otwarcia; koszt przyjęto 0.`)
        const revenue = r.quantity * r.price * rate, fee = r.fee * rate
        this.sales.push({ year: +settle.slice(0, 4), date: r.date, account: r.account, broker: this.broker(r.account), wrapper: this.wrapper(r.account),
          symbol: r.symbol ?? '?', quantity: r.quantity, revenue, cost: cost + fee, income: revenue - cost - fee, firstLot: first, currency: r.currency, rate, ...(picked ? { picked } : {}),
          revenueCcy: r.quantity * r.price, costCcy: costCcy === null || need > EPS ? null : costCcy + r.fee, incomeCcy: costCcy === null || need > EPS ? null : r.quantity * r.price - costCcy - r.fee,
          ...(need > EPS ? { missing: +need.toFixed(9), missingRevenue: revenue * Math.min(1, need / r.quantity) } : {}),
          ...(taxed ? { settle } : {}), ...(settle.slice(0, 4) !== day.slice(0, 4) ? { settles: settle } : {}), ...(open ? { rateOpen: true } : {}) })
      } else if (r.type === 'SPLIT') {
        splitLots(this.lots, key, r.quantity) // podział akcji: więcej sztuk, ten sam koszt i data nabycia
        // #107: dane zapisane przed kontrolą – kwota przy podziale nie tworzy gotówki; ostrzegamy zamiast dopisywać operację za użytkownika
        if (r.amount || r.price || r.fee) this.warnings.push(`${this.label(r.account)} ${r.symbol}: podział z ${r.date.slice(0, 10)} ma wpisaną kwotę, cenę albo prowizję (${[r.amount, r.price, r.fee].filter(Boolean).join(' / ')} ${r.currency}) – pominięto ją, podział zmienia tylko liczbę sztuk. Jeśli to osobna wpłata lub wypłata, dodaj ją jako osobną operację i wyzeruj pola podziału.`)
      } else {
        const rate = this.fx.rate(r.currency, r.date)
        this.cash.push({ year: +r.date.slice(0, 4), date: r.date, account: r.account, wrapper: this.wrapper(r.account), type: r.type,
          symbol: r.symbol, amount: r.amount, currency: r.currency, pln: r.amount * rate, source: r.source, key: feeKey(r),
          ...(r.type === 'FEE' ? { feeKind: feeKindOf(r), note: r.note } : {}) })
      }
    }
  }

  holdings(today = new Date().toISOString()): Holding[] {
    const out: Holding[] = []
    for (const [key, q] of this.lots) {
      const qty = q.reduce((s, l) => s + l.qty, 0)
      if (qty <= EPS) continue
      const [account, symbol] = key.split('§')
      const cost = q.reduce((s, l) => s + l.qty * l.unitPln, 0)
      const p = this.prices.get(key) ?? this.prices.get(symbol) // własna cena rachunku (#68) przed wspólną
      const value = p ? qty * p.price * this.fx.rate(p.currency, today, false) : null
      if (!p) this.warnings.push(`Brak ceny dla ${symbol} – ustaw ją w Ustawieniach.`)
      out.push({ account, broker: this.broker(account), label: this.label(account), wrapper: this.wrapper(account), symbol, name: this.names.get(symbol),
        quantity: qty, cost, value, price: p?.price ?? null, priceCurrency: p?.currency ?? null, priceAsOf: p?.asOf ?? null,
        firstLot: q[0].date, gain: value === null ? null : value - cost, gainPct: value === null || !(cost > 0) ? null : ((value - cost) / cost) * 100 }) // A16: koszt 0 (przydział, wydzielenie) – procentu nie ma
    }
    return out.sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
  }

  private incomes = new Map<number, number>()
  /** Dochód ze zbycia w roku przed odliczeniem strat (ujemny = strata roku). */
  private rawIncome(year: number) {
    let v = this.incomes.get(year)
    if (v === undefined) {
      const s = this.sales.filter(x => x.year === year && TAXED.has(x.wrapper))
      v = s.reduce((a, x) => a + x.revenue - x.cost, 0) - this.fees(year)
      this.incomes.set(year, v)
    }
    return v
  }

  /** A02: straty wynikające z historii – rok → kwota (zaokrąglona do grosza, od 1 zł). */
  lossCandidates(): Map<number, number> {
    const years = new Set<number>()
    for (const s of this.sales) if (TAXED.has(s.wrapper)) years.add(s.year)
    for (const e of this.cash) if (e.type === 'FEE' && TAXED.has(e.wrapper)) years.add(e.year)
    const out = new Map<number, number>()
    for (const y of years) { const inc = this.rawIncome(y); if (inc < 0 && -inc >= MIN_LOSS) out.set(y, Math.round(-inc * 100) / 100) }
    return out
  }

  /** A02: straty brane pod uwagę (wpisy z zeznań i kandydaci z historii), opcjonalnie z próbną zmianą ustawień. */
  lossList(patch?: LossPatch): LossItem[] {
    const items = lossItems(this.losses, this.lossCandidates(), this.lossesAssumed)
    if (!patch) return items
    return items.map(i => ({ ...i, ...(patch.confirm === i.year ? { confirmed: true } : {}), ...(patch.oneOff?.lossYear === i.year ? { oneOff: { year: patch.oneOff.year, amount: patch.oneOff.amount } } : {}) }))
  }

  /** A02: karta strat dla roku rozliczenia – wszystkie straty sprzed tego roku, także wygasłe i niepotwierdzone. */
  lossTable(year: number): LossRow[] {
    const items = this.lossList().filter(i => i.year < year)
    const chain = lossChain(items, t => this.rawIncome(t), year)
    const taxNow = this.pit38(year).taxTotal
    const first = this.tx.filter(t => TAXED.has(this.wrapper(t.account))).reduce<string | undefined>((m, t) => (!m || t.date < m ? t.date : m), undefined)
    return items.map(i => {
      const expired = i.year < year - CARRY_YEARS, usedBefore = chain.usedBefore(i.year, year), usedThisYear = chain.used(i.year, year)
      const left = Math.max(0, Math.round((i.amount - usedBefore - usedThisYear) * 100) / 100)
      const row: LossRow = { lossYear: i.year, amount: i.amount, origin: i.origin, usedThisYear, usedBefore, left, expiresAfter: i.year + CARRY_YEARS, confirmed: i.confirmed, expired,
        ...(i.changedFrom !== undefined ? { changedFrom: i.changedFrom } : {}), ...(i.oneOff ? { oneOff: i.oneOff } : {}), ...(i.filed ? { filed: i.filed } : {}),
        ...(i.usedUnknown ? { usedUnknown: i.usedUnknown } : {}), ...(i.settledAll ? { settledAll: i.settledAll } : {}) }
      const conflict = i.confirmed ? lossConflict(i) : undefined
      if (conflict) row.conflict = conflict
      if (i.origin === 'aplikacja') {
        if (first && +first.slice(0, 4) === i.year) row.partialFrom = first.slice(0, 10)
        const sales = this.sales.filter(s => s.year === i.year && TAXED.has(s.wrapper))
        if (!sales.length) row.feesOnly = true
        if (sales.some(s => s.missing)) row.incomplete = true
      }
      if (!expired && !i.confirmed) row.taxEffect = Math.max(0, taxNow - this.pit38(year, 0, { confirm: i.year }).taxTotal)
      if (!expired && i.confirmed && left > 0 && i.oneOff === undefined && i.filed?.[year] === undefined && !i.settledAll) {
        const gain = taxNow - this.pit38(year, 0, { oneOff: { lossYear: i.year, year, amount: Math.min(i.amount - usedBefore, 5_000_000) } }).taxTotal
        if (gain > 0) row.oneOffEffect = gain
      }
      return row
    })
  }

  /**
   * P1-1/P1-2: wypłaty dywidend na rachunkach opodatkowanych. Jedna wypłata = dywidendy tego samego waloru na rachunku z jednego dnia
   * razem z podatkiem pobranym od nich u źródła. Podatek zagraniczny zalicza się osobno dla każdej wypłaty (art. 30a ust. 9 ustawy o PIT:
   * odliczenie nie może przekroczyć 19% tego przychodu), więc nadwyżka z jednej wypłaty nie obniża dopłaty od innej.
   *
   * Pobranie podatku (WHT) trafia do wypłaty w tej kolejności:
   * 1. ostatnia wypłata nie późniejsza niż dzień podatku – jeśli jest z tego samego roku albo najwyżej 60 dni wcześniej
   *    (podatek od grudniowej dywidendy zaksięgowany w styczniu należy do roku dywidendy),
   * 2. najbliższa późniejsza wypłata z tego samego roku (podatek zaksięgowany przed dywidendą),
   * 3. inaczej podatek zostaje bez wypłaty – sprawa „podatek bez dywidendy” w roku zaksięgowania.
   *
   * Zwrot podatku (korekta brokera, kwota dodatnia) trafia do wypłaty, której pobrany podatek go pokrywa: spośród wcześniejszych tej
   * o najwyższej stawce pobrania (to ją broker koryguje), przy równej stawce – ostatniej; gdy żadna wcześniejsza nie pokrywa zwrotu,
   * najbliższej późniejszej z tego samego roku. Podatek wypłaty nigdy nie spada poniżej zera, a zwrot bez pokrycia zostaje sprawą
   * do wyjaśnienia. Ponowne pobranie z dnia zwrotu (storno + nowa kwota) idzie do tej samej wypłaty, chyba że tego dnia jest dywidenda.
   * Pełne storno – zwrot równy pobraniu z tego samego dnia – znosi to pobranie, zanim szukamy wypłaty. Zwrot częściowy, którego nie pokrywa
   * żadna wypłata, pomniejsza pobrania z tego samego dnia.
   *
   * Storno dywidendy (kwota ujemna) zmniejsza wcześniejszą wypłatę: najpierw o tej samej kwocie brutto, potem ostatnią, która je pokrywa;
   * gdy takiej nie ma, liczy się w dniu zaksięgowania jak dotąd.
   */
  private payoutsCache?: { payouts: DivPayout[]; orphans: { year: number; account: string; symbol: string | null; pln: number }[] }
  private payouts() {
    if (this.payoutsCache) return this.payoutsCache
    const by = new Map<string, DivPayout[]>(), whts = new Map<string, CashEv[]>(), cuts: CashEv[] = []
    const keyOf = (e: CashEv) => `${e.account}§${e.symbol ?? ''}`
    const payout = (e: CashEv) => {
      const list = by.get(keyOf(e)) ?? by.set(keyOf(e), []).get(keyOf(e))!, day = e.date.slice(0, 10)
      let p = list.find(x => x.day === day)
      if (!p) list.push(p = { account: e.account, symbol: e.symbol ?? null, day, year: e.year, gross: 0, wht: 0, grossCcy: 0, whtCcy: 0, currencies: new Set<string>() })
      return p
    }
    const addGross = (p: DivPayout, e: CashEv) => { p.gross += e.pln; p.grossCcy += e.amount; p.currencies.add(e.currency) }
    for (const e of this.cash) {
      if (!TAXED.has(e.wrapper)) continue
      if (e.type === 'WHT') { const k = `${keyOf(e)}§${e.date.slice(0, 10)}`; (whts.get(k) ?? whts.set(k, []).get(k)!).push(e) }
      else if (e.type === 'DIVIDEND') { if (e.amount < 0) cuts.push(e); else addGross(payout(e), e) }
    }
    for (const list of by.values()) list.sort((a, b) => a.day.localeCompare(b.day))
    // storno dywidendy: do wcześniejszej wypłaty, która je pokrywa; inaczej w swoim dniu
    for (const e of cuts) {
      const day = e.date.slice(0, 10), earlier = (by.get(keyOf(e)) ?? []).filter(p => p.day < day).reverse(), need = -e.amount
      const hit = earlier.find(p => Math.abs(p.grossCcy - need) < CCY_EPS) ?? earlier.find(p => p.grossCcy >= need - CCY_EPS)
      if (hit) { hit.gross = Math.max(0, hit.gross + e.pln); hit.grossCcy = Math.max(0, hit.grossCcy + e.amount) } else addGross(payout(e), e)
    }
    for (const list of by.values()) list.sort((a, b) => a.day.localeCompare(b.day))
    const orphans: { year: number; account: string; symbol: string | null; pln: number }[] = []
    const orphan = (w: CashEv) => orphans.push({ year: w.year, account: w.account, symbol: w.symbol ?? null, pln: -w.pln })
    const days = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000)
    const charge = (p: DivPayout, w: CashEv) => { p.wht += -w.pln; p.whtCcy += -w.amount }
    /** Wypłata dla pobrania podatku według reguł 1–2. */
    const target = (w: CashEv) => {
      const list = by.get(keyOf(w)) ?? [], day = w.date.slice(0, 10)
      const before = [...list].reverse().find(p => p.day <= day)
      return before && (before.year === w.year || days(day, before.day) <= WHT_LAG_DAYS) ? before : list.find(p => p.day > day && p.year === w.year)
    }
    const groups = [...whts.values()].sort((a, b) => a[0].date.localeCompare(b[0].date))
    const isRefund = (w: CashEv) => w.amount > 0
    // najpierw dni z samymi pobraniami – zwroty dopasowujemy do znanego już podatku wypłat
    for (const g of groups) if (!g.some(isRefund)) for (const w of g) { const p = target(w); if (p) charge(p, w); else orphan(w) }
    for (const g of groups) {
      if (!g.some(isRefund)) continue
      const day = g[0].date.slice(0, 10), list = by.get(keyOf(g[0])) ?? []
      // pobrania z dnia zwrotu: kwoty zmienne, bo zwrot bez pokrycia w wypłatach najpierw znosi pobranie z tego samego dnia
      const taken = g.filter(x => !isRefund(x)).map(w => ({ w, ccy: -w.amount, pln: -w.pln }))
      let last: DivPayout | undefined
      // pełne storno: zwrot równy pobraniu z tego samego dnia znosi je, zanim szukamy wypłaty (inaczej trafiłby do wcześniejszej wypłaty o tej samej kwocie podatku)
      const voided = new Set<CashEv>()
      for (const w of g.filter(isRefund)) {
        const twin = taken.find(t => t.ccy > CCY_EPS && Math.abs(t.ccy - w.amount) < CCY_EPS)
        if (twin) { twin.ccy = 0; twin.pln = 0; voided.add(w) }
      }
      for (const w of g.filter(x => isRefund(x) && !voided.has(x))) {
        const covers = (p: DivPayout) => p.whtCcy >= w.amount - CCY_EPS
        const rate = (p: DivPayout) => p.whtCcy / Math.max(p.grossCcy, CCY_EPS)
        const earlier = list.filter(p => p.day <= day && covers(p)).sort((a, b) => rate(b) - rate(a) || b.day.localeCompare(a.day))
        const hit = earlier[0] ?? list.find(p => p.day > day && p.year === w.year && covers(p))
        if (hit) { hit.wht = Math.max(0, hit.wht - w.pln); hit.whtCcy = Math.max(0, hit.whtCcy - w.amount); last = hit; continue }
        // storno pobrania z tego samego dnia (pobrano, zwrócono, pobrano mniej): najpierw pobranie o tej samej kwocie, potem kolejne
        let left = w.amount, leftPln = w.pln
        const order = [...taken].sort((a, b) => +(Math.abs(b.ccy - left) < CCY_EPS) - +(Math.abs(a.ccy - left) < CCY_EPS))
        for (const t of order) {
          if (left <= CCY_EPS) break
          const cut = Math.min(left, t.ccy), share = t.ccy > CCY_EPS ? cut / t.ccy : 0, part = left > CCY_EPS ? cut / left : 0
          t.pln -= t.pln * share; t.ccy -= cut; leftPln -= leftPln * part; left -= cut
        }
        if (left > CCY_EPS) orphans.push({ year: w.year, account: w.account, symbol: w.symbol ?? null, pln: -leftPln })
      }
      const sameDay = list.find(p => p.day === day && p.grossCcy > CCY_EPS)
      for (const t of taken) {
        if (t.ccy <= CCY_EPS) continue
        const p = sameDay ?? last ?? target(t.w)
        if (p) { p.wht += t.pln; p.whtCcy += t.ccy } else orphans.push({ year: t.w.year, account: t.w.account, symbol: t.w.symbol ?? null, pln: t.pln })
      }
    }
    return (this.payoutsCache = { payouts: [...by.values()].flat(), orphans })
  }

  private divGroups(year: number) {
    const { payouts, orphans } = this.payouts()
    const groups = new Map<string, DivGroup>()
    const group = (account: string, symbol: string | null) => {
      const k = `${account}§${symbol ?? ''}`
      return groups.get(k) ?? groups.set(k, { account, symbol, gross: 0, wht: 0, currencies: new Set<string>(), payouts: 0, due: 0, orphan: 0 }).get(k)!
    }
    for (const p of payouts) {
      if (p.year !== year) continue
      const g = group(p.account, p.symbol)
      g.gross += p.gross; g.wht += p.wht; g.payouts++; for (const c of p.currencies) g.currencies.add(c)
      g.due += Math.max(0, RATE * p.gross - p.wht)
    }
    for (const o of orphans) if (o.year === year) { const g = group(o.account, o.symbol); g.wht += o.pln; g.orphan += o.pln }
    return [...groups.values()]
  }

  private isins?: { byAccount: Map<string, Set<string>>; bySymbol: Map<string, Set<string>> }
  /** A07: ISIN instrumentu – z operacji tego symbolu na rachunku, a gdy ich brak, z operacji symbolu na innych rachunkach. Dwa różne ISIN (#68) = brak przesłanki. */
  private isinOf(account: string, symbol: string): string | null {
    if (!this.isins) {
      const byAccount = new Map<string, Set<string>>(), bySymbol = new Map<string, Set<string>>()
      const add = (m: Map<string, Set<string>>, k: string, v: string) => { const set = m.get(k) ?? new Set<string>(); set.add(v); m.set(k, set) }
      for (const t of this.tx) if (t.symbol && t.isin && /^[A-Z]{2}[A-Z0-9]{10}$/.test(t.isin.trim().toUpperCase())) { const v = t.isin.trim().toUpperCase(); add(byAccount, `${t.account}§${t.symbol}`, v); add(bySymbol, t.symbol, v) }
      this.isins = { byAccount, bySymbol }
    }
    const set = this.isins.byAccount.get(`${account}§${symbol}`) ?? this.isins.bySymbol.get(symbol)
    return set && set.size === 1 ? [...set][0] : null
  }

  /**
   * Dywidendy na rachunkach opodatkowanych. Źródło (kraj) to jawna decyzja: wybór użytkownika, a bez niego propozycja (A07, pierwsza pasująca):
   * ISIN instrumentu (PL… = Polska, inny = zagranica), końcówka giełdy zagranicznej, symbol GPW „.PL” – ale tylko gdy pobrany podatek
   * to 18,5–19,5% kwoty brutto (zagraniczna spółka z GPW ma zwykle inną stawkę u źródła), wypłata w walucie obcej.
   * Bez przesłanki źródło pozostaje „do potwierdzenia” i nie dostaje zerowej dopłaty (#61).
   */
  dividends(year: number): DividendRow[] {
    return this.divGroups(year).filter(g => g.gross > 0).map(g => {
      const symbol = g.symbol ?? '?'
      const chosen = g.symbol ? this.divSource[g.symbol] : undefined
      const [source, basis] = chosen ? [chosen, 'użytkownik'] as const : this.divProposal(g)
      return { account: g.account, label: this.label(g.account), symbol, gross: g.gross, wht: g.wht, source, basis, domestic: source === 'PL',
        due: source === null ? null : source === 'PL' ? 0 : g.due }
    })
  }

  private divProposal(g: DivGroup): readonly [DivSource | null, string] {
    const isin = g.symbol ? this.isinOf(g.account, g.symbol) : null
    if (isin) return [isin.startsWith('PL') ? 'PL' : 'zagranica', `ISIN (kraj ${isin.slice(0, 2)})`]
    const suffix = (g.symbol ? fileSymbol(g.symbol) : undefined)?.match(FOREIGN_SUFFIX)?.[0]
    if (suffix) return ['zagranica', `giełda zagraniczna (${suffix})`]
    if (g.symbol?.endsWith('.PL')) {
      const share = g.wht / g.gross, pct = `${(Math.round(share * 1000) / 10).toString().replace('.', ',')}%`
      // polski płatnik zaokrągla podatek do pełnych złotych przy każdej wypłacie – przy małych kwotach 19% wychodzi poza przedział 18,5–19,5%
      const rounded = g.wht > 0 && Math.abs(g.wht - Math.round(g.wht)) < 0.005 && Math.abs(g.wht - RATE * g.gross) <= 0.5 * g.payouts + 0.005
      return (share >= 0.185 && share <= 0.195) || rounded ? ['PL', `symbol GPW (.PL), pobrany podatek ${pct}`] : [null, `symbol GPW, pobrany podatek ${pct}`]
    }
    if ([...g.currencies].some(c => c !== 'PLN')) return ['zagranica', 'wypłata w walucie obcej']
    return [null, 'brak danych']
  }

  /** Wypłaty wymagające decyzji albo poprawki w imporcie – widoczne jako nieuzgodnione, nie znikają z zestawienia. */
  dividendIssues(year: number): DividendIssue[] {
    const out: DividendIssue[] = []
    for (const g of this.divGroups(year)) {
      const base = { account: g.account, label: this.label(g.account), symbol: g.symbol }
      if (g.gross <= 0 && g.wht !== 0) out.push({ ...base, amount: -g.wht, kind: g.symbol ? 'podatek bez dywidendy' : 'podatek bez symbolu' })
      else if (Math.abs(g.orphan) > 0.005) out.push({ ...base, amount: -g.orphan, kind: g.symbol ? 'podatek bez dywidendy' : 'podatek bez symbolu' }) // podatek daleko od jakiejkolwiek wypłaty – nie obniża dopłaty
      else if (g.gross > 0 && !g.symbol) out.push({ ...base, amount: g.gross, kind: 'dywidenda bez symbolu' })
    }
    for (const d of this.dividends(year)) if (d.source === null && d.symbol !== '?') out.push({ account: d.account, label: d.label, symbol: d.symbol, amount: d.gross, kind: 'źródło do potwierdzenia', ...(d.basis !== 'brak danych' ? { note: d.basis } : {}) })
    return out
  }

  /** Lata, w których jest co rozliczać albo sprawdzić: sprzedaże oraz dywidendy, pobrany podatek i opłaty (#62). */
  taxYears(current: number): number[] {
    const ys = new Set<number>([current])
    for (const s of this.sales) if (TAXED.has(s.wrapper)) ys.add(s.year)
    for (const e of this.cash) if (TAXED.has(e.wrapper) && (e.type === 'DIVIDEND' || e.type === 'FEE')) ys.add(e.year)
    for (const o of this.payouts().orphans) ys.add(o.year) // podatek przypisany do wypłaty należy do jej roku
    return [...ys].sort((a, b) => b - a)
  }

  /** A13: opłaty roku na rachunkach opodatkowanych z rodzajem i decyzją o koszcie. */
  feeRows(year: number): FeeRow[] {
    return this.cash.filter(e => e.year === year && e.type === 'FEE' && TAXED.has(e.wrapper)).map(e => {
      const kind = e.feeKind ?? 'nieznana', chosen = e.key ? this.feeCost[e.key] : undefined
      return { key: e.key ?? '', date: e.date, account: e.account, label: this.label(e.account), note: e.note, amount: e.amount, currency: e.currency, pln: e.pln, kind,
        cost: feeIsCost(kind, chosen), ...(chosen !== undefined ? { chosen } : {}) }
    })
  }

  /** Opłaty w kosztach PIT-38: transakcyjne i rachunkowe, a nieznanego rodzaju dopiero po decyzji użytkownika (A13). */
  fees(year: number) {
    return -this.feeRows(year).filter(f => f.cost).reduce((s, f) => s + f.pln, 0)
  }

  pit38(year: number, extraIncome = 0, patch?: LossPatch): Pit38 {
    const s = this.sales.filter(x => x.year === year && TAXED.has(x.wrapper))
    const revenue = s.reduce((a, x) => a + x.revenue, 0)
    const cost = s.reduce((a, x) => a + x.cost, 0) + this.fees(year)
    const income = revenue - cost + extraIncome
    // A02: łańcuch odliczeń rok po roku; dochód symulowany (extraIncome) dotyczy tylko tego roku, lata przeszłe się nie zmieniają
    const items = this.lossList(patch)
    const chain = lossChain(items, t => this.rawIncome(t) + (t === year ? extraIncome : 0), year)
    // odliczenie nie tworzy straty: także kwota wpisana z zeznania nie obniża podstawy poniżej zera
    const lossDeduction = Math.min(chain.deduction(year), Math.max(0, income))
    const inWindow = items.filter(i => i.year >= year - CARRY_YEARS && i.year <= year - 1)
    const lossUsage: LossUse[] = inWindow.filter(i => i.confirmed).map(i => {
      const usedBefore = chain.usedBefore(i.year, year), usedThisYear = chain.used(i.year, year)
      return { lossYear: i.year, amount: i.amount, origin: i.origin, usedThisYear, usedBefore, left: Math.max(0, Math.round((i.amount - usedBefore - usedThisYear) * 100) / 100), expiresAfter: i.year + CARRY_YEARS }
    })
    const base = rnd(Math.max(0, income - lossDeduction))
    const taxSales = rnd(base * RATE)
    const taxDividends = rnd(this.dividends(year).reduce((a, d) => a + (d.due ?? 0), 0))
    const taxTotal = taxSales + taxDividends
    // skutek potwierdzenia = różnica dwóch pełnych wyliczeń; w wyliczeniu próbnym (patch) już nie zagłębiamy
    const lossPending: LossPending[] = patch ? [] : inWindow.filter(i => !i.confirmed).map(i => ({ year: i.year, amount: i.amount,
      taxEffect: Math.max(0, taxTotal - this.pit38(year, extraIncome, { confirm: i.year }).taxTotal), ...(i.changedFrom !== undefined ? { changedFrom: i.changedFrom } : {}) }))
    const feeRows = this.feeRows(year), waiting = feeRows.filter(f => f.kind === 'nieznana' && f.chosen === undefined)
    const feeSum = (rows: FeeRow[]) => Math.round(-rows.reduce((a, f) => a + f.pln, 0) * 100) / 100 || 0
    return { year, revenue, cost, income, lossDeduction, base, taxSales, taxDividends, taxTotal, lossToCarry: income < 0 ? -income : 0, dividendsToVerify: this.dividendIssues(year).length,
      fees: feeSum(feeRows.filter(f => f.cost)), feesOther: feeSum(feeRows.filter(f => f.cost && f.kind !== 'transakcyjna')), feesToVerify: waiting.length, feesToVerifyAmount: feeSum(waiting),
      uncosted: s.filter(x => x.missing).length, uncostedRevenue: s.reduce((a, x) => a + (x.missingRevenue ?? 0), 0), lossUsage, lossPending, lossWarnings: chain.warnings(year) }
  }

  /**
   * Sprzedaże na rachunkach opodatkowanych z przełomu roku (zlecenie w jednym roku, rozrachunek w następnym). Liczą się w roku rozrachunku:
   * `out` – zlecone w `year`, policzone w `year + 1`; `into` – zlecone w `year − 1`, policzone w `year`.
   */
  yearEdge(year: number): { out: YearEdgeSale[]; into: YearEdgeSale[] } {
    const pick = (y: number): YearEdgeSale[] => this.sales.filter(x => x.settles && x.year === y + 1 && TAXED.has(x.wrapper))
      .map(x => ({ date: x.date, settles: x.settles!, account: x.account, label: this.label(x.account), broker: x.broker, symbol: x.symbol, revenue: x.revenue, income: x.income, year: x.year }))
    return { out: pick(year), into: pick(year - 1) }
  }

  byBroker(year: number) {
    const m = new Map<string, { broker: string; revenue: number; cost: number; income: number; /** #160: sprzedaże bez znanego kosztu. */ uncosted: number }>()
    for (const s of this.sales.filter(x => x.year === year && TAXED.has(x.wrapper))) {
      const g = m.get(s.broker) ?? { broker: s.broker, revenue: 0, cost: 0, income: 0, uncosted: 0 }
      g.revenue += s.revenue; g.cost += s.cost; g.income += s.income; if (s.missing) g.uncosted++
      m.set(s.broker, g)
    }
    return [...m.values()]
  }

  /**
   * 14: o ile realizacja strat niezrealizowanych obniży podatek roku. Jedno źródło dla kafelka na pulpicie i karty „Optymalizuj”:
   * harvest = pit38(rok).taxTotal − pit38(rok, −L).taxTotal, gdzie L to suma strat pozycji z wyceną na rachunkach opodatkowanych
   * (bez pozycji z raportu – nie mają partii zakupu). Różnica dwóch pełnych wyliczeń, więc uwzględnia zaokrąglenia zeznania
   * i odliczenie strat z lat ubiegłych (A02).
   * Liczą się tylko pozycje, których sprzedaż z dnia `on` rozliczy się jeszcze w roku `year` – ta sama reguła co w symulatorze:
   * po ostatniej sesji rozliczanej w roku sprzedaż należy do roku następnego i podatku tego roku nie obniży (`later`).
   */
  harvest(year: number, holdings: { wrapper: string; gain: number | null; fromReport?: unknown; symbol?: string; priceCurrency?: string | null }[], on = localDay()) {
    const own = holdings.filter(h => TAXED.has(h.wrapper) && !h.fromReport)
    const losing = own.filter(h => h.gain !== null && h.gain < 0)
    const inYear = (h: (typeof own)[number]) => +settlementOf({ date: on, symbol: h.symbol, currency: h.priceCurrency ?? 'PLN' }).slice(0, 4) === year
    const now = losing.filter(inYear), after = losing.filter(h => !inYear(h))
    const sum = (list: typeof own) => list.reduce((s, h) => s - h.gain!, 0)
    const losses = sum(now)
    const taxBefore = this.pit38(year).taxTotal, taxAfter = losses > 0 ? this.pit38(year, -losses).taxTotal : taxBefore
    return { losses, count: now.length, unpriced: own.filter(h => h.gain === null).length, taxBefore, taxAfter, saving: Math.max(0, taxBefore - taxAfter),
      /** Straty pozycji, których sprzedaż rozliczy się już po roku `year`. */
      later: { losses: sum(after), count: after.length } }
  }

  /**
   * Symulacja sprzedaży. Ilość musi być skończona i dodatnia, cena skończona i nieujemna (cena 0 jest dozwolona – sprzedaż za zero); inaczej RangeError, bez żadnych kwot.
   * `on` – dzień sprzedaży (domyślnie dzisiejszy dzień użytkownika, ten sam co w `harvest`), `today` – dzień, na który znane są kursy.
   */
  simulateSale(account: string, symbol: string, qty: number, price: number, currency: string, on = localDay(), today = localDay()) {
    if (!Number.isFinite(qty) || qty <= 0) throw new RangeError('Ilość do sprzedaży musi być liczbą większą od zera.')
    if (!Number.isFinite(price) || price < 0) throw new RangeError('Cena sprzedaży musi być liczbą nie mniejszą od zera.')
    const q = this.lots.get(`${account}§${symbol}`) ?? []
    let need = qty, cost = 0
    const used: { date: string; qty: number; cost: number }[] = []
    for (const l of q) {
      if (need <= EPS) break
      const take = Math.min(need, l.qty)
      cost += take * l.unitPln; used.push({ date: l.date, qty: take, cost: take * l.unitPln }); need -= take
    }
    const wrapper = this.wrapper(account), day = on.slice(0, 10)
    // rachunek opodatkowany: sprzedaż należy do roku rozrachunku – z ostatnich sesji roku zmienia podatek roku następnego.
    // Kurs wybiera ta sama funkcja co dla zapisanej sprzedaży: przed rozrachunkiem jest wstępny (`fx.open`).
    const settle = TAXED.has(wrapper) ? settlementOf({ date: day, symbol, currency }) : day
    const fxr = TAXED.has(wrapper) ? this.saleRate(currency, day, settle, today) : { ...this.fx.lookup(currency, on), open: false }, rate = fxr.rate
    const revenue = (qty - need) * price * rate
    const gain = revenue - cost
    const year = +settle.slice(0, 4)
    // 14: podatek roku przed i po sprzedaży; zmiana = po − przed (co do grosza)
    const taxBefore = this.pit38(year).taxTotal, taxAfter = TAXED.has(wrapper) ? this.pit38(year, gain).taxTotal : taxBefore
    const taxDelta = taxAfter - taxBefore
    const settles = year !== +day.slice(0, 4) ? settle : null
    return { revenue, cost, gain, taxDelta, taxBefore, taxAfter, year, used, short: need, wrapper, fx: { currency: currency.toUpperCase(), ...fxr }, settle, settles }
  }
}
