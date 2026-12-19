/** Audyt #32: wyszukiwanie identyfikatora notowań z map zbudowanych raz na wersję listy – te same dopasowania co wyszukiwanie liniowe. */
import { describe, expect, it } from 'vitest'
import { feedIdFor, feedLookup, feedVersion, type FeedIndex, type FeedItem } from '../src/core/sources/feed'

/** Wyszukiwanie sprzed zmiany (wzorzec do porównania). */
function linear(idx: FeedIndex, symbol: string): string | null {
  const ids = new Set(idx.items.map(i => i.id))
  const hit = feedIdFor(symbol).find(c => ids.has(c))
  if (hit) return hit
  const name = symbol.toUpperCase().replace(/\.(PL|WA)$/, '')
  const gpwLike = !symbol.includes('.') || /\.(PL|WA)$/i.test(symbol)
  return idx.items.find(i => i.label?.toUpperCase() === name && i.id.endsWith('.WA'))?.id
    ?? (gpwLike ? idx.items.find(i => i.ticker === name && i.id.endsWith('.WA'))?.id : undefined) ?? null
}
const item = (id: string, label = id, ticker?: string): FeedItem => ({ id, label, kind: 'akcja', currency: 'PLN', ...(ticker ? { ticker } : {}) })
/** Lista jak w aplikacji: 894 instrumenty, w tym kolizje etykiet i tickerów. */
const big = (): FeedIndex => {
  const items = [item('PKO.WA', 'PKOBP'), item('CDR.WA', 'CDPROJEKT'), item('11BIT.WA', '11BIT', '11B'), item('AAA.WA', 'Alfa'), item('ALFA.DE', 'ALFA'), item('ALFA2.WA', 'ALFA'), item('ALFA3.WA', 'alfa'),
    item('DUP1.WA', 'X1', 'DUP'), item('DUP2.WA', 'X2', 'DUP'), item('AAPL', 'Apple'), item('SAP.DE', 'SAP'), item('ASML.AS', 'ASML'), item('MC.PA', 'LVMH'), item('^SPX', 'S&P 500'), item('ZAGR', 'ZAGR', 'ZAGRT')]
  for (let i = items.length; i < 894; i++) items.push(item(`S${i}.WA`, `SPOLKA${i}`, i % 3 ? undefined : `T${i}`))
  return { updated: '2026-12-18T06:00:00Z', count: 894, items }
}
const SYMBOLS = ['PKO.PL', 'PKOBP', 'pkobp', 'CDPROJEKT', 'CDR.PL', '11B.PL', '11B', '11B.US', 'ALFA', 'ALFA.PL', 'ALFA.DE', 'DUP', 'DUP.PL', 'DUP.US', 'AAPL.US', 'AAPL', 'SAP.DE', 'SAP', 'ASML.NL', 'MC.FR', '^SPX',
  'ZAGRT', 'ZAGR', 'NIEMA', 'NIEMA.PL', '', 'T300', 'T300.PL', 'SPOLKA400', 'S500.PL', 's500.wa', 'Alfa', 'X1', 'X2.PL']

describe('#32: indeks wyszukiwania notowań', () => {
  it('te same dopasowania co wyszukiwanie liniowe: pierwszeństwo identyfikatora, nazwy i tickery GPW, kolizje nazw', () => {
    const idx = big(), look = feedLookup(idx)
    for (const s of SYMBOLS) expect(look.find(s), `symbol „${s}”`).toBe(linear(idx, s))
    // wybrane reguły wprost
    expect(look.find('PKO.PL')).toBe('PKO.WA')          // identyfikator z symbolu
    expect(look.find('PKOBP')).toBe('PKO.WA')           // nazwa skrócona z GPW
    expect(look.find('11B.PL')).toBe('11BIT.WA')        // ticker brokera
    expect(look.find('11B.US')).toBeNull()              // ticker GPW nie dotyczy symbolu z innej giełdy
    expect(look.find('ALFA')).toBe('ALFA.DE')           // bez giełdy: kandydat ALFA.DE z identyfikatora ma pierwszeństwo przed etykietą
    expect(look.find('ALFA.PL')).toBe('AAA.WA')         // kolizja etykiety: pierwszy instrument .WA na liście (wielkość liter bez znaczenia)
    expect(look.find('DUP')).toBe('DUP1.WA')            // kolizja tickera: pierwszy na liście
    expect(look.find('ZAGRT')).toBeNull()               // ticker instrumentu spoza GPW nie jest używany
  })

  it('losowe symbole na dużej liście: zero różnic względem wyszukiwania liniowego', () => {
    const idx = big(), look = feedLookup(idx)
    let diff = 0
    for (let i = 0; i < 3000; i++) {
      const base = ['S' + (i % 900), 'SPOLKA' + (i % 900), 'T' + (i % 900), 'X' + i][i % 4], s = base + ['', '.PL', '.WA', '.US', '.DE'][i % 5]
      if (look.find(s) !== linear(idx, s)) diff++
    }
    expect(diff).toBe(0)
  })

  it('wymiana listy: nowa wersja daje nowe mapy, stara lista (kopia offline) nadal odpowiada po swojemu', () => {
    const old = big(), next: FeedIndex = { ...old, updated: '2026-12-19T06:00:00Z', items: [...old.items.filter(i => i.id !== 'PKO.WA'), item('NOWA.WA', 'NOWA')] }
    expect(feedVersion(next)).not.toBe(feedVersion(old))
    const a = feedLookup(old), b = feedLookup(next)
    expect([a.find('PKOBP'), a.find('NOWA')]).toEqual(['PKO.WA', null])
    expect([b.find('PKOBP'), b.find('NOWA')]).toEqual([null, 'NOWA.WA'])
    expect(a.version).toBe(feedVersion(old))
  })

  it('pomiar: 10, 100 i 500 symboli na liście 894 instrumentów – przed (liniowo) i po (mapy)', () => {
    const idx = big()
    const symbols = (n: number) => [...Array(n)].map((_, i) => ['SPOLKA' + (890 - i), 'T' + (888 - i * 3 % 880), 'BRAK' + i][i % 3])
    const ms = (f: () => void) => { const t = performance.now(); for (let r = 0; r < 20; r++) f(); return (performance.now() - t) / 20 }
    const rows = [10, 100, 500].map(n => {
      const list = symbols(n)
      const before = ms(() => { for (const s of list) linear(idx, s) })
      const after = ms(() => { const look = feedLookup(idx); for (const s of list) look.find(s) })
      return { n, before: +before.toFixed(3), after: +after.toFixed(3) }
    })
    console.log('#32 pomiar (ms, średnia z 20 przebiegów, po – łącznie z budową map): ' + rows.map(r => `${r.n} symboli: ${r.before} → ${r.after}`).join('; '))
    expect(rows[2].after).toBeLessThan(rows[2].before)
  })
})
