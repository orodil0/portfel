/**
 * Bilans otwarcia z raportu brokera (audyt #3 A i #19 A).
 *
 * Bilans uzgadniamy NA CHWILĘ RAPORTU: dla każdego papieru brakująca ilość = ilość w raporcie − ilość z historii do daty raportu,
 * dla gotówki korekta = środki w raporcie − gotówka z historii do daty raportu. Wpisy bilansu (source 'opening') mają stałe extId,
 * więc ponowne uzgodnienie aktualizuje je zamiast dopisywać. Po imporcie prawdziwej historii bilans maleje do zera i znika –
 * nic się nie podwaja. Operacje po dacie raportu (np. sprzedaż) nie odtwarzają papierów.
 * Brak salda w raporcie (cash undefined) nie oznacza zera – wtedy gotówki nie korygujemy, a dotychczasowa korekta zostaje.
 * Sprzedaż papieru, którego zakupu nie ma w historii (luka na początku), wymaga zakupu PRZED tą sprzedażą – bilans dostaje datę
 * tuż przed pierwszą operacją na papierze i oznaczenie do potwierdzenia (weryfikacja audytora w #3).
 * Papier sprzedany po raporcie i nieobecny w kolejnym raporcie nadal potrzebuje bilansu – inaczej sprzedaż straciłaby koszt.
 */
import { qtyAfter, sortTx } from './lots'
import { BOND_NOMINAL, bondInfo } from './bonds'
import type { Snapshot, Tx } from './types'

const EPS = 1e-9
export const openingId = (account: string, symbol: string | null) => `opening:${account}:${symbol ?? 'gotówka'}`
const isOpening = (t: Tx) => t.source === 'opening'

/** Stan z historii (bez wpisów bilansu) na chwilę raportu: ilości papierów i gotówka w PLN. */
export function ledgerAt(tx: Tx[], account: string, asOf: string) {
  const qty = new Map<string, number>()
  let cash = 0
  for (const t of sortTx([...tx])) { // kolejność ma znaczenie przy podziale akcji
    if (t.account !== account || isOpening(t) || t.date > asOf) continue
    if (t.type === 'BUY') { qty.set(t.symbol!, (qty.get(t.symbol!) ?? 0) + t.quantity); if (t.currency === 'PLN') cash -= t.quantity * t.price + t.fee }
    else if (t.type === 'SELL') { qty.set(t.symbol!, (qty.get(t.symbol!) ?? 0) - t.quantity); if (t.currency === 'PLN') cash += t.quantity * t.price - t.fee }
    else if (t.type === 'SPLIT') qty.set(t.symbol!, qtyAfter(qty.get(t.symbol!) ?? 0, t))
    else if (t.currency === 'PLN') cash += t.amount
  }
  return { qty, cash }
}

/** Papiery, których ilość w historii do chwili raportu spada poniżej zera (sprzedaż bez zakupu) – z datą pierwszej operacji. */
export function gapsBefore(tx: Tx[], account: string, asOf: string) {
  const run = new Map<string, number>(), first = new Map<string, string>(), gap = new Map<string, string>()
  for (const t of sortTx([...tx])) {
    if (t.account !== account || isOpening(t) || t.date > asOf || (t.type !== 'BUY' && t.type !== 'SELL' && t.type !== 'SPLIT')) continue
    // najwcześniejsza data, nie pierwsza w kolejności rozliczania: sprzedaż bez godziny rozliczana na końcu dnia ma datę
    // wcześniejszą niż zakup z godziną, a wpis bilansu musi leżeć przed wszystkimi operacjami dnia
    const f = first.get(t.symbol!); if (f === undefined || t.date < f) first.set(t.symbol!, t.date)
    const q = qtyAfter(run.get(t.symbol!) ?? 0, t)
    run.set(t.symbol!, q)
    if (q < -EPS) gap.set(t.symbol!, '')
  }
  for (const symbol of gap.keys()) gap.set(symbol, first.get(symbol)!)
  return gap
}
/** Wpis bilansu z datą późniejszą niż raport (cofnięcie importu przywróciło starszy) – inaczej sprzedaże sprzed tej daty nie mają pokrycia. Daty poprawionej przez użytkownika nie ruszamy. */
const late = (t: Tx, asOf: string) => t.date > asOf && !t.handEdited && !t.edited
const before = (iso: string) => new Date(Date.parse(iso) - 1000).toISOString()

