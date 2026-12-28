/** #301: nowszy raport z inną liczbą sztuk – ręczny koszt czeka na potwierdzenie. Dane fikcyjne. */
import { test, expect, start, seed, meta } from './helpers'

const account = { key: 'DOM|1', broker: 'DOM', number: '1', label: 'Rachunek próbny', wrapper: 'Zwykły' }
const report = (quantity: number) => ({ account: 'DOM|1', broker: 'DOM', number: '1', asOf: '2026-03-09T12:00:00.000Z', cash: 0, cashCurrency: 'PLN', positions: [{ symbol: 'ALFA', isin: 'DE0000000001', name: 'ALFA', quantity, price: 300, currency: 'PLN', value: 300 * quantity, valueCurrency: 'PLN', cost: null }] })

for (const [name, viewport] of [['telefon', { width: 390, height: 844 }], ['komputer', { width: 1280, height: 900 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport })
    test('starszy koszt dostaje skład, po zmianie liczby sztuk prosi o potwierdzenie', async ({ page }) => {
      await start(page, { accounts: [account], snapshots: [report(1)], meta: [{ key: 'reportCosts', value: { 'DOM|1§ALFA': 250 } }] })
      await expect.poll(async () => (await meta(page, 'reportCostBasis'))?.['DOM|1§ALFA']?.quantity).toBe(1)
      // koszt sprzed kontroli: zysk liczony, ale oznaczony do sprawdzenia
      const old = page.locator('#brakujacy-koszt [data-cost-unchecked="ALFA"]')
      await expect(old).toContainText('za 1 szt.')
      await expect(page.locator('#brakujacy-koszt h3')).toHaveText('Koszty do sprawdzenia (1)')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await old.getByRole('button', { name: 'Potwierdź' }).click()
      await expect(old).toHaveCount(0)
      await seed(page, { snapshots: [report(2)] })
      const box = page.locator('#brakujacy-koszt')
      await expect(box.locator('[data-cost-stale="ALFA"]')).toContainText('nie jest liczona')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await box.getByRole('button', { name: /potwierdzam/ }).click()
      await expect(box.locator('[data-cost-stale]')).toHaveCount(0)
      expect((await meta(page, 'reportCosts'))['DOM|1§ALFA']).toBe(250)
      expect((await meta(page, 'reportCostBasis'))['DOM|1§ALFA'].quantity).toBe(2)
    })
  })
}
