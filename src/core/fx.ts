/** Kursy średnie NBP (tabela A). Podatek: kurs z ostatniego dnia roboczego PRZED transakcją. */
export type FxCache = Record<string, Record<string, number>>
export type Fetcher = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>

const API = (c: string, s: string, e: string) => `https://api.nbp.pl/api/exchangerates/rates/a/${c.toLowerCase()}/${s}/${e}/?format=json`
const day = (d: Date) => d.toISOString().slice(0, 10)
const addDays = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return day(d) }

/** Po błędzie sieci nie ponawiamy od razu, ale po kilku minutach próbujemy znowu (odzyskanie sieci bez restartu aplikacji). */
let nbpDownAt = 0
const RETRY_MS = 5 * 60_000
/** Końcówka serii (dzisiejsza tabela jeszcze nieopublikowana): pytamy najwyżej raz na pół godziny na walutę. */
const tailAsked = new Map<string, number>()
const TAIL_MS = 30 * 60_000
export function resetFxSession() { nbpDownAt = 0; tailAsked.clear() }

const num = (d: string) => +d.replace(/-/g, '')
const str = (n: number) => { const t = String(n); return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` }
/** Zakres dni faktycznie sprawdzony w NBP dla waluty (klucz „@EUR” w pamięci kursów): od–do jako RRRRMMDD. */
const covKey = (ccy: string) => '@' + ccy

export interface StaleRate { ccy: string; /** Liczba dni przeliczonych kursem z innego dnia. */ days: number; first: string; last: string; /** Dni, z których pochodzą użyte kursy. */ from: string[] }

export class FX {
  errors: string[] = []
  /** Dni, dla których zabrakło kursu i użyto kursu z innego dnia (tymczasowo, do czasu pobrania właściwego). */
  stale: { ccy: string; day: string; from: string }[] = []
  private staleSeen = new Set<string>()
  /** Adnotacja do widoku: na walutę – ile dni przeliczono kursem zastępczym, zakres tych dni i z jakich dni pochodzą kursy. */
  staleSummary(): StaleRate[] {
    const by = new Map<string, StaleRate>()
    for (const x of this.stale) {
      const e = by.get(x.ccy) ?? { ccy: x.ccy, days: 0, first: x.day, last: x.day, from: [] }
      e.days++; if (x.day < e.first) e.first = x.day; if (x.day > e.last) e.last = x.day
      if (!e.from.includes(x.from)) e.from.push(x.from)
      by.set(x.ccy, e)
    }
    return [...by.values()].map(e => ({ ...e, from: e.from.sort() })).sort((a, b) => a.ccy.localeCompare(b.ccy))
  }
  private noted = new Set<string>()
  /** Posortowane daty kursów na walutę – jedno sortowanie zamiast skanu wszystkich dat przy każdym odczycie (#69). */
  private index = new Map<string, { series: Record<string, number>; keys: string[] }>()
  /** Po zmianie serii poza `ensure` (np. ręczne dopisanie kursu) – indeks dat buduje się od nowa. */
  touch(ccy?: string) { if (ccy) this.index.delete(ccy.toUpperCase()); else this.index.clear() }
  constructor(public cache: FxCache = {}, public fallback: Record<string, number> = {}, private fetcher: Fetcher | null = globalThis.fetch?.bind(globalThis) ?? null) {}

  /** Zakres sprawdzony u źródła (nie mylić z datą ostatniego kursu w pamięci). */
  covered(ccy: string): { from: string; to: string } | null {
    const c = this.cache[covKey(ccy.toUpperCase())]
    return c && c.from && c.to ? { from: str(c.from), to: str(c.to) } : null
  }

  /**
   * Dociąga brakujące części przedziału (z zapasem 14 dni wstecz), w kawałkach po 93 dni.
   * Pamięta, jaki zakres został POMYŚLNIE sprawdzony w NBP – sam ostatni kurs w pamięci nie dowodzi, że nowszej tabeli nie ma (#56).
   * Błąd HTTP nie zamyka zakresu: zostaje do ponownego sprawdzenia.
   */
  async ensure(ccy: string, from: string, to: string, today = day(new Date())) {
    ccy = ccy.toUpperCase()
    if (ccy === 'PLN' || !this.fetcher) return
    if (nbpDownAt && Date.now() - nbpDownAt < RETRY_MS) return
    const series = (this.cache[ccy] ??= {})
    const s = addDays(from.slice(0, 10), -14)
    const end = to.slice(0, 10) > today ? today : to.slice(0, 10)
    if (s > end) return
    let cov = this.covered(ccy)
    if (!cov) {
      // pamięć sprzed śledzenia zakresu: uznajemy za sprawdzony ciąg kursów bez dziur dłuższych niż 6 dni (NBP nie ma takich przerw),
      // bez ostatnich 30 dni – końcówkę i wszystko za pierwszą dziurą sprawdzamy ponownie
      const have = Object.keys(series).sort()
      if (have.length > 1) {
        let last = have[0]
        for (const d of have.slice(1)) { if ((Date.parse(d) - Date.parse(last)) / 864e5 > 6) break; last = d }
        const to = addDays(last, -30)
        if (to > have[0]) { this.cache[covKey(ccy)] = { from: num(have[0]), to: num(to) }; cov = this.covered(ccy) }
      }
    }
    const jobs: { from: string; to: string; side: 'all' | 'head' | 'tail' }[] = []
    if (!cov) jobs.push({ from: s, to: end, side: 'all' })
    else {
      if (s < cov.from) jobs.push({ from: s, to: addDays(cov.from, -1), side: 'head' })
      if (end > cov.to) {
        const f = addDays(cov.to, 1)
        // sama dzisiejsza tabela, której jeszcze nie ma: nie pytaj przy każdym przeliczeniu
        if (!(f === today && Date.now() - (tailAsked.get(ccy) ?? 0) < TAIL_MS)) jobs.push({ from: f, to: end, side: 'tail' })
      }
    }
    for (const job of jobs) {
      let c = job.from, okTo: string | null = null, failed = false
      while (c <= job.to) {
        const e = addDays(c, 92) < job.to ? addDays(c, 92) : job.to
        try {
          const r = await this.fetcher(API(ccy, c, e))
          if (r.ok) { for (const row of (await r.json()).rates) series[row.effectiveDate] = row.mid; this.index.delete(ccy) }
          else if (r.status !== 404) { this.errors.push(`NBP ${ccy} ${c}..${e}: HTTP ${r.status}`); failed = true; break }
        } catch (ex) {
          this.errors.push(`NBP niedostępny (${ccy}): ${ex}`)
          nbpDownAt = Date.now()
          return
        }
        okTo = e
        c = addDays(e, 1)
      }
      if (job.to === today) tailAsked.set(ccy, Date.now())
      // dzisiejszy dzień uznajemy za sprawdzony dopiero, gdy tabela z dzisiaj faktycznie przyszła
      const confirmed = okTo === null ? null : okTo === today && series[today] === undefined ? addDays(today, -1) : okTo
      const cur = this.covered(ccy)
      if (job.side === 'head') { if (!failed && cur) this.cache[covKey(ccy)] = { from: num(job.from), to: num(cur.to) } }
      else if (confirmed && confirmed >= job.from) this.cache[covKey(ccy)] = { from: num(cur ? cur.from : job.from), to: num(confirmed) }
    }
  }

  rate(ccy: string, when: string, dayBefore = true): number { return this.lookup(ccy, when, dayBefore).rate }

  /** Kurs wraz ze źródłem: tabela NBP, najbliższy znany kurs (brak tabeli z tego dnia) albo kurs zapasowy ustawiony przez użytkownika. */
  lookup(ccy: string, when: string, dayBefore = true): { rate: number; source: 'pln' | 'nbp' | 'nearest' | 'fallback'; day?: string } {
    ccy = ccy.toUpperCase()
    if (ccy === 'PLN') return { rate: 1, source: 'pln' }
    const key = when.slice(0, 10)
    const series = this.cache[ccy] ?? {}
    // ostatnia data < dnia (podatek: D−1) albo ≤ dnia (wycena) – wyszukiwanie binarne w posortowanych datach
    let ix = this.index.get(ccy)
    if (!ix || ix.series !== series) { ix = { series, keys: Object.keys(series).sort() }; this.index.set(ccy, ix) }
    const keys = ix.keys
    let lo = 0, hi = keys.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (dayBefore ? keys[mid] < key : keys[mid] <= key) lo = mid + 1; else hi = mid }
    const best: string | null = lo > 0 ? keys[lo - 1] : null
    if (best && (Date.parse(key) - Date.parse(best)) / 864e5 <= 10) {
      // kurs z pamięci, ale dni tuż przed datą nie zostały potwierdzone w NBP: mogła wyjść nowsza tabela
      const cov = this.covered(ccy)
      if (cov && cov.to < addDays(key, -1) && best <= cov.to && !this.noted.has(ccy)) {
        this.noted.add(ccy)
        this.errors.push(`Kurs ${ccy} na ${key}: użyto tabeli z ${best}; nowszych tabel NBP nie udało się potwierdzić (sprawdzono do ${cov.to})`)
      }
      return { rate: series[best], source: 'nbp', day: best }
    }
    if (this.fallback[ccy]) {
      this.errors.push(`Brak kursu NBP ${ccy} na ${key}, użyto zapasowego ${this.fallback[ccy]}`)
      return { rate: this.fallback[ccy], source: 'fallback' }
    }
    // Zlecenie właściciela (18.12): brak kursu z danego dnia nie wyłącza wyceny – tymczasowo bierzemy najbliższy znany kurs
    // (najpierw ostatni wcześniejszy, inaczej pierwszy późniejszy) i zapisujemy to do adnotacji w widoku.
    const sub = best ?? keys[lo] ?? null
    if (sub) {
      const k = `${ccy} ${key}`
      if (!this.staleSeen.has(k)) { this.staleSeen.add(k); this.stale.push({ ccy, day: key, from: sub }) }
      return { rate: series[sub], source: 'nearest', day: sub }
    }
    throw new Error(`Brak kursu ${ccy} na ${key}`)
  }
}
