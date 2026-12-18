import { beforeEach, describe, expect, it } from 'vitest'
import { FX, resetFxSession, type Fetcher } from '../src/core/fx'

/** Sztuczne źródło: tabele z podanych dni; liczy zapytania. Liczby nie są kursami historycznymi NBP. */
function source(tables: Record<string, number>, fail?: (url: string) => number | 'net' | null) {
  const calls: string[] = []
  const f: Fetcher = async url => {
    calls.push(url)
    const bad = fail?.(url)
    if (bad === 'net') throw new Error('offline')
    if (bad) return { ok: false, status: bad, json: async () => ({}) }
    const [, s, e] = /\/(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})\//.exec(url)!
    const rates = Object.entries(tables).filter(([d]) => d >= s && d <= e).map(([effectiveDate, mid]) => ({ effectiveDate, mid }))
    return rates.length ? { ok: true, status: 200, json: async () => ({ rates }) } : { ok: false, status: 404, json: async () => ({}) }
  }
  return { f, calls }
}
beforeEach(resetFxSession)

describe('#56: pamięć kursów nie pomija najnowszej tabeli', () => {
  it('przykład z audytu: po odświeżeniu 400 zł za 100 EUR, powtórzenie nie pobiera ponownie', async () => {
    const src = source({ '2026-12-15': 4.0 })
    const fx = new FX({ EUR: { '2026-11-25': 4.1, '2026-12-14': 4.2 } }, {}, src.f)
    await fx.ensure('EUR', '2026-12-16', '2026-12-16', '2026-12-16')
    expect(src.calls.length).toBe(1)
    expect(100 * fx.rate('EUR', '2026-12-16')).toBe(400)
    expect(fx.covered('EUR')).toEqual({ from: '2026-12-02', to: '2026-12-15' })
    await fx.ensure('EUR', '2026-12-16', '2026-12-16', '2026-12-16')
    expect(src.calls.length).toBe(1)
    expect(fx.errors).toEqual([])
  })
  it('weekend i dzień wolny: piątkowa tabela dla poniedziałku, bez ostrzeżeń', async () => {
    const src = source({ '2026-12-11': 4.3 }) // piątek; 12–13 weekend
    const fx = new FX({}, {}, src.f)
    await fx.ensure('EUR', '2026-12-14', '2026-12-14', '2026-12-20')
    expect(fx.rate('EUR', '2026-12-14')).toBe(4.3)        // D−1 (podatek)
    expect(fx.rate('EUR', '2026-12-14', false)).toBe(4.3) // wycena na dzień
    expect(fx.errors).toEqual([])
  })
  it('błąd HTTP nie zamyka zakresu: dziura zostaje do sprawdzenia i znika po odzyskaniu źródła', async () => {
    let down = true
    const src = source({ '2026-06-01': 4.4, '2026-12-15': 4.0 }, () => (down ? 500 : null))
    const fx = new FX({}, {}, src.f)
    await fx.ensure('EUR', '2026-12-16', '2026-12-16', '2026-12-20')
    expect(fx.covered('EUR')).toBeNull()
    expect(fx.errors.join()).toMatch(/HTTP 500/)
    down = false
    await fx.ensure('EUR', '2026-12-16', '2026-12-16', '2026-12-20')
    expect(fx.covered('EUR')).toEqual({ from: '2026-12-02', to: '2026-12-16' })
    expect(fx.rate('EUR', '2026-12-16')).toBe(4.0)
  })
  it('awaria sieci: kurs z pamięci jest użyty, ale z widocznym statusem; kurs zapasowy też jest zgłaszany', async () => {
    const src = source({}, () => 'net')
    const fx = new FX({ EUR: { '2026-12-10': 4.2 }, '@EUR': { from: 20261101, to: 20261210 } } as any, { USD: 4.0 }, src.f)
    await fx.ensure('EUR', '2026-12-16', '2026-12-16', '2026-12-16')
    expect(fx.rate('EUR', '2026-12-16')).toBe(4.2)
    expect(fx.errors.join(' | ')).toMatch(/NBP niedostępny.*użyto tabeli z 2026-12-10.*sprawdzono do 2026-12-10/)
    expect(fx.rate('USD', '2026-12-16')).toBe(4.0)
    expect(fx.errors.join(' | ')).toMatch(/użyto zapasowego 4/)
  })
  it('starsza pamięć bez zakresu: sprawdza końcówkę i dziurę, nie całą historię', async () => {
    const old: Record<string, number> = {}
    for (let d = new Date('2026-01-02T12:00:00Z'); d < new Date('2026-12-01T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6) old[d.toISOString().slice(0, 10)] = 4.2
    const src = source({ '2026-12-15': 4.0 })
    const fx = new FX({ EUR: old }, {}, src.f)
    await fx.ensure('EUR', '2026-03-01', '2026-12-16', '2026-12-16')
    expect(src.calls.length).toBe(1)
    expect(src.calls[0]).toMatch(/2026-11-01\/2026-12-16/)
  })
})

describe('#69: indeks dat kursów daje te same wyniki co pełny skan', () => {
  /** Wzorzec: poprzednia implementacja – skan wszystkich dat. */
  const scan = (series: Record<string, number>, when: string, dayBefore: boolean, fallback?: number): number | string => {
    const key = when.slice(0, 10)
    let best: string | null = null
    for (const k in series) if ((dayBefore ? k < key : k <= key) && (!best || k > best)) best = k
    if (best && (Date.parse(key) - Date.parse(best)) / 864e5 <= 10) return series[best]
    if (fallback) return fallback
    // kurs zastępczy (zlecenie właściciela 18.12): ostatni wcześniejszy, inaczej pierwszy późniejszy; bez żadnego kursu – błąd
    const later = Object.keys(series).filter(k => !(dayBefore ? k < key : k <= key)).sort()[0]
    const sub = best ?? later
    return sub ? series[sub] : `Brak kursu EUR na ${key}`
  }
  const get = (fx: FX, when: string, dayBefore: boolean): number | string => { try { return fx.rate('EUR', when, dayBefore) } catch (e: any) { return e.message } }
  // dni robocze stycznia–marca 2026 bez dat w kolejności, z luką 12–27 lutego
  const series: Record<string, number> = {}
  for (let i = 89; i >= 0; i--) { const d = new Date(Date.UTC(2026, 0, 1 + i)); const k = d.toISOString().slice(0, 10); if (d.getUTCDay() % 6 && !(k >= '2026-02-12' && k <= '2026-02-27')) series[k] = 4 + i / 1000 }
  const days = Array.from({ length: 110 }, (_, i) => new Date(Date.UTC(2025, 11, 25 + i)).toISOString().slice(0, 10))

  it('D−1, dzień wyceny, weekend, luka, wiek 10 i 11 dni, brak kursu – każdy dzień z zakresu, bez i z kursem zapasowym', () => {
    for (const fb of [undefined, 4.5]) {
      const fx = new FX({ EUR: series }, fb ? { EUR: fb } : {}, null)
      for (const d of days) for (const before of [true, false]) expect(get(fx, d + 'T15:00:00.000Z', before), `${d} ${before}`).toBe(scan(series, d, before, fb))
    }
    const fx = new FX({ EUR: series }, {}, null)
    expect(fx.rate('PLN', '2026-01-05')).toBe(1)
    expect(get(fx, '2026-02-21', false)).toBe(series['2026-02-11']) // 10 dni po ostatniej tabeli: jeszcze ważna
    expect(get(fx, '2026-02-22', false)).toBe(series['2026-02-11']) // 11 dni: kurs zastępczy z 11.02 z adnotacją
    expect(fx.stale.find(x => x.day === '2026-02-22')).toEqual({ ccy: 'EUR', day: '2026-02-22', from: '2026-02-11' })
    expect(get(new FX({}, {}, null), '2026-02-22', false)).toBe('Brak kursu EUR na 2026-02-22') // żadnego kursu tej waluty: nadal brak
    expect(get(fx, '2026-01-03', true)).toBe(series['2026-01-02']) // sobota → piątek
    expect(get(fx, '2026-01-05', true)).toBe(series['2026-01-02']) // poniedziałek, D−1 → piątek
    expect(get(fx, '2026-01-05', false)).toBe(series['2026-01-05'])
  })
  it('komunikat o kursie zapasowym bez zmian', () => {
    const fx = new FX({ EUR: series }, { EUR: 4.5 }, null)
    fx.rate('EUR', '2025-06-01')
    expect(fx.errors).toEqual(['Brak kursu NBP EUR na 2025-06-01, użyto zapasowego 4.5'])
  })
  it('po ensure nowsza data i korekta tej samej daty obowiązują od razu', async () => {
    const src = source({ '2026-12-14': 4.25, '2026-12-15': 4.0 })
    const fx = new FX({ EUR: { '2026-11-25': 4.1, '2026-12-14': 4.2 } }, {}, src.f)
    expect(fx.rate('EUR', '2026-12-16', false)).toBe(4.2) // indeks zbudowany przed pobraniem
    await fx.ensure('EUR', '2026-12-01', '2026-12-16', '2026-12-16')
    expect(fx.rate('EUR', '2026-12-16', false)).toBe(4.0)
    expect(fx.rate('EUR', '2026-12-15', true)).toBe(4.25)
    fx.cache.EUR['2026-12-16'] = 3.9; fx.touch('EUR') // ręczne dopisanie kursu
    expect(fx.rate('EUR', '2026-12-16', false)).toBe(3.9)
  })
  it('10 000 odczytów z 1800 dat: wyraźnie szybciej niż skan (bez sztywnego limitu czasu)', () => {
    const big: Record<string, number> = {}
    const ds = Array.from({ length: 1800 }, (_, i) => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10))
    ds.forEach((d, i) => { big[d] = 4 + i / 1e4 })
    const fx = new FX({ EUR: big }, {}, null)
    const t0 = globalThis.performance.now(); let a = 0
    for (let i = 0; i < 10000; i++) a += fx.rate('EUR', ds[1 + (i % 1799)])
    const t1 = globalThis.performance.now(); let b = 0
    for (let i = 0; i < 10000; i++) b += scan(big, ds[1 + (i % 1799)], true) as number
    const t2 = globalThis.performance.now()
    expect(a).toBe(b)
    expect(t1 - t0).toBeLessThan(t2 - t1)
    console.log(`#69 pomiar: indeks ${(t1 - t0).toFixed(1)} ms, skan ${(t2 - t1).toFixed(1)} ms`)
  })
})

describe('kurs zastępczy z adnotacją (zlecenie właściciela 18.12)', () => {
  const fx = () => new FX({ EUR: { '2026-12-16': 4.2, '2026-12-17': 4.3 }, USD: { '2026-12-17': 4 } }, {}, null)
  it('brak kursu z dnia: ostatni wcześniejszy kurs, a gdy go nie ma – pierwszy późniejszy; zapis do adnotacji', () => {
    const f = fx()
    expect(f.rate('EUR', '2027-03-01', false)).toBe(4.3) // najbardziej aktualny znany
    expect(f.rate('EUR', '2025-01-03')).toBe(4.2) // nic wcześniejszego: najbliższy późniejszy
    expect(f.rate('EUR', '2025-01-03')).toBe(4.2) // ten sam dzień nie dubluje adnotacji
    expect(f.rate('EUR', '2026-12-18')).toBe(4.3) // w oknie 10 dni: zwykły kurs, bez adnotacji
    expect(f.stale).toEqual([{ ccy: 'EUR', day: '2027-03-01', from: '2026-12-17' }, { ccy: 'EUR', day: '2025-01-03', from: '2026-12-16' }])
    expect(f.staleSummary()).toEqual([{ ccy: 'EUR', days: 2, first: '2025-01-03', last: '2027-03-01', from: ['2026-12-16', '2026-12-17'] }])
  })
  it('kurs zapasowy wpisany przez użytkownika ma pierwszeństwo; waluta bez żadnego kursu nadal zgłasza brak', () => {
    const f = new FX({ EUR: { '2026-12-17': 4.3 } }, { EUR: 4.5 }, null)
    expect(f.rate('EUR', '2025-01-03')).toBe(4.5); expect(f.stale).toEqual([])
    expect(() => fx().rate('CHF', '2026-12-18')).toThrow(/Brak kursu CHF na 2026-12-18/)
  })
})
