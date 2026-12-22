/** Audyt #163: porównanie z FIFO w Podatku także w roku bez nowego wyboru pozycji, gdy wcześniejszy wybór zmienił koszt. Dane fikcyjne (źródło xtb, pozycje 1 i 2). */
import { test, expect, start, tab, acc, tx } from './helpers'

const x = (date: string, type: string, pos: string, price: number) => tx('Test|1', date, type, { symbol: 'ABC.US', quantity: 1, price, source: 'xtb', note: `pozycja ${pos}` })
const data = { accounts: [acc(1, 'XTB')], tx: [x('2025-02-01', 'BUY', '1', 100), x('2025-03-01', 'BUY', '2', 300), x('2025-04-01', 'SELL', '2', 350), x('2026-02-02', 'SELL', '1', 400)] }

test('2025: porównanie z wyborem pozycji (dochód 50 wobec 250); 2026: bez nowego wyboru, ale z różnicą z wcześniejszego roku (koszt 100 wobec 300, podatek 57 wobec 19)', async ({ page }) => {
  await start(page, data)
  await tab(page, /Podatek/)
  const box = page.locator('#wybor-pozycji')
  const year = page.locator('.card', { hasText: 'Rok podatkowy' }).locator('select')
  await year.selectOption('2025')
  await expect(box).toContainText('Sprzedaż wskazanych pozycji (XTB): 1')
  await expect(box.locator('tbody tr').nth(0)).toContainText('50,00 zł')
  await expect(box.locator('tbody tr').nth(1)).toContainText('250,00 zł')
  await year.selectOption('2026')
  await expect(box).toContainText('Wynik różni się od FIFO przez wcześniejszy wybór pozycji')
  await expect(box).not.toContainText('Sprzedaż wskazanych pozycji')
  await expect(box).toContainText('w roku 2025')
  await expect(box.locator('tbody tr').nth(0)).toContainText('100,00 zł') // koszt przyjęty
  await expect(box.locator('tbody tr').nth(0)).toContainText('57,00 zł')
  await expect(box.locator('tbody tr').nth(1)).toContainText('300,00 zł') // koszt FIFO
  await expect(box.locator('tbody tr').nth(1)).toContainText('19,00 zł')
  await expect(box.locator('tbody tr').nth(2)).toContainText('38,00 zł')
  // po przeładowaniu to samo
  await page.reload(); await tab(page, /Podatek/)
  await year.selectOption('2026')
  await expect(box).toContainText('w roku 2025')
})

test('bez wyboru pozycji i bez różnicy względem FIFO nie ma porównania', async ({ page }) => {
  await start(page, { accounts: [acc(1, 'XTB')], tx: [x('2025-02-01', 'BUY', '1', 100), x('2025-03-01', 'BUY', '2', 300), x('2025-04-01', 'SELL', '1', 350)] })
  await tab(page, /Podatek/)
  await expect(page.locator('#wybor-pozycji')).toHaveCount(0)
})

test('identyczny podatek (obie sprzedaże ze stratą), ale inny koszt z wcześniejszego wyboru: porównanie jest', async ({ page }) => {
  await start(page, { accounts: [acc(1, 'XTB')], tx: [x('2025-02-01', 'BUY', '1', 100), x('2025-03-01', 'BUY', '2', 300), x('2025-04-01', 'SELL', '2', 50), x('2026-02-02', 'SELL', '1', 50)] })
  await tab(page, /Podatek/)
  await page.locator('.card', { hasText: 'Rok podatkowy' }).locator('select').selectOption('2026')
  const box = page.locator('#wybor-pozycji')
  await expect(box).toContainText('Wynik różni się od FIFO')
  await expect(box.locator('tbody tr').nth(0)).toContainText('100,00 zł')
  await expect(box.locator('tbody tr').nth(1)).toContainText('300,00 zł')
  await expect(box.locator('tbody tr').nth(2)).toContainText('-200,00 zł')
})
