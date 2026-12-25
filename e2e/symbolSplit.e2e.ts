/** #68 B: ekran rozdziału walorów – podgląd, zapis, cofnięcie; 390 px i komputer. Dane fikcyjne. */
import { test, expect, start, tab } from './helpers'

const account = { key: 'DOM|1', broker: 'DOM', number: '1', label: 'Rachunek próbny', wrapper: 'Zwykły' }
const op = (id: number, date: string, type: string, quantity: number, price: number, isin?: string) => ({ id, account: 'DOM|1', date: `${date}T12:00:00.000Z`, type, symbol: 'ALFA', name: 'ALFA', quantity, price, currency: 'PLN', fee: 0, amount: 0, source: 'csv', extId: `t${id}`, ...(isin ? { isin } : {}) })

for (const [name, viewport] of [['telefon', { width: 390, height: 844 }], ['komputer', { width: 1280, height: 900 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport })
    test('ręczny start: podgląd pokazuje różnicę, zapis rozdziela, cofnięcie przywraca', async ({ page }) => {
      await start(page, { accounts: [account], tx: [op(1, '2024-01-10', 'BUY', 10, 100), op(2, '2024-02-10', 'BUY', 5, 300), op(3, '2024-03-10', 'SELL', 5, 320)] })
      await tab(page, /Więcej/)
      const card = page.locator('#rozdzial-walorow')
      await card.getByText('Rozdziel ręcznie wybrany symbol').click()
      await card.getByLabel('Który walor rozdzielić').selectOption('ALFA')
      await card.getByRole('button', { name: 'Rozdziel ten symbol' }).click()
      await card.getByLabel('Nazwa drugiego waloru').fill('Beta Fundusz')
      await card.getByText(/Pojedyncze operacje \(3\)/).click()
      const picks = card.getByLabel(/^Walor operacji/)
      await picks.nth(1).selectOption('part')
      await picks.nth(2).selectOption('part')
      await card.getByLabel('Walor na rachunku Rachunek próbny').selectOption('keep')
      await card.getByRole('button', { name: 'Pokaż skutek' }).click()
      const effect = card.locator('.split-effect')
      await expect(effect).toContainText('Skutek przed zapisem')
      await expect(effect).toContainText('2024')
      await expect(effect).toContainText('PIT-38')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/rozdzial-${viewport.width}.png` })
      await card.getByRole('button', { name: 'Zapisz rozdział' }).click()
      await expect(card.locator('[data-split="ALFA"]')).toContainText('Beta Fundusz')
      // bez reguły rachunku zakup sprzed rozdziału czeka na przypisanie – widać to na karcie i w „Do zrobienia”
      await card.getByRole('button', { name: 'Popraw' }).click()
      await card.getByLabel('Walor na rachunku Rachunek próbny').selectOption('none')
      await card.getByRole('button', { name: 'Pokaż skutek' }).click()
      await card.getByRole('button', { name: 'Zapisz rozdział' }).click()
      await expect(card.locator('[data-split="ALFA"]')).toContainText('do przypisania 1 operacji')
      await card.getByRole('button', { name: 'Cofnij rozdział' }).click()
      await card.getByRole('button', { name: 'Pokaż skutek cofnięcia' }).click()
      await card.getByRole('button', { name: 'Potwierdź cofnięcie' }).click()
      await expect(card.locator('[data-split="ALFA"]')).toHaveCount(0)
    })
  })
}
