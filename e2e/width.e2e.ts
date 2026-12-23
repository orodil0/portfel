/**
 * Audyt #74 pkt 2: żadna z sześciu zakładek nie przewija całej strony w bok – 320 px (najwęższy telefon) i 390 px, z danymi
 * w każdej tabeli (pozycje, podatek, dywidendy, limity wpłat, operacje, rachunki). Dane fikcyjne.
 */
import { test, expect, start, tab, acc, tx } from './helpers'

const A = 'Test|1', IKE = 'Test|2', IKZE = 'Test|3', REP = 'Test|4', EUR = 'Test|5'
const DATA = {
  accounts: [acc(1, 'Rachunek maklerski główny'), acc(2, 'Konto emerytalne IKE w domu maklerskim', { wrapper: 'IKE' }), acc(3, 'IKZE obligacje i fundusze', { wrapper: 'IKZE' }),
    acc(4, 'Rachunek znany tylko z raportu'), acc(5, 'Rachunek walutowy w euro', { currency: 'EUR' })],
  tx: [
    ...[2022, 2023, 2024, 2025, 2026].flatMap(y => [tx(IKE, `${y}-02-10`, 'DEPOSIT', { amount: 12_345.67 }), tx(IKZE, `${y}-03-10`, 'DEPOSIT', { amount: 9_876.54 })]),
    tx(A, '2025-01-10', 'DEPOSIT', { amount: 250_000 }),
    tx(A, '2025-01-15', 'BUY', { symbol: 'DLUGANAZWASPOLKI.PL', name: 'Bardzo Długa Nazwa Spółki Akcyjnej', quantity: 1234.5678, price: 98.76, fee: 12.34 }),
    tx(A, '2025-02-15', 'BUY', { symbol: 'ABC.PL', name: 'ABC', quantity: 100, price: 150, fee: 5 }),
    tx(A, '2026-03-15', 'SELL', { symbol: 'ABC.PL', name: 'ABC', quantity: 40, price: 210.55, fee: 5 }),
    tx(A, '2026-04-15', 'SELL', { symbol: 'DLUGANAZWASPOLKI.PL', quantity: 234.5678, price: 87.65, fee: 7 }),
    tx(A, '2026-05-20', 'DIVIDEND', { symbol: 'ABC.PL', amount: 1234.56 }), tx(A, '2026-05-20', 'WHT', { symbol: 'ABC.PL', amount: -234.57 }),
    tx(A, '2026-06-20', 'DIVIDEND', { symbol: 'DLUGANAZWASPOLKI.PL', amount: 98_765.43 }), tx(A, '2026-06-20', 'WHT', { symbol: 'DLUGANAZWASPOLKI.PL', amount: -18_765.43 }),
    tx(IKE, '2023-04-01', 'BUY', { symbol: 'ETFSWIAT.PL', name: 'ETF na cały świat', quantity: 321, price: 123.45, fee: 0 }),
    tx(IKE, '2026-04-01', 'DIVIDEND', { symbol: 'ETFSWIAT.PL', amount: 4321.09 }),
    tx(IKZE, '2024-04-01', 'BUY', { symbol: 'OBLIG.PL', name: 'Obligacje skarbowe', quantity: 300, price: 100, fee: 0 }),
    tx(EUR, '2025-06-02', 'DEPOSIT', { amount: 20_000, currency: 'EUR' }),
    tx(EUR, '2025-06-03', 'BUY', { symbol: 'EUROSTOXX.DE', name: 'Fundusz europejski', quantity: 150, price: 98.5, currency: 'EUR', fee: 2 }),
    tx(EUR, '2026-06-03', 'DIVIDEND', { symbol: 'EUROSTOXX.DE', amount: 345.67, currency: 'EUR' }), tx(EUR, '2026-06-03', 'WHT', { symbol: 'EUROSTOXX.DE', amount: -51.85, currency: 'EUR' }),
  ],
  prices: [['DLUGANAZWASPOLKI.PL', 101.23, 'PLN'], ['ABC.PL', 199.99, 'PLN'], ['ETFSWIAT.PL', 234.56, 'PLN'], ['OBLIG.PL', 104.5, 'PLN'], ['EUROSTOXX.DE', 110.25, 'EUR']]
    .map(([symbol, price, currency]) => ({ symbol, price, currency, asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' })),
  snapshots: [{ account: REP, broker: 'Test', number: '4', asOf: '2026-11-30T12:00:00.000Z', cash: 1234.56, manual: true,
    positions: [{ symbol: 'RAPORT.PL', name: 'Papier znany tylko z raportu', quantity: 10, price: 321.09, currency: 'PLN', value: 3210.9, valueCurrency: 'PLN', cost: null }] }],
  meta: [{ key: 'fxFallback', value: { EUR: 4.3 } }],
}
const TABS = [/Portfel/, /Podatek/, /Optymalizuj/, /IKE\/IKZE/, /Transakcje/, /Więcej/]

for (const width of [320, 390]) test(`${width} px: sześć zakładek z danymi mieści się w szerokości ekranu`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 })
  await start(page, DATA)
  const wide: string[] = []
  for (const t of TABS) {
    await tab(page, t)
    await expect(page.locator('main')).not.toContainText('Wczytuję…')
    await page.waitForTimeout(300)
    // rozwinięte szczegóły też nie mogą poszerzać strony
    await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true }))
    const m = await page.evaluate(() => {
      const doc = document.documentElement, w = doc.clientWidth
      // elementy wystające poza ekran, które nie siedzą w kontenerze z własnym przewijaniem
      const scrolls = (e: Element | null): boolean => !!e && e !== doc && (/(auto|scroll|hidden)/.test(getComputedStyle(e).overflowX) || scrolls(e.parentElement))
      const out = [...document.querySelectorAll('main *, nav *')].filter(e => e.getBoundingClientRect().right > w + 0.5 && !scrolls(e.parentElement))
        .slice(0, 4).map(e => `${e.tagName.toLowerCase()}.${(e as HTMLElement).className} (${Math.round(e.getBoundingClientRect().right)} px)`)
      return { page: doc.scrollWidth, w, out }
    })
    if (m.page > m.w) wide.push(`${t.source}: strona ${m.page} px przy ${m.w} px – ${m.out.join('; ')}`)
  }
  expect(wide, 'zakładki szersze niż ekran').toEqual([])
})

// Odbiór fali 1: przy 320 px tabela pod mapą rachunków mieści kolumnę „Zysk” bez przewijania w bok
test('320 px: tabela mapy rachunków mieści się bez przewijania w bok', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await start(page, DATA)
  await tab(page, /Pozycje/)
  const box = page.locator('#mapa-rachunkow .scroll')
  await expect(box.locator('tbody tr').first()).toBeVisible()
  const m = await box.evaluate(e => ({ inner: e.scrollWidth, outer: e.clientWidth }))
  expect(m.inner, `tabela ${m.inner} px w polu ${m.outer} px`).toBeLessThanOrEqual(m.outer)
})

// Odbiór fali 1: kafelek mapy rachunków działa z klawiatury tak jak kliknięcie – wyróżnia wiersz rachunku w tabeli
test('mapa rachunków: kafelek wybierany klawiszem Enter wyróżnia wiersz w tabeli', async ({ page }) => {
  await start(page, DATA)
  await tab(page, /Pozycje/)
  const tile = page.locator('#mapa-rachunkow .tile').first()
  await expect(tile).toHaveAttribute('role', 'button')
  await expect(page.locator('#mapa-rachunkow tr.acc-hl')).toHaveCount(0)
  await tile.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#mapa-rachunkow tr.acc-hl')).not.toHaveCount(0)
})
