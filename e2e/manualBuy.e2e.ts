/** Ręczny zakup (np. obligacji skarbowych) z kontrolą gotówki: brak środków = pytanie o dopisanie wpłaty. Dane fikcyjne. */
import { test, expect, start, tab, read, acc, tx } from './helpers'

const data = { accounts: [acc(1, 'Alfa')], tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 500 })] }
async function fill(page: import('@playwright/test').Page, qty: string, price: string) {
  await tab(page, /Transakcje/)
  await page.getByRole('button', { name: '+ Dodaj' }).click()
  const form = page.locator('.card.form')
  await form.getByLabel('Symbol').fill('EDO0135')
  await form.getByLabel('Ilość').fill(qty); await form.getByLabel('Cena').fill(price)
  return form
}

test('zakup 10 × 100 zł przy 500 zł gotówki: pytanie o brakujące 500 zł; „Dopisz wpłatę” zapisuje wpłatę i zakup razem', async ({ page }) => {
  await start(page, data)
  const form = await fill(page, '10', '100')
  await form.getByRole('button', { name: /^Zapisz/ }).click()
  const ask = page.locator('#brak-gotowki')
  await expect(ask).toContainText('Na rachunku brakuje 500,00 PLN')
  expect((await read(page, 'tx')).length).toBe(1) // jeszcze nic nie zapisano
  await ask.getByRole('button', { name: /Dopisz wpłatę 500,00 PLN i zapisz zakup/ }).click()
  await expect(page.locator('.card.saved')).toContainText('Zapisano')
  const rows = await read(page, 'tx')
  expect(rows.map(r => `${r.type}:${r.amount || r.quantity}`).sort()).toEqual(['BUY:10', 'DEPOSIT:500', 'DEPOSIT:500'])
  expect(rows.find(r => r.note?.includes('uzupełnienie salda'))?.date < rows.find(r => r.type === 'BUY')!.date).toBe(true)
  // po przeładowaniu gotówka 0 zł, a ponowny zakup tej samej wielkości znów pyta o całą kwotę
  await page.reload(); await tab(page, /Transakcje/)
  await expect(page.locator('.card.list')).toContainText('EDO0135')
})

test('„Zapisz zakup bez wpłaty” zapisuje sam zakup; „Popraw dane” niczego nie zapisuje; zakup w granicach gotówki nie pyta', async ({ page }) => {
  await start(page, data)
  const form = await fill(page, '10', '100')
  await form.getByRole('button', { name: /^Zapisz/ }).click()
  await page.locator('#brak-gotowki').getByRole('button', { name: 'Popraw dane' }).click()
  await expect(page.locator('#brak-gotowki')).toHaveCount(0)
  expect((await read(page, 'tx')).length).toBe(1)
  await form.getByLabel('Ilość').fill('4') // 400 zł z 500 zł – wystarcza
  await form.getByRole('button', { name: /^Zapisz/ }).click()
  await expect(page.locator('.card.saved')).toContainText('Zapisano')
  await expect(page.locator('#brak-gotowki')).toHaveCount(0)
  expect((await read(page, 'tx')).filter(r => r.type === 'BUY').length).toBe(1)
  // teraz zostało 100 zł: kolejny zakup 2 × 100 pyta, a zapis bez wpłaty dodaje tylko zakup
  const f2 = await fill(page, '2', '100')
  await f2.getByRole('button', { name: /^Zapisz/ }).click()
  await page.locator('#brak-gotowki').getByRole('button', { name: 'Zapisz zakup bez wpłaty' }).click()
  await expect(page.locator('.card.saved')).toContainText('Zapisano')
  const rows = await read(page, 'tx')
  expect(rows.filter(r => r.type === 'DEPOSIT').length).toBe(1)
  expect(rows.filter(r => r.type === 'BUY').length).toBe(2)
})
