/** #68: podgląd przywracania ostrzega o dwóch ISIN pod jednym symbolem, niczego nie blokuje i niczego nie zmienia. */
import { test, expect, start, tab, state, acc, tx } from './helpers'

const A = acc(1, 'Rachunek testowy')
const buy = (id: number, isin: string) => ({ id, ...tx(A.key, `2026-03-0${id}`, 'BUY', { symbol: 'ABC', isin, quantity: 1, price: 10, source: 'csv', extId: `csv:${id}` }) })
const copy = { app: 'portfel', version: 2, accounts: [A], tx: [buy(1, 'DE0000000001'), buy(2, 'DE0000000002')], snapshots: [], prices: [], losses: [], issues: [], settings: {} }

for (const [name, width] of [['telefon', 390], ['komputer', 1280]] as const) {
  test(`${name}: ostrzeżenie w podglądzie kopii, „Anuluj” nie zmienia danych`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await start(page, { accounts: [A], tx: [buy(1, 'DE0000000001')] })
    await tab(page, /Więcej/)
    const before = await state(page)
    await page.locator('input[type=file][accept=".json"]').setInputFiles({ name: 'kopia.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(copy)) })
    const preview = page.locator('.card.warn', { hasText: 'Przywrócić kopię?' })
    await expect(preview.locator('#uwagi-o-danych')).toContainText('Symbol ABC ma w kopii różne numery ISIN: DE0000000001 i DE0000000002')
    await expect(preview.getByRole('button', { name: 'Przywróć i zastąp dane' })).toBeEnabled()
    expect(await preview.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
    await preview.getByRole('button', { name: 'Anuluj' }).click()
    expect(await state(page)).toEqual(before)
  })
}
