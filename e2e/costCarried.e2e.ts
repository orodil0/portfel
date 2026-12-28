/** #301: koszt przejęty między dwoma ISIN i oznaczenie wyników zbiorczych. Dane fikcyjne. */
import { test, expect, start, meta } from './helpers'

const account = { key: 'DOM|1', broker: 'DOM', number: '1', label: 'Rachunek próbny', wrapper: 'Zwykły' }
const report = { account: 'DOM|1', broker: 'DOM', number: '1', asOf: '2026-03-09T12:00:00.000Z', cash: 0, cashCurrency: 'PLN', positions: [{ symbol: 'ALFA', isin: 'DE0000000002', name: 'ALFA', quantity: 1, price: 400, currency: 'PLN', value: 400, valueCurrency: 'PLN', cost: 250, costCarried: true }] }
const fact = (value: string) => ({ field: 'isin', from: 'raport', value, broker: 'DOM', day: '2026-02-01', imports: ['x'] })

for (const [name, viewport] of [['telefon', { width: 390, height: 844 }], ['komputer', { width: 1280, height: 900 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport })
    test('wyniki zbiorcze są oznaczone, a po potwierdzeniu znak znika', async ({ page }) => {
      await start(page, { accounts: [account], snapshots: [report], meta: [{ key: 'instruments', value: { ALFA: [fact('DE0000000001'), fact('DE0000000002')] } }] })
      const row = page.locator('#brakujacy-koszt [data-cost-unchecked="ALFA"]')
      await expect(row).toContainText('przejęty z innego raportu')
      // dopisek przy zysku na pulpicie i przy „Razem” w pozycjach
      await expect(page.locator('[data-unchecked-sum]').first()).toBeVisible()
      await page.getByRole('navigation').getByRole('button', { name: 'Pozycje' }).click()
      await expect(page.locator('#pozycje-razem [data-unchecked-sum]')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await page.getByRole('navigation').getByRole('button', { name: 'Pulpit' }).click()
      await row.getByRole('button', { name: 'Potwierdź' }).click()
      await expect(page.locator('[data-unchecked-sum]')).toHaveCount(0)
      await expect(row).toHaveCount(0)
      expect((await meta(page, 'reportCosts'))['DOM|1§ALFA']).toBe(250)
    })
  })
}
