/** Audyt #162: „Skąd ten wynik” – Kapitał i Wynik inwestycji, plusy po lewej, minusy po prawej, sumy pod kolumnami. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'

const data = {
  accounts: [acc(1, 'Alfa')],
  tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 1000 }), tx('Test|1', '2025-01-11', 'BUY', { symbol: 'ABC.PL', quantity: 1, price: 200 }),
    tx('Test|1', '2025-02-01', 'WITHDRAWAL', { amount: -200 }), tx('Test|1', '2025-03-01', 'DIVIDEND', { symbol: 'ABC.PL', amount: 30 }), tx('Test|1', '2025-03-02', 'FEE', { amount: -5 })],
  prices: [{ symbol: 'ABC.PL', price: 150, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }],
}

for (const [w, h] of [[320, 700], [390, 800], [768, 900], [1440, 900]]) test(`${w} px: rozbicie wyniku – kapitał 1000 − 200 = 800, wynik 30 − 55 = −25, wartość 775; bez przewijania w bok`, async ({ page }, info) => {
  await page.setViewportSize({ width: w, height: h })
  await start(page, data)
  await tab(page, /Analizy/)
  const card = page.locator('#wynik')
  await expect(card.locator('details')).toHaveJSProperty('open', true)
  const cap = card.locator('#rozbicie-kapital'), res = card.locator('#rozbicie-wynik')
  await expect(cap.locator('.split-cols > div').nth(0)).toContainText('Wpłaty'); await expect(cap.locator('.split-cols > div').nth(0)).toContainText('+1000,00 zł')
  await expect(cap.locator('.split-cols > div').nth(1)).toContainText('Wypłaty'); await expect(cap.locator('.split-cols > div').nth(1)).toContainText('−200,00 zł')
  await expect(cap.locator('.split-total')).toContainText('800,00 zł')
  await expect(res.locator('.split-cols > div').nth(0)).toContainText('Dywidendy'); await expect(res.locator('.split-cols > div').nth(0)).toContainText('+30,00 zł')
  await expect(res.locator('.split-cols > div').nth(1)).toContainText('Zmiana wyceny'); await expect(res.locator('.split-cols > div').nth(1)).toContainText('−50,00 zł')
  await expect(res.locator('.split-cols > div').nth(1)).toContainText('Opłaty'); await expect(res.locator('.split-cols > div').nth(1)).toContainText('−55,00 zł') // 50 + 5 razem
  await expect(res.locator('.split-total')).toContainText('−25,00 zł')
  await expect(card.locator('details > .split-total')).toContainText('775,00 zł')
  // zgodność z kaflem wyniku
  await expect(card.locator('.kpi.hl')).toContainText('−25,00 zł')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  // kolejność w kolumnach: lewa przed prawą (na wąskim ekranie jedna pod drugą)
  const a = await cap.locator('.split-cols > div').nth(0).boundingBox(), b = await cap.locator('.split-cols > div').nth(1).boundingBox()
  if (w <= 560) expect(b!.y).toBeGreaterThan(a!.y); else expect(b!.x).toBeGreaterThan(a!.x)
  await card.scrollIntoViewIfNeeded()
  await card.screenshot({ path: `test-results/rozbicie-${w}.png` })
  info.attach(`rozbicie-${w}`, { path: `test-results/rozbicie-${w}.png`, contentType: 'image/png' })
})

test('zwiększony tekst i ciemny motyw: kwoty bez obcięcia, bez przewijania w bok', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 }); await page.emulateMedia({ colorScheme: 'dark' })
  await start(page, data)
  await tab(page, /Analizy/)
  await page.addStyleTag({ content: 'html { font-size: 125% }' })
  const card = page.locator('#wynik')
  await expect(card.locator('#rozbicie-wynik .split-total')).toContainText('−25,00 zł')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  const clipped = await card.locator('.split li b').evaluateAll(els => els.some(e => e.scrollWidth > e.clientWidth + 1))
  expect(clipped).toBe(false)
})
