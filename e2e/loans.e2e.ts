/** Majątek netto M2: zobowiązania w przeglądarce – wpis kredytu, harmonogram, nadpłata, saldo z banku. Dane fikcyjne. */
import { test, expect, start, read, tab } from './helpers'

const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10)

test('kredyt: wpis, najbliższa rata i harmonogram, nadpłata obniża saldo, saldo z banku wygrywa', async ({ page }) => {
  await start(page)
  await tab(page, /Więcej/)
  const card = page.locator('#zobowiazania')
  await expect(card).toContainText('Brak wpisów')
  await card.getByRole('button', { name: '+ Dodaj zobowiązanie' }).click()
  const form = card.locator('[data-loan-form]')
  await form.getByLabel('Nazwa').fill('Kredyt testowy')
  await form.getByLabel(/Kwota kredytu/).fill('120000')
  await form.getByLabel(/Dzień uruchomienia/).fill(iso(10))
  await form.getByLabel('Liczba rat').fill('120')
  // bez oprocentowania nie ma harmonogramu
  await form.getByRole('button', { name: 'Zapisz zobowiązanie' }).click()
  await expect(form.getByRole('alert')).toContainText('Podaj oprocentowanie')
  await form.getByLabel(/Oprocentowanie roczne/).fill('6')
  await form.getByLabel('Raty').selectOption('malejące')
  await form.getByRole('button', { name: 'Zapisz zobowiązanie' }).click()

  // raty malejące: 120 000 ÷ 120 = 1000 kapitału + 600 odsetek w pierwszej racie
  const line = card.locator('[data-loan="Kredyt testowy"]')
  await expect(card.locator('[data-kpi=dlug]')).toContainText('120 000,00 zł')
  await expect(card.locator('[data-kpi=raty]')).toContainText('1600,00 zł')
  await expect(line).toContainText('raty malejące')
  await line.getByRole('button', { name: 'Szczegóły i zmiany' }).click()
  await line.locator('[data-schedule] summary').click()
  await expect(line.locator('[data-schedule] tbody tr')).toHaveCount(12)
  await expect(line.locator('[data-schedule] tbody tr').first()).toContainText('119 000,00')

  // nadpłata 20 000 zł
  const over = line.locator('[data-events="Nadpłaty"]')
  await over.locator('summary').click()
  await over.getByLabel('Dzień').fill(iso(40))
  await over.getByLabel(/Kwota/).fill('20000')
  await over.getByRole('button', { name: 'Dodaj' }).click()
  await expect(over.getByRole('alert')).toContainText('nie może być wcześniejszy')
  await over.getByLabel('Dzień').fill(iso(2))
  await over.getByRole('button', { name: 'Dodaj' }).click()
  await expect(card.locator('[data-kpi=dlug]')).toContainText('100 000,00 zł')

  // saldo z banku wygrywa z wyliczeniem
  const bank = line.locator('[data-events="Saldo z banku"]')
  await bank.locator('summary').click()
  await bank.getByLabel('Dzień').fill(iso(1))
  await bank.getByLabel(/Saldo/).fill('99500,50')
  await bank.getByRole('button', { name: 'Dodaj' }).click()
  await expect(card.locator('[data-kpi=dlug]')).toContainText('99 500,50 zł')
  await expect(line).toContainText('saldo liczone od wpisu z banku')

  const [row] = await read(page, 'wealth')
  expect(row).toMatchObject({ kind: 'loan', principal: 120000, months: 120, installments: 'malejące', overpayments: [{ amount: 20000, effect: 'okres' }], balances: [{ amount: 99500.5 }] })
  // oszczędności i zobowiązania są osobno: karta oszczędności pozostaje pusta
  await expect(page.locator('#oszczednosci')).toContainText('Brak wpisów')
})