const SAME_DAY = 'podział akcji w dniu raportu'
/** Dopiski do wpisu bilansu, gdy podział akcji ma tę samą datę co raport. */
export const SAME_DAY_IN = `DO POTWIERDZENIA: ${SAME_DAY} – przyjęto, że raport już go uwzględnia; sprawdź liczbę sztuk`
export const SAME_DAY_OUT = `DO POTWIERDZENIA: ${SAME_DAY}, po godzinie raportu – przyjęto, że raport go jeszcze nie uwzględnia; sprawdź liczbę sztuk`
const GAP_NOTE = 'historia zaczyna się od sprzedaży'
/** Dopisek do wpisu z ceną spoza raportu, któremu podział akcji zmienił liczbę sztuk. */
export const SPLIT_CHECK = 'DO POTWIERDZENIA: podział akcji zmienił liczbę sztuk bilansu – sprawdź cenę za sztukę sprzed podziału'

export interface OpeningChanges { add: Tx[]; update: { id: number; changes: Partial<Tx> }[]; remove: number[] }

/**
 * Co trzeba zmienić w bilansie otwarcia rachunku, żeby historia + bilans dawały stan z raportu na chwilę raportu.
 * @param create false – tylko aktualizuj istniejący bilans (nie twórz nowego, gdy go nie ma).
 */
