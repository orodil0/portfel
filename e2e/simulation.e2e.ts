/** Audyt #165: symulator sprzedaży odrzuca ujemną cenę i błędną ilość przy polu, bez kwot; po poprawie liczy od razu; nic nie zapisuje. Dane fikcyjne. */
import { test, expect, start, tab, state, acc, tx } from './helpers'

test('symulacja: cena ujemna i błędna ilość dają błąd przy polu i brak kwot; po poprawie 1 × 150 wynik −50 zł bez przeładowania; cena 0 jest opisana', async ({ page }) => {
  await start(page, {
    accounts: [acc(1, 'Alfa')],
    tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 5000 }), tx('Test|1', '2025-01-15', 'BUY', { symbol: 'ABC.PL', quantity: 1, price: 200 })],
    prices: [{ symbol: 'ABC.PL', price: 150, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }],
  })
  const before = await state(page)
  await tab(page, /Optymalizuj/)
  const sim = page.locator('.card', { has: page.getByRole('heading', { name: 'Co jeśli sprzedam?' }) })
  const q = sim.getByLabel('Ilość'), p = sim.getByLabel(/^Cena/)
  await expect(sim.locator('.kpis')).toContainText('-50,00 zł')
  await p.fill('-10')
  await expect(sim.getByRole('alert')).toContainText('Cena nie może być ujemna')
  await expect(sim.locator('.kpis')).toHaveCount(0)
  await q.fill('0')
  await expect(sim.getByRole('alert')).toHaveCount(2)
  await expect(sim.locator('.kpis')).toHaveCount(0)
  await p.fill('1e999') // wklejona wartość nieskończona
  await expect(sim.locator('.kpis')).toHaveCount(0)
  await q.fill('1'); await p.fill('0')
  await expect(sim.getByRole('alert')).toHaveCount(0)
  await expect(sim).toContainText('Cena 0 oznacza sprzedaż za zero')
  await expect(sim.locator('.kpis')).toContainText('-200,00 zł')
  await p.fill('150')
  await expect(sim.locator('.kpis')).toContainText('-50,00 zł')
  await expect(sim.getByRole('alert')).toHaveCount(0)
  // symulacja nic nie zapisuje, a po przeładowaniu ekran liczy to samo
  expect(await state(page)).toEqual(before)
  await page.reload(); await tab(page, /Optymalizuj/)
  await expect(sim.locator('.kpis')).toContainText('-50,00 zł')
  expect(await state(page)).toEqual(before)
})
