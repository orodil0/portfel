/** P1-3 w przeglądarce: zakup z godziną po południu i sprzedaż tego samego dnia bez godziny (południe z importu) – sprzedaż ma koszt z zakupu. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx } from './helpers'

const A = acc(1, 'Test 1', { manual: false })

test('zakup 15:00 i sprzedaż z południa tego samego dnia: koszt 100 zł, bez „sprzedaży bez zakupu”', async ({ page }) => {
  await start(page, { accounts: [A], tx: [
    { id: 1, ...tx(A.key, '2026-05-04', 'BUY', { date: '2026-05-04T13:00:00.000Z', symbol: 'X', quantity: 1, price: 100 }) },
    { id: 2, ...tx(A.key, '2026-05-04', 'SELL', { date: '2026-05-04T10:00:00.000Z', symbol: 'X', quantity: 1, price: 120 }) }] })
  await tab(page, /Podatek/)
  await page.locator('.card.row select').first().selectOption('2026')
  const kpi = (name: string) => page.locator('.kpis .kpi', { hasText: name }).first()
  await expect(kpi('Przychód')).toContainText('120,00 zł')
  await expect(kpi('Koszty')).toContainText('100,00 zł')
  await expect(kpi('Koszty')).not.toContainText('?')
  await expect(page.locator('#sprzedaz-bez-zakupu')).toHaveCount(0)
})
