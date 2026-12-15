// Cloudflare Worker: pośrednik notowań dla aplikacji Portfel.
// Przekazuje tylko /chart/<symbol> do Yahoo, dodaje CORS dla Twojej domeny i cache 6 h.
// Nie przyjmuje ani nie zapisuje żadnych danych użytkownika.
const ALLOWED_ORIGINS = ['http://localhost:5173', 'http://localhost:4173'] // + adres aplikacji po publikacji
const SYMBOL = /^[A-Za-z0-9.^=\-]{1,20}$/

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url)
    const origin = req.headers.get('Origin') || ''
    const cors = { 'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0], 'Vary': 'Origin' }
    const m = url.pathname.match(/^\/chart\/([^/]+)$/)
    if (req.method !== 'GET' || !m || !SYMBOL.test(decodeURIComponent(m[1]))) return new Response('Not found', { status: 404, headers: cors })
    const q = new URLSearchParams()
    for (const k of ['period1', 'period2', 'interval', 'range']) if (url.searchParams.has(k)) q.set(k, url.searchParams.get(k))
    const target = `https://query1.finance.yahoo.com/v8/finance/chart/${m[1]}?${q}&events=div,split&includeAdjustedClose=true`
    const cache = caches.default, key = new Request(target)
    let res = await cache.match(key)
    if (!res) {
      const up = await fetch(target, { headers: { 'User-Agent': 'Mozilla/5.0' } })
      res = new Response(up.body, { status: up.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=21600' } })
      if (up.ok) ctx.waitUntil(cache.put(key, res.clone()))
    }
    return new Response(res.body, { status: res.status, headers: { ...Object.fromEntries(res.headers), ...cors } })
  },
}
