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
