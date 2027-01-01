/** 15: limity na górze ze źródłem kwoty, efekt dotychczasowych zdarzeń osobno od symulacji, założenia przy kalkulatorach. Dane fikcyjne. */
import { test, expect, start, tab, acc, tx, NOW } from './helpers'

const Y = new Date(NOW).getFullYear()
const IKE = acc(2, 'Moje IKE', { wrapper: 'IKE' }), IKZE = acc(3, 'Moje IKZE', { wrapper: 'IKZE' }), OKI = acc(5, 'Moje OKI', { wrapper: 'OKI' })
const data = () => ({
  accounts: [IKE, IKZE, OKI],
  tx: [
    { id: 1, ...tx(IKE.key, `${Y}-01-02`, 'DEPOSIT', { amount: 5000 }) },
    { id: 2, ...tx(IKE.key, `${Y}-01-05`, 'BUY', { symbol: 'AAA', quantity: 10, price: 100 }) },
    { id: 3, ...tx(IKE.key, `${Y}-02-05`, 'SELL', { symbol: 'AAA', quantity: 5, price: 140 }) },
    { id: 4, ...tx(IKZE.key, `${Y}-01-02`, 'DEPOSIT', { amount: 2000 }) },
  ],
  prices: [{ symbol: 'AAA', price: 150, currency: 'PLN', asOf: `${Y}-03-01T16:00:00.000Z`, source: 'ręcznie' }],
})

test('15: tabela limitów jest pierwsza; kwota wpisana ręcznie pokazuje, co zastępuje, i daje się cofnąć', async ({ page }) => {
  await start(page, data())
  await tab(page, /IKE\/IKZE/)
  await expect(page.locator('#limity')).toBeVisible()
  await expect(page.locator('[data-simulation]')).toBeVisible()
  const heads = await page.locator('.card h3').allInnerTexts()
  expect(heads.indexOf('Limity wpłat')).toBe(0)
  expect(heads.indexOf('Efekt dotychczasowych zdarzeń')).toBeLessThan(heads.indexOf('Symulacja przy obecnych cenach'))
  expect(heads.indexOf('Twoje ustawienia i założenia')).toBeLessThan(heads.indexOf('Co jeśli zainwestuję w opakowaniu?'))
  const lim = page.locator('#limity')
  await lim.getByRole('button', { name: /^IKE/ }).first().click()
  await expect(lim.locator('[data-source="IKE"]')).toHaveText('z historii operacji')
  await expect(lim.locator('[data-paid="IKE"]')).toContainText('5000,00 zł')
  await lim.getByLabel(`Wpłaty IKE ${Y}`).fill('8000')
  await lim.getByLabel(`Wpłaty IKE ${Y}`).press('Enter')
  await expect(lim.locator('[data-source="IKE"]')).toContainText('wpisane ręcznie · z historii 5000,00 zł · Przywróć z historii')
  await expect(lim.locator('[data-paid="IKE"]')).toContainText('8000,00 zł')
  // po przeładowaniu wpis ręczny zostaje, a „Przywróć z historii” wraca do operacji
  await page.reload()
  await tab(page, /IKE\/IKZE/)
  await page.locator('#limity').getByRole('button', { name: /^IKE/ }).first().click()
  await expect(page.locator('#limity [data-source="IKE"]')).toContainText('wpisane ręcznie')
  await page.locator('#limity').getByRole('button', { name: 'Przywróć z historii' }).click()
  await expect(page.locator('#limity [data-source="IKE"]')).toHaveText('z historii operacji')
  await expect(page.locator('#limity [data-paid="IKE"]')).toContainText('5000,00 zł')
  await expect(page.locator('[data-entry-effects]')).toContainText('Kwota wpisana w limitach: zmienia tylko limit i zwrot z IKZE')
})

test('15: efekt i symulacja są osobno, bez wspólnej sumy i bez „−0,00 zł”; zmiana roku zmienia tylko limity; kalkulatory pokazują horyzont i założenia', async ({ page }) => {
  await start(page, data())
  await tab(page, /IKE\/IKZE/)
  const effect = page.locator('[data-effect]'), sim = page.locator('[data-simulation]')
  // sprzedaż 5 szt. z zyskiem 200 zł na IKE: 38,00 zł podatku niezapłaconego; symulacja: 5 szt. × 50 zł zysku × 19% = 47,50 zł
  await expect(effect.locator('.kpi').first().locator('b')).toHaveText('38,00 zł')
  await expect(sim.locator('[data-unrealized] b')).toHaveText('47,50 zł')
  await expect(page.getByText('Razem, netto')).toHaveCount(0)
  await expect(page.locator('main, .app').first()).not.toContainText('−0,00')
  await expect(page.locator('.app')).not.toContainText('-0,00')
  const before = { effect: await effect.innerText(), sim: await sim.innerText() }
  // zmiana roku: wiersz OKI pojawia się dopiero od 2027 r., efekt i symulacja bez zmian
  const lim = page.locator('#limity')
  await expect(lim.locator('[data-limit="OKI"]')).toHaveCount(Y >= 2027 ? 1 : 0)
  await lim.getByRole('combobox').first().selectOption(String(Y + 1))
  await expect(lim.locator('[data-limit="OKI"]')).toHaveCount(Y + 1 >= 2027 ? 1 : 0)
  if (Y + 1 >= 2027) { await lim.getByRole('button', { name: /^OKI/ }).first().click(); await expect(lim.locator('[data-limit="OKI"]')).toHaveText('bez limitu wpłat') }
  expect(await effect.innerText()).toBe(before.effect)
  expect(await sim.innerText()).toBe(before.sim)
  await expect(page.locator('[data-calc-head]')).toContainText(/Po 20 latach, 6% \+ 0% rocznie, stawka 19%/)
  await expect(page.locator('[data-alloc-head]')).toContainText('Po 20 latach, 6% + 2% rocznie, stawka 19%')
  await expect(page.locator('[data-oki-head]')).toContainText(/Symulacja na \d{4} r\., stawka 0,85% od wartości ponad limit/)
})
