/** Audyt #165: symulator sprzedaży odrzuca ujemną cenę i błędną ilość przy polu, bez kwot; po poprawie liczy od razu; nic nie zapisuje. Dane fikcyjne. */
import { test, expect, start, tab, state, acc, tx, NOW } from './helpers'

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
  await expect(sim.locator('.kpis')).toContainText('−50,00 zł')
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
  await expect(sim.locator('.kpis')).toContainText('−200,00 zł')
  await p.fill('150')
  await expect(sim.locator('.kpis')).toContainText('−50,00 zł')
  await expect(sim.getByRole('alert')).toHaveCount(0)
  // symulacja nic nie zapisuje, a po przeładowaniu ekran liczy to samo
  expect(await state(page)).toEqual(before)
  await page.reload(); await tab(page, /Optymalizuj/)
  await expect(sim.locator('.kpis')).toContainText('−50,00 zł')
  expect(await state(page)).toEqual(before)
})

test('symulacja: błędny zapis (1e999, 1e) z klawiatury i wklejony ma komunikat przy polu; puste pole go nie ma; po poprawie −50 zł, baza bez zmian', async ({ page }) => {
  await start(page, {
    accounts: [acc(1, 'Alfa')],
    tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 5000 }), tx('Test|1', '2025-01-15', 'BUY', { symbol: 'ABC.PL', quantity: 1, price: 200 })],
    prices: [{ symbol: 'ABC.PL', price: 150, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }],
  })
  const before = await state(page)
  await tab(page, /Optymalizuj/)
  const sim = page.locator('.card', { has: page.getByRole('heading', { name: 'Co jeśli sprzedam?' }) })
  const q = sim.getByLabel('Ilość'), p = sim.getByLabel(/^Cena/)
  await expect(sim.locator('.kpis')).toContainText('−50,00 zł')
  for (const [field, id] of [[p, 'sym-p-err'], [q, 'sym-q-err']] as const) {
    const other = field === p ? q : p
    await other.fill(field === p ? '1' : '150')
    for (const [bad, paste] of [['1e999', false], ['1e', false], ['1e999', true]] as const) {
      await field.fill('') // celowe wyczyszczenie: brak komunikatu
      await expect(field).toHaveAttribute('aria-invalid', 'false')
      await expect(sim.locator('#' + id)).toHaveCount(0)
      await field.focus()
      if (paste) await page.keyboard.insertText(bad); else await field.pressSequentially(bad)
      await expect(sim.locator('#' + id)).toHaveText('To nie jest poprawna liczba.')
      await expect(field).toHaveAttribute('aria-invalid', 'true')
      await expect(sim.locator('.kpis')).toHaveCount(0)
    }
    await field.fill(field === p ? '150' : '1')
    await expect(sim.getByRole('alert')).toHaveCount(0)
    await expect(sim.locator('.kpis')).toContainText('−50,00 zł')
  }
  expect(await state(page)).toEqual(before)
})

/** Audyt #140: symulator pokazuje przy wyniku, jakiego kursu użył (potwierdzony NBP albo zapasowy – wtedy jako szacunek). */
const day = (back: number) => new Date(NOW.getTime() - back * 864e5).toISOString().slice(0, 10)
const eur = (meta: Record<string, unknown>[]) => ({
  accounts: [acc(1, 'Alfa')],
  tx: [tx('Test|1', '2025-01-15', 'BUY', { symbol: 'ABC.EU', quantity: 10, price: 100, currency: 'EUR' })],
  prices: [{ symbol: 'ABC.EU', price: 150, currency: 'EUR', asOf: day(1) + 'T16:00:00.000Z', source: 'ręcznie' }],
  meta,
})

test('kurs zapasowy: przy wyniku źródło, użyty kurs i dopisek „szacunek” (10 × 150 EUR przy kursie 4)', async ({ page }) => {
  await start(page, eur([{ key: 'fxFallback', value: { EUR: 4 } }]))
  await tab(page, /Optymalizuj/)
  const sim = page.locator('.card', { has: page.getByRole('heading', { name: 'Co jeśli sprzedam?' }) })
  await expect(sim.locator('.kpis')).toContainText('6000,00 zł')
  const note = sim.locator('#symulacja-kurs')
  await expect(note).toContainText('Szacunek')
  await expect(note).toContainText('kursu zapasowego 4')
  await expect(note).toContainText('przybliżone')
  await page.reload(); await tab(page, /Optymalizuj/)
  await expect(sim.locator('#symulacja-kurs')).toContainText('kursu zapasowego 4')
})

test('kurs potwierdzony z NBP: wynik z innym kursem bez dopisku „szacunek”, z datą tabeli', async ({ page }) => {
  await start(page, eur([{ key: 'fx', value: { EUR: { '2025-01-14': 4, [day(2)]: 4.25 } } }]))
  await tab(page, /Optymalizuj/)
  const sim = page.locator('.card', { has: page.getByRole('heading', { name: 'Co jeśli sprzedam?' }) })
  await expect(sim.locator('.kpis')).toContainText('6375,00 zł')
  await expect(sim.locator('#symulacja-kurs')).toHaveCount(0)
  await expect(sim).toContainText('Kurs EUR: tabela NBP z')
})
