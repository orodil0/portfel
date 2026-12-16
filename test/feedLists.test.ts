import { describe, expect, it } from 'vitest'
// @ts-ignore – moduł JS uruchamiany w GitHub Actions
import { expandList } from '../feed/parse.mjs'
import { feedIdFor } from '../src/core/sources/feed'

// @ts-ignore – surowy tekst pliku (Vite ?raw)
import raw from '../feed/symbols.json?raw'
const cfg = JSON.parse(raw as string)
const all: { id: string; label: string; currency: string; sources: { yahoo: string }[] }[] = cfg.lists.flatMap(expandList)

describe('szeroka lista notowań', () => {
  it('rozwinięcie listy: id = klucz + przyrostek, symbol Yahoo z wyjątkami', () => {
    const [a, b] = expandList({ kind: 'akcja', currency: 'USD', suffix: '', symbols: { AAA: 'Spółka A', BBBB: 'Spółka B' }, yahoo: { BBBB: 'BBB-B' } })
    expect(a).toMatchObject({ id: 'AAA', kind: 'akcja', currency: 'USD', strictCurrency: true, sources: [{ yahoo: 'AAA' }] })
    expect(b.sources).toEqual([{ yahoo: 'BBB-B' }])
    expect(expandList({ kind: 'ETF', currency: 'EUR', suffix: '.DE', symbols: { XXXX: 'Fundusz' } })[0]).toMatchObject({ id: 'XXXX.DE', kind: 'inne', sources: [{ yahoo: 'XXXX.DE' }] })
  })
  it('konfiguracja: identyfikatory unikalne, każdy ma nazwę i walutę', () => {
    const ids = [...cfg.extra.map((e: any) => e.id), ...all.map(e => e.id)]
    expect(ids.filter((x, i) => ids.indexOf(x) !== i)).toEqual([])
    expect(all.filter(e => !e.label || !/^[A-Z]{3}$/.test(e.currency))).toEqual([])
    expect(all.length).toBeGreaterThan(150)
  })
  it('symbol bez giełdy: najpierw GPW, potem bez przyrostka, na końcu Xetra', () => {
    expect(feedIdFor('PEP')).toEqual(['PEP.WA', 'PEP', 'PEP.DE']) // Polenergia przed PepsiCo
    expect(feedIdFor('PEP.US')).toEqual(['PEP'])
    expect(feedIdFor('IUSA.DE')).toEqual(['IUSA.DE'])
    expect(feedIdFor('UDVD.UK')).toEqual(['UDVD.UK', 'UDVD'])
    expect(feedIdFor('MC.FR')).toEqual(['MC.PA'])
  })
  it('aliasy tickerów GPW: jeden ticker na nazwę, bez kolizji z identyfikatorami list', () => {
    const names = Object.values(cfg.gpwAliases as Record<string, string>)
    expect(names.filter((x, i) => names.indexOf(x) !== i)).toEqual([])
    expect(Object.keys(cfg.gpwAliases).filter(t => Object.values(cfg.gpwTickers).includes(t))).toEqual([])
    expect(cfg.gpwAliases['11B']).toBe('11BIT')
  })
})
