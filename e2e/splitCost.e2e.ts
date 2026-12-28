/** #301: koszt z raportu przy cofnięciu rozdziału i prośba o sprawdzenie dawnego rozdziału. Dane fikcyjne. */
import { test, expect, start, tab, meta } from './helpers'

const account = { key: 'DOM|1', broker: 'DOM', number: '1', label: 'Rachunek próbny', wrapper: 'Zwykły' }
const pos = (isin: string, value: number, cost: number | null) => ({ symbol: 'ALFA', isin, name: 'ALFA', quantity: 1, price: value, currency: 'PLN', value, valueCurrency: 'PLN', cost })
const snapshots = [{ account: 'DOM|1', broker: 'DOM', number: '1', asOf: '2026-03-09T12:00:00.000Z', cash: 0, cashCurrency: 'PLN', positions: [pos('DE0000000001', 200, 180), pos('DE0000000002', 100, null)] }]
const splits = { key: 'symbolSplits', value: { ALFA: { symbol: 'ALFA', parts: [{ id: 'ALFA~DE0000000002', name: 'Beta Fundusz', isins: ['DE0000000002'], free: true }], accounts: {}, ops: {}, at: '2026-03-10T10:00:00.000Z' } } }

for (const [name, viewport] of [['telefon', { width: 390, height: 844 }], ['komputer', { width: 1280, height: 900 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport })
    test('dawny rozdział: potwierdzenie kosztu, potem cofnięcie pokazuje i zapisuje sumę', async ({ page }) => {
      await start(page, { accounts: [account], snapshots, meta: [splits, { key: 'reportCosts', value: { 'DOM|1§ALFA': 180, 'DOM|1§ALFA~DE0000000002': 70 } }] })
      await tab(page, /Więcej/)
      const card = page.locator('#rozdzial-walorow')
      await card.getByRole('button', { name: 'Sprawdziłem, dotyczą tylko ALFA' }).click()
      await expect(card.locator('[data-costs-check]')).toHaveCount(0)
      expect((await meta(page, 'reportCosts'))['DOM|1§ALFA']).toBe(180)
      await card.getByRole('button', { name: 'Cofnij rozdział' }).click()
      await card.getByRole('button', { name: 'Pokaż skutek cofnięcia' }).click()
      await expect(card.locator('.split-effect')).toContainText('Dla całej pozycji zostanie zapisane: ręczny koszt')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await card.getByRole('button', { name: 'Potwierdź cofnięcie' }).click()
      await expect(card.locator('[data-split="ALFA"]')).toHaveCount(0)
      expect(await meta(page, 'reportCosts')).toEqual({ 'DOM|1§ALFA': 250 })
    })
  })
}
