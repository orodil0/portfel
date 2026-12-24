/** #202: zastąpienie salda z tego samego dnia inną kwotą wymaga potwierdzenia. Dane fikcyjne. */
import { test, expect, start, seed, tab, localIso, acc, tx, read } from './helpers'

test('rezygnacja zostawia dotychczasowe saldo, potwierdzenie je zastępuje', async ({ page }) => {
  await start(page, { accounts: [acc(1, 'Alfa')], tx: [tx('Test|1', '2025-03-03', 'DEPOSIT', { amount: 10 })] })
  await seed(page, { wealth: [{ id: 'a', kind: 'saving', type: 'konto oszczędnościowe', name: 'Poduszka', currency: 'PLN', balances: [{ date: localIso(0), amount: 100 }] }] })
  await tab(page, /Pozycje/)
  await page.getByRole('button', { name: 'Majątek', exact: true }).click()
  await page.getByRole('button', { name: /saldo/i }).first().click()
  const form = page.locator('[data-balance-form]')
  const save = async (answer: boolean) => {
    await form.getByLabel(/Nowe saldo/).fill('150')
    page.once('dialog', d => { expect(d.message()).toContain('100,00'); void (answer ? d.accept() : d.dismiss()) })
    await form.getByRole('button', { name: 'Zapisz saldo' }).click()
  }
  const amounts = async () => (await read(page, 'wealth') as { balances: { amount: number }[] }[])[0].balances.map(b => b.amount)
  await save(false)
  await expect(form).toBeVisible()
  expect(await amounts()).toEqual([100])
  await save(true)
  await expect(form).toHaveCount(0)
  expect(await amounts()).toEqual([150])
})