export function openingChanges(s: Snapshot, tx: Tx[], create: boolean, cut: string = s.asOf): OpeningChanges {
  const mine = tx.filter(t => t.account === s.account && isOpening(t))
  const out: OpeningChanges = { add: [], update: [], remove: [] }
  if (!create && mine.length === 0) return out
  const { qty, cash } = ledgerAt(tx, s.account, cut)
  const gaps = gapsBefore(tx, s.account, cut)

  // pożądany stan: papiery
  const want = new Map<string, { q: number; v: number; cost: number | null; c: string }>()
  for (const p of s.positions) {
    const a = want.get(p.symbol) ?? { q: 0, v: 0, cost: 0, c: p.valueCurrency }
    a.q += p.quantity; a.v += p.value; a.cost = a.cost === null || p.cost === null ? null : a.cost + p.cost
    want.set(p.symbol, a)
  }
  // papiery z bilansu, których nie ma w raporcie (np. sprzedane po wcześniejszym raporcie) – bilans może być nadal potrzebny
  for (const t of mine) if (t.type === 'BUY' && !want.has(t.symbol!)) want.set(t.symbol!, { q: 0, v: 0, cost: null, c: t.currency })
  /**
   * Podziały akcji między wpisem bilansu a raportem. Wpis leży przed nimi, więc jego liczba sztuk jest w jednostkach sprzed
   * podziału: brakujące sztuki (liczone w jednostkach z raportu) trzeba przez ten iloczyn podzielić, a cenę jednostki pomnożyć.
   */
  const splitFactor = (symbol: string, from: string, to: string) => tx.reduce((f, t) =>
    (t.account === s.account && !isOpening(t) && t.type === 'SPLIT' && t.symbol === symbol && t.quantity > 0 && t.date > from && t.date <= to ? f * t.quantity : f), 1)
  /** Podstawa ceny z tego raportu sięga do jego chwili w zegarze operacji. */
  const upTo = (asOf: string) => (asOf === s.asOf ? cut : asOf)
  /**
   * Podział akcji w dniu raportu: z danych nie wynika, czy raport już go pokazuje. Przyjmujemy kolejność według godzin
   * (podział nie późniejszy niż raport jest w raporcie) i oznaczamy wpis bilansu do sprawdzenia.
   */
  const sameDay = (symbol: string): string | null => {
    const at = tx.filter(t => t.account === s.account && !isOpening(t) && t.type === 'SPLIT' && t.symbol === symbol && t.quantity > 0 && t.date.slice(0, 10) === cut.slice(0, 10))
    return !at.length ? null : at.some(t => t.date > cut) ? SAME_DAY_OUT : SAME_DAY_IN
  }
  for (const [symbol, a] of want) {
    const need = a.q - (qty.get(symbol) ?? 0)
    const gap = gaps.get(symbol)
    const olds = mine.filter(t => t.type === 'BUY' && t.symbol === symbol)
    const [keep, ...dups] = olds
    dups.forEach(t => out.remove.push(t.id!)) // podwójne kliknięcie ze starszej wersji
    if (need <= EPS) { if (keep) out.remove.push(keep.id!); continue }
    if (keep) {
      const ch: Partial<Tx> = {}
      if (keep.extId !== openingId(s.account, symbol)) ch.extId = openingId(s.account, symbol)
      if (gap && keep.date >= gap) ch.date = before(gap) // zakup musi poprzedzać sprzedaż
      else if (late(keep, s.asOf)) ch.date = s.asOf
      const units = need / splitFactor(symbol, ch.date ?? keep.date, cut)
      if (Math.abs(keep.quantity - units) > EPS) ch.quantity = units
      // Cena wpisu z raportu jest ceną sztuki w jednostkach TAMTEGO raportu; wpis leżący przed podziałem akcji ma mieć cenę sztuki
      // sprzed podziału (koszt całości bez zmian). Podstawa ceny jest zapisana we wpisie (`priced`), więc nic nie zgadujemy:
      // cena = cena z raportu × podziały między datą wpisu a chwilą tamtego raportu – także po dodaniu albo usunięciu podziału.
      // Wpis zmieniony ręcznie zachowuje cenę; gdy podział zmienia jego liczbę sztuk, dostaje dopisek do sprawdzenia.
      const date = ch.date ?? keep.date, near = (x: number, y: number) => Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(y))
      const unit = a.q > EPS ? (a.cost ?? a.v) / a.q : null
      // wpis sprzed tego pola: zwykły bilans ma datę swojego raportu i cenę z niego; bilans „przed pierwszą sprzedażą” ma datę
      // sztuczną, więc podstawę daje tylko cena równa cenie z bieżącego raportu
      const legacy: Tx['priced'] | null = keep.note?.includes(GAP_NOTE) ? (unit !== null && near(keep.price, unit) ? { unit, asOf: s.asOf } : null) : { unit: keep.price, asOf: keep.date }
      // cena inna niż ostatnio wyliczona z podstawy = zmienił ją użytkownik (nie każda ręczna zmiana zostawia znacznik)
      const own = keep.priced && near(keep.price, keep.priced.unit * (keep.priced.by ?? 1)) ? keep.priced : null
      const basis = keep.handEdited || keep.edited ? null : keep.priced ? own : legacy
      if (basis) {
        const by = splitFactor(symbol, date, upTo(basis.asOf)), price = basis.unit * by
        if (!near(keep.price, price)) ch.price = price
        if ((basis.by ?? 1) !== by || (!keep.priced && ch.date !== undefined)) ch.priced = { unit: basis.unit, asOf: basis.asOf, ...(by !== 1 ? { by } : {}) }
      } else if (splitFactor(symbol, date, cut) !== 1 && ch.quantity !== undefined && !keep.note?.includes(SPLIT_CHECK)) ch.note = `${keep.note ? `${keep.note}; ` : ''}${SPLIT_CHECK}`
      const day = sameDay(symbol), noted = ch.note ?? keep.note
      if (day && !noted?.includes(SAME_DAY)) ch.note = `${noted ? `${noted}; ` : ''}${day}`
      // #55: starszy bilans zapisał koszt w zł jako cenę w walucie wyceny (np. 30 „EUR” zamiast 30 zł) – nietknięty wpis poprawiamy na zł
      if (a.cost !== null && a.c !== 'PLN' && keep.currency === a.c && a.q > EPS && Math.abs(keep.price - a.cost / a.q) < 1e-6) ch.currency = 'PLN'
      if (Object.keys(ch).length) out.update.push({ id: keep.id!, changes: ch }) // cenę i datę mógł poprawić użytkownik – zostają
    } else if (a.q > EPS) {
      // obligacje detaliczne bez kosztu w raporcie: 100 zł za sztukę, data zakupu z serii (wykup − okres)
      const bond = a.cost === null && a.c === 'PLN' ? bondInfo(symbol) : null
      const bondDate = bond && new Date(`${bond.bought}T12:00:00Z`).toISOString()
      const date = gap ? before(gap) : bondDate && bondDate < s.asOf ? bondDate : s.asOf
      const factor = splitFactor(symbol, date, cut), unit = bond ? BOND_NOMINAL : (a.cost ?? a.v) / a.q
      // koszt z raportu jest w zł: przenosimy go do historii w zł, bez drugiego przeliczenia po kursie waluty wyceny (#55)
      out.add.push({ account: s.account, date, type: 'BUY', symbol, name: symbol, quantity: need / factor, price: unit * factor, priced: { unit, asOf: s.asOf, ...(factor !== 1 ? { by: factor } : {}) },
        currency: a.cost !== null ? 'PLN' : a.c, fee: 0, amount: 0, source: 'opening', extId: openingId(s.account, symbol),
        note: (gap ? `bilans otwarcia – ${GAP_NOTE} bez zakupu: DO POTWIERDZENIA stan początkowy, data i koszt`
          : bond ? 'bilans otwarcia z raportu – obligacja: koszt 100 zł za sztukę, data zakupu z nazwy serii'
          : a.cost === null ? 'bilans otwarcia z raportu – KOSZT = WYCENA, popraw cenę i datę zakupu' : 'bilans otwarcia z raportu') + (sameDay(symbol) ? `; ${sameDay(symbol)}` : '') })
    }
  }

  // gotówka
  const cashOld = mine.filter(t => t.type !== 'BUY')
  const [ck, ...cdups] = cashOld
  cdups.forEach(t => out.remove.push(t.id!))
  const adj = s.cash === undefined || (s.cashCurrency ?? 'PLN') !== 'PLN' ? null : Math.round((s.cash - cash) * 100) / 100
  if (adj === null) { /* nieznane saldo – nie zgadujemy i nie kasujemy ostatniej znanej korekty */ }
  else if (Math.abs(adj) < 0.005) { if (ck) out.remove.push(ck.id!) }
  else {
    const type = adj > 0 ? 'DEPOSIT' : 'WITHDRAWAL'
    if (ck) { if (Math.abs(ck.amount - adj) >= 0.005 || ck.type !== type || late(ck, s.asOf)) out.update.push({ id: ck.id!, changes: { amount: adj, type, ...(late(ck, s.asOf) ? { date: s.asOf } : {}) } }) }
    else out.add.push({ account: s.account, date: s.asOf, type, quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: adj, source: 'opening',
      extId: openingId(s.account, null), note: `bilans otwarcia – wolne środki z raportu (${s.cash!.toFixed(2)} zł)` })
  }
  return out
}

/** Rachunek z raportem, bez bilansu i wyłącznie z ręcznymi operacjami – pierwsza operacja tworzy bilans automatycznie,
 *  żeby wartość nie spadała skokowo (wcześniej był liczony wprost z raportu). Każdy import (także sama wpłata z CSV)
 *  wymaga świadomego kliknięcia „Utwórz bilans” (weryfikacja audytora w #19). */
export function needsAutoOpening(s: Snapshot, tx: Tx[]) {
  const mine = tx.filter(t => t.account === s.account)
  return mine.length > 0 && !mine.some(isOpening) && mine.every(t => t.source === 'manual')
}
