// Atrapa sieci dla testu generatora notowań (feed/build.mjs). Scenariusz w zmiennej FEED_MOCK (JSON). Dane zmyślone.
const sc = JSON.parse(process.env.FEED_MOCK ?? '{}')
globalThis.fetch = async url => {
  const u = String(url)
  if (u.includes('gpw.pl') && sc.gpwEtf) { // { "241": { "RRRR-MM-DD": [[nazwa, kurs]] } }
    const q = new URL(u).searchParams, [d, m, y] = q.get('date').split('-')
    const rows = sc.gpwEtf[q.get('type')]?.[`${y}-${m}-${d}`] ?? sc.gpwEtf[q.get('type')]?.['*'] ?? []
    return new Response(`<table><tbody>${rows.map(([n, v]) => `<tr><td>${n}</td><td>PLN</td><td></td><td></td><td></td><td>${String(v).replace('.', ',')}</td></tr>`).join('')}</tbody></table>`, { status: 200 })
  }
  if (u.includes('gpw.pl')) { if (sc.gpwEmpty) return new Response('<html><body></body></html>', { status: 200 }); throw new TypeError('fetch failed') } // archiwum GPW niedostępne albo puste
  if (u.includes('fred.stlouisfed.org')) {
    if (sc.fredDown) throw new TypeError('fetch failed')
    if (sc.fredBody) return new Response(sc.fredBody, { status: 200 })
    if (sc.fredEmpty) return new Response('observation_date,SP500\n2026-12-17,.\n', { status: 200 })
    return new Response('observation_date,SP500\n2026-12-16,6000\n2026-12-17,6060\n', { status: 200 })
  }
  if (u.includes('finance.yahoo.com')) {
    const sym = decodeURIComponent(u.match(/chart\/([^?]+)/)[1])
    if (sc.yahooDown === true || (sc.yahooDown ?? []).includes?.(sym)) throw new TypeError('fetch failed')
    const t = Date.parse('2026-12-17T12:00:00Z') / 1000
    return new Response(JSON.stringify({ chart: { result: [{ meta: { currency: 'USD' }, timestamp: [t], indicators: { quote: [{ close: [321] }] } }] } }), { status: 200 })
  }
  throw new Error('nieoczekiwany adres ' + u)
}
