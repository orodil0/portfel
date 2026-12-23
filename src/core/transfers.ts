/**
 * #64 wariant A z ograniczeniem: każdy przelew własny (TRANSFER) jest przepływem na swoim rachunku – wpływ jak zasilenie,
 * wypływ jak wycofanie. Dwie strony tego samego przelewu w wybranym zbiorze rachunków znoszą się rachunkowo (−300 + 300 = 0),
 * a samotna strona nie tworzy zysku ani straty. Zgodność kwoty, waluty i daty służy WYŁĄCZNIE do podpowiedzi,
 * która strona nie ma pary – niczego nie neutralizuje. Trwałe pary (wariant B) przyjdą z przebudową importu.
 * #195: dwie przeciwne operacje w tej samej walucie na JEDNYM rachunku nie są parą – przelew między rachunkami ma dwa rachunki
 * (wymiana walut na jednym rachunku, czyli strony w różnych walutach, nadal może być parą).
 */
export interface TransferLeg { account: string; date: string; currency: string; amount: number; pln: number }
export interface LoneTransfer extends TransferLeg {
  /** true: prawdopodobna druga strona jest w bazie, ale na rachunku spoza wybranego widoku (zwykły przepływ na granicy widoku). */
  outside: boolean
}
export interface TransferCheck {
  /** Strony bez podpowiedzianej pary w wybranym widoku. */
  lone: LoneTransfer[]
  /** Suma w zł par podpowiedzianych w całości w widoku (różnice dat i kursów przy przewalutowaniach) – liczona jak przepływ, szacunek. */
  pairedNet: number
  /** Jest strona bez żadnej możliwej pary w bazie – wynik i XIRR są wstępne. */
  preliminary: boolean
}

const DAY = 864e5
/** Okno dat i tolerancja kwoty przy podpowiadaniu par (przewalutowanie: kwoty w zł różnią się kursem i marżą). */
export const PAIR_DAYS = 3, PAIR_TOLERANCE = 0.03

type Timed = TransferLeg & { t: number }
/** Czy wypływ `b` może być drugą stroną wpływu `a`: `exact` – ta sama waluta, dokładnie przeciwna kwota, różne rachunki; inaczej inna waluta i zbliżona wartość w zł. */
const fits = (a: Timed, b: Timed, exact: boolean) => a.amount > 0 && b.amount < 0 && Math.abs(b.t - a.t) <= PAIR_DAYS * DAY
  && (exact ? b.currency === a.currency && b.account !== a.account && Math.abs(b.amount + a.amount) < 0.005
    : b.currency !== a.currency && Math.abs(b.pln + a.pln) <= Math.max(1, PAIR_TOLERANCE * Math.abs(a.pln)))
const timed = (l: TransferLeg): Timed => ({ ...l, t: Date.parse(l.date) })
/** Dobieranie par: indeks w `legs` → indeks drugiej strony (w obie strony). */
function matchPairs(legs: TransferLeg[], keep: (account: string) => boolean) {
  const all = legs.map((l, i) => ({ ...l, i, t: Date.parse(l.date) })).sort((a, b) => a.t - b.t)
  const pair = new Map<number, number>()
  const free = (x: { i: number }) => !pair.has(x.i)
  const link = (a: { i: number }, b: { i: number }) => { pair.set(a.i, b.i); pair.set(b.i, a.i) }
  // 1) ta sama waluta i dokładnie przeciwna kwota, najbliższa data; 2) inna waluta, zbliżona wartość w zł
  for (const exact of [true, false]) for (const a of all) {
    if (!free(a) || a.amount <= 0) continue
    // przy remisie dat pierwszeństwo ma rachunek z wybranego widoku
    const c = all.filter(b => free(b) && fits(a, b, exact))
      .sort((x, y) => Math.abs(x.t - a.t) - Math.abs(y.t - a.t) || Number(keep(y.account)) - Number(keep(x.account)))[0]
    if (c) link(a, c)
  }
  return { all, pair }
}

/** #195: skutek dołączenia wpływu `legs[i]` do dobierania par (pozostałe strony bez zmian): wypływ, z którym zostanie połączony,
 *  i wpływy, które stracą przez to parę. To samo dobieranie co w wyniku, więc wskazówka nie może się z nim rozejść. */
export function pairingEffect<T extends TransferLeg>(legs: T[], i: number): { out?: T; lost: T[] } {
  const rest = legs.filter((_, k) => k !== i)
  const before = matchPairs(rest, () => true).pair, after = matchPairs(legs, () => true).pair
  const j = after.get(i)
  const lost = rest.filter((l, k) => l.amount > 0 && before.has(k) && !after.has(k < i ? k : k + 1))
  return j === undefined ? { lost: [] } : { out: legs[j], lost }
}

export function checkTransfers(legs: TransferLeg[], keep: (account: string) => boolean): TransferCheck {
  const { all, pair } = matchPairs(legs, keep)
  const lone: LoneTransfer[] = []
  let pairedNet = 0
  for (const a of all) {
    if (!keep(a.account)) continue
    const j = pair.get(a.i), other = j === undefined ? undefined : legs[j]
    if (other && keep(other.account)) pairedNet += a.pln
    else lone.push({ account: a.account, date: a.date, currency: a.currency, amount: a.amount, pln: a.pln, outside: !!other })
  }
  return { lone, pairedNet: Math.round(pairedNet * 100) / 100, preliminary: lone.some(l => !l.outside) }
}
