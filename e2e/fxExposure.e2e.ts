/** #218: wpływ kursu od zakupu nie zależy od ekspozycji – ETF kupiony w EUR z ekspozycją USD, bez gotówki w EUR. Dane fikcyjne. */
import { test, expect, start, tab } from './helpers'
const A = { key: 'Test|1', broker: 'Test', number: '1', label: 'Rachunek testowy', wrapper: 'Zwykły' }
test('#218: kupiony w EUR, ekspozycja USD – 100 zł wpływu od zakupu przy EUR, scenariusz według ekspozycji USD', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await start(page, { accounts: [A], meta: [{ key: 'fx', value: { EUR: { '2025-02-03': 4, '2026-12-22': 5 }, USD: { '2025-02-03': 4, '2026-12-22': 4 } } }],
    prices: [{ symbol: 'SXR8.DE', price: 100, currency: 'EUR', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }],
    tx: [{ id: 1, account: A.key, date: '2025-02-04T12:00:00Z', type: 'DEPOSIT', quantity: 0, price: 0, amount: 100, currency: 'EUR', fee: 0, source: 'manual', extId: 'a' },
      { id: 2, account: A.key, date: '2025-02-04T12:00:00Z', type: 'BUY', symbol: 'SXR8.DE', quantity: 1, price: 100, amount: 0, currency: 'EUR', fee: 0, source: 'manual', extId: 'b' }] })
  await tab(page, /Analizy/)
  const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Waluty i wpływ kursów' }) })
  const bought = card.getByRole('region', { name: 'Faktyczny wpływ kursu od zakupu' })
  await expect(bought.locator('tbody tr')).toHaveText(['EUR100,00 zł'])
  await expect(bought.locator('tfoot')).toContainText('100,00 zł')
  const scen = card.getByRole('region', { name: 'Scenariusz zmiany kursów' })
  await expect(scen.locator('tbody tr')).toHaveText(['USD500,00 zł100,00%−50,00 zł'])
})
