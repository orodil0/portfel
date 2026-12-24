/**
 * Atrapa modułu dodatkowego do testów zgodności – bez żadnej logiki biznesowej. Sprawdza tylko, że aplikacja poprawnie ładuje moduł,
 * montuje i sprząta jego widoki oraz przeżywa jego błędy. Zachowanie ustawia się parametrami adresu pliku:
 *   ?fail=activate|mount|unmount|change – w którym miejscu atrapa rzuca wyjątek,
 *   ?requires=^2.0 – jakiej wersji interfejsu wymaga.
 * Zdarzenia zapisuje w `globalThis.__extStub.events`.
 */
const q = new URL(import.meta.url).searchParams
const fail = q.get('fail')
const log = (globalThis.__extStub ??= { events: [] })
const boom = where => { throw new Error(`atrapa: błąd (${where})`) }
const el = (tag, text, attrs = {}) => { const e = document.createElement(tag); e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e }

export default {
  manifest: { id: 'atrapa', name: 'Atrapa', version: '0.0.1', requires: q.get('requires') ?? '^1.0' },
  activate(host) {
    if (fail === 'activate') boom('activate')
    log.events.push(`activate ${host.version}`)
    host.ui.onChange(() => { log.events.push('change'); if (fail === 'change') boom('change') })
    const slot = name => (box, ctx) => {
      if (fail === 'mount' && name === 'dashboardTile') boom('mount')
      log.events.push(`mount ${name} ${ctx.scope}`)
      const draw = () => {
        const s = host.snapshot(ctx.scope)
        const value = s.positions.reduce((t, p) => t + (p.valuePln ?? 0), 0) + s.cash.reduce((t, c) => t + c.pln, 0)
        box.replaceChildren(
          el('b', `Atrapa (${name})`),
          el('div', `zakres ${s.scope} · rachunki ${s.accounts.length} · pozycje ${s.positions.length} · wartość ${Math.round(value)} zł · podatek ${host.tax.year().taxTotal} zł`, { 'data-stub': 'summary' }),
        )
        if (name === 'dashboardTile') {
          const b = el('button', 'Otwórz widok atrapy'); b.addEventListener('click', () => host.ui.openView()); box.append(b)
          // interfejs 1.1: majątek poza rachunkami (moduł wymagający ^1.0 sprawdza, czy aplikacja już go podaje)
          if (host.wealth) {
            const out = el('div', '', { 'data-stub': 'wealth' }); box.append(out)
            void host.wealth.summary().then(w => { out.textContent = `majątek netto ${Math.round(w.netWorth.total)} zł · oszczędności ${w.savings.length} · dostępne ${Math.round(w.netWorth.available)} zł` })
          }
        }
        else {
          const out = el('span', '', { 'data-stub': 'saved' }), b = el('button', 'Zapisz w danych atrapy')
          const show = async () => { out.textContent = ` zapisano: ${(await host.storage.get('licznik')) ?? 0}` }
          b.addEventListener('click', async () => { await host.storage.set('licznik', ((await host.storage.get('licznik')) ?? 0) + 1); await show() })
          box.append(b, out); void show()
        }
      }
      draw()
      const stop = host.ui.onChange(draw)
      return () => { stop(); log.events.push(`unmount ${name}`); if (fail === 'unmount') boom('unmount') }
    }
    return { slots: { dashboardTile: slot('dashboardTile'), moreView: slot('moreView') }, dispose() { log.events.push('dispose') } }
  },
}
