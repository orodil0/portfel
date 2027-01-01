/** #52 w przeglądarce: ten sam plik CSV daje ten sam zapis na urządzeniach w różnych strefach; wykaz z przełomu roku jest tylko do odczytu. */
import { test, expect, open, state, tab, importFiles, controlNetwork, shiftClock } from './helpers'

const CSV = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin;nazwa;notatka\n' +
  '2026-01-01 00:30:00;D;A;DIVIDEND;AAA;;;PLN;;10;;;\n2026-06-20;D;A;DEPOSIT;;;;PLN;;500;;;\n'

test('urządzenia w Warszawie, Tokio i Nowym Jorku: te same chwile, identyfikatory i rok operacji po imporcie tego samego pliku', async ({ browser }) => {
  const seen: unknown[] = []
  for (const timezoneId of ['Europe/Warsaw', 'Asia/Tokyo', 'America/New_York']) {
    const ctx = await browser.newContext({ timezoneId })
    await controlNetwork(ctx)
    await shiftClock(ctx)
    const page = await ctx.newPage()
    await open(page)
    expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(timezoneId)
    await page.getByRole('button', { name: 'Rozumiem, zaczynamy' }).click()
    await importFiles(page, [{ name: 'a.csv', text: CSV }])
    await expect(page.getByText('2 nowych transakcji')).toBeVisible()
    // ponowienie na tym samym urządzeniu niczego nie dodaje
    await importFiles(page, [{ name: 'a.csv', text: CSV }])
    await expect(page.getByText(/0 nowych/)).toBeVisible()
    const tx = (await state(page)).tx
    seen.push(tx.map(t => [t.date, t.type, t.amount, t.extId]))
    // rok operacji w wykazie z przełomu roku: 2026 w każdej strefie
    await tab(page, /Transakcje/)
    const card = page.locator('#przelom-roku')
    await card.locator('summary').click()
    await expect(card.locator('tbody tr')).toHaveCount(1)
    await expect(card.locator('tbody tr')).toContainText('01.01.2026 00:30')
    await expect(card.locator('tbody tr td').nth(1)).toHaveText('2026')
    await ctx.close()
  }
  expect(seen[0]).toEqual([['2025-12-31T23:30:00.000Z', 'DIVIDEND', 10, expect.any(String)], ['2026-06-20T10:00:00.000Z', 'DEPOSIT', 500, expect.any(String)]])
  expect(seen[1]).toEqual(seen[0])
  expect(seen[2]).toEqual(seen[0])
})

test('wykaz z przełomu roku: przeglądanie i „Pokaż wpis” niczego nie zapisują; otwarcie i zapis bez zmian zachowują chwilę operacji', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Rozumiem, zaczynamy' }).click()
  await importFiles(page, [{ name: 'a.csv', text: CSV }])
  await expect(page.getByText('2 nowych transakcji')).toBeVisible()
  const before = await state(page)
  await tab(page, /Transakcje/)
  const card = page.locator('#przelom-roku')
  await card.locator('summary').click()
  await expect(card).toContainText('Obecność na liście nie oznacza błędu')
  await expect(card.locator('tr[data-crossing]')).toHaveCount(1)
  await card.getByRole('button', { name: /Pokaż wpis/ }).click()
  const id = before.tx.find(t => t.type === 'DIVIDEND')!.id
  await expect(page.locator(`#tx-${id}`)).toHaveClass(/pinned/)
  expect(await state(page)).toEqual(before)
  // przejście do szczegółów: formularz wpisu, zapis bez zmian
  await page.locator(`#tx-${id}`).click()
  await expect(page.locator('.card.form input[type=datetime-local]')).toHaveValue('2026-01-01T00:30')
  await page.locator('.card.form button.primary').click()
  await expect(page.locator('.card.form')).toHaveCount(0)
  const after = await state(page)
  expect(after.tx.find(t => t.id === id)!.date).toBe('2025-12-31T23:30:00.000Z')
  expect(after.tx.map(t => [t.id, t.date, t.amount])).toEqual(before.tx.map(t => [t.id, t.date, t.amount]))
})
