/** Kursy średnie NBP (tabela A). Podatek: kurs z ostatniego dnia roboczego PRZED transakcją. */
export type FxCache = Record<string, Record<string, number>>
export type Fetcher = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>

const API = (c: string, s: string, e: string) => `https://api.nbp.pl/api/exchangerates/rates/a/${c.toLowerCase()}/${s}/${e}/?format=json`
const day = (d: Date) => d.toISOString().slice(0, 10)
const addDays = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return day(d) }

let nbpDown = false  // po pierwszym błędzie sieci nie ponawiamy w tej sesji

export class FX {
  errors: string[] = []
  constructor(public cache: FxCache = {}, public fallback: Record<string, number> = {}, private fetcher: Fetcher | null = globalThis.fetch?.bind(globalThis) ?? null) {}

  /** Pobiera przedział (z zapasem 14 dni wstecz), w kawałkach po 93 dni. */
  async ensure(ccy: string, from: string, to: string) {
    ccy = ccy.toUpperCase()
    if (ccy === 'PLN' || !this.fetcher || nbpDown) return
    const series = (this.cache[ccy] ??= {})
    let s = addDays(from.slice(0, 10), -14)
    const end = to.slice(0, 10)
    const have = Object.keys(series).sort()
    if (have.length && have[0] <= addDays(s, 5) && have[have.length - 1] >= addDays(end, -4)) return
    while (s <= end) {
      const e = addDays(s, 92) < end ? addDays(s, 92) : end
      try {
        const r = await this.fetcher(API(ccy, s, e))
        if (r.ok) for (const row of (await r.json()).rates) series[row.effectiveDate] = row.mid
        else if (r.status !== 404) this.errors.push(`NBP ${ccy} ${s}..${e}: HTTP ${r.status}`)
      } catch (ex) {
        this.errors.push(`NBP niedostępny (${ccy}): ${ex}`)
        this.fetcher = null
        nbpDown = true
        return
      }
      s = addDays(e, 1)
    }
  }

  rate(ccy: string, when: string, dayBefore = true): number {
    ccy = ccy.toUpperCase()
    if (ccy === 'PLN') return 1
    const key = when.slice(0, 10)
    const series = this.cache[ccy] ?? {}
    let best: string | null = null
    for (const k in series) if ((dayBefore ? k < key : k <= key) && (!best || k > best)) best = k
    if (best && (Date.parse(key) - Date.parse(best)) / 864e5 <= 10) return series[best]
    if (this.fallback[ccy]) {
      this.errors.push(`Brak kursu NBP ${ccy} na ${key}, użyto zapasowego ${this.fallback[ccy]}`)
      return this.fallback[ccy]
    }
    throw new Error(`Brak kursu ${ccy} na ${key}`)
  }
}
