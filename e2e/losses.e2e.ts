/**
 * A02 w przeglądarce: strata z lat ubiegłych – potwierdzenie straty z historii, ponowne potwierdzenie po imporcie,
 * odliczenie jednorazowe, kwoty z zeznań i stary zapis { year, amount, usedBefore }.
 * Sprawdzane są zapisane dane i ekran po przeładowaniu. Dane fikcyjne.
 */
import { test, expect, start, read, importFiles, tab, acc, tx } from './helpers'
import type { Page } from '@playwright/test'

const A = acc(1, 'Test 1', { manual: false })
const H = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
/** Zakup i sprzedaż jednej sztuki z wynikiem `value` zł w roku `year`. */
const result = (id: number, year: number, value: number) => [
  { id, ...tx(A.key, `${year}-01-10`, 'BUY', { symbol: `S${year}`, quantity: 1, price: 1_000_000 }) },
  { id: id + 1, ...tx(A.key, `${year}-06-10`, 'SELL', { symbol: `S${year}`, quantity: 1, price: 1_000_000 + value }) }]
const reopen = async (page: Page) => { await page.reload(); await expect(page.locator('.app')).toBeVisible(); await tab(page, /Podatek/) }
/** Kwota z dowolnym odstępem tysięcy, np. zł('8 000,00'). */
const zł = (s: string) => new RegExp(s.replace(/ /g, '\\s?') + '\\szł')
const summary = (page: Page, label: string) => page.locator('.card .row', { hasText: label }).first()

test('A02: strata 8000 zł z 2025 r. obniża podatek za 2026 r. dopiero po „Uwzględnij”; import zmieniający stratę wymaga ponownego potwierdzenia', async ({ page }) => {
  await start(page, { accounts: [A], tx: [...result(1, 2025, -8000), ...result(3, 2026, 10000)] })
  await tab(page, /Podatek/)
  const card = page.locator('#straty'), banner = card.locator('[data-loss-pending="2025"]')
  await expect(banner).toContainText(/Strata z 2025 r\.: 8\s?000,00 zł z historii, jeszcze nieuwzględniona\./)
  await expect(banner).toContainText(/Po uwzględnieniu podatek za 2026 r\. spadnie o 760,00 zł/)
  await expect(banner.locator('[data-loss-partial]')).toContainText('Historia od 10.01.2025 – strata może być niepełna')
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('0,00'))
  await expect(summary(page, 'Podatek od zbycia')).toContainText(zł('1 900,00'))
  expect(await read(page, 'losses')).toEqual([])

  await banner.locator('[data-loss-confirm="2025"]').click()
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('4 000,00'))
  expect(await read(page, 'losses')).toEqual([{ year: 2025, amount: 8000, origin: 'aplikacja', confirmedAmount: 8000 }])

  await reopen(page)
  await expect(card.locator('[data-loss-pending]')).toHaveCount(0)
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('4 000,00'))
  await expect(summary(page, 'Podstawa opodatkowania')).toContainText(zł('6 000,00'))
  await expect(summary(page, 'Podatek od zbycia')).toContainText(zł('1 140,00'))
  const row = card.locator('[data-loss-row="2025"]')
  await expect(row).toContainText('z historii')
  await expect(row.locator('td').nth(4)).toContainText(zł('4 000,00')) // w 2026 r.
  await expect(row.locator('td').nth(5)).toContainText(zł('4 000,00')) // zostało
  await expect(row).toContainText('po 2030')

  // import dokłada do 2025 r. sprzedaż z zyskiem 500 zł: strata 7500 zł ≠ potwierdzone 8000 zł
  await importFiles(page, [{ name: 'dopisek.csv', text: H + '2025-02-01;Test;1;BUY;DOD;1;1000;PLN;0;\n2025-03-01;Test;1;SELL;DOD;1;1500;PLN;0;\n' }])
  await expect(page.getByText(/2 nowych transakcji/)).toBeVisible()
  await reopen(page)
  await expect(card.locator('[data-loss-pending="2025"]')).toContainText(/7\s?500,00 zł z historii, zmieniona \(potwierdzono 8\s?000,00 zł\) – potwierdź ponownie/)
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('0,00'))
  await expect(summary(page, 'Podatek od zbycia')).toContainText(zł('1 900,00'))
  await card.locator('[data-loss-pending="2025"] [data-loss-confirm="2025"]').click()
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('3 750,00'))
  await reopen(page)
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('3 750,00'))
  expect(await read(page, 'losses')).toEqual([{ year: 2025, amount: 7500, origin: 'aplikacja', confirmedAmount: 7500 }])
})

test('A02: stary zapis (2024 r., 2000 zł, już odliczone 1000 zł) działa bez migracji bazy; karta jest w Podatku, a w „Więcej” nie ma pola „Już odliczone”', async ({ page }) => {
  await start(page, { accounts: [A], tx: result(1, 2026, 5000), losses: [{ year: 2024, amount: 2000, usedBefore: 1000 }] })
  await tab(page, /Podatek/)
  const row = page.locator('#straty [data-loss-row="2024"]')
  await expect(row).toContainText('z zeznania')
  await expect(row.locator('td').nth(3)).toContainText(zł('1 000,00')) // wykorzystano do teraz
  await expect(row.locator('td').nth(4)).toContainText(zł('1 000,00')) // w 2026 r.
  await expect(row.locator('td').nth(5)).toContainText(zł('0,00'))
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('1 000,00'))
  expect(await read(page, 'losses')).toEqual([{ year: 2024, amount: 2000, usedBefore: 1000 }]) // odczyt niczego nie przepisuje
  await tab(page, /Więcej/)
  await expect(page.getByText('Już odliczone')).toHaveCount(0)
  await expect(page.getByText('Zapisz stratę')).toHaveCount(0)
})

test('A02: strata z zeznania 100 000 zł – podpowiedź i wybór odliczenia jednorazowego; kwota z zeznania za rok ma pierwszeństwo; błędna kwota nie jest zapisywana', async ({ page }) => {
  await start(page, { accounts: [A], tx: result(1, 2026, 120000) })
  await tab(page, /Podatek/)
  const card = page.locator('#straty')
  await card.locator('[data-loss-new-amount]').fill('abc')
  await card.getByRole('button', { name: 'Dodaj stratę z zeznania' }).click()
  await expect(card.locator('[data-loss-error]')).toContainText('co najmniej 1 zł')
  expect(await read(page, 'losses')).toEqual([])
  await card.locator('[data-loss-new-year]').fill('2025')
  await card.locator('[data-loss-new-amount]').fill('100 000,00')
  await card.getByRole('button', { name: 'Dodaj stratę z zeznania' }).click()
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('50 000,00'))
  await expect(card.locator('[data-loss-oneoff-hint="2025"]')).toContainText(/Jednorazowe odliczenie w 2026 r\. obniży podatek o 9\s?500,00 zł/)

  await card.getByRole('button', { name: 'Odliczenie jednorazowe…' }).click()
  await card.locator('[data-loss-oneoff-amount]').fill('6000000')
  await card.getByRole('button', { name: 'Zapisz odliczenie jednorazowe' }).click()
  await expect(card.locator('[data-loss-error]')).toContainText('najwyżej 5 000 000,00 zł')
  await card.locator('[data-loss-oneoff-amount]').fill('100000')
  await card.getByRole('button', { name: 'Zapisz odliczenie jednorazowe' }).click()
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('100 000,00'))
  expect(await read(page, 'losses')).toEqual([{ year: 2025, amount: 100000, origin: 'zeznanie', oneOff: { year: 2026, amount: 100000 } }])
  await reopen(page)
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('100 000,00'))
  await expect(summary(page, 'Podstawa opodatkowania')).toContainText(zł('20 000,00'))
  await expect(card.locator('[data-loss-row="2025"]')).toContainText(/jednorazowo 100\s000,00 zł w 2026 r\./)

  // kwota faktycznie odliczona w zeznaniu za 2026 r. wygrywa z wyborem jednorazowym – z ostrzeżeniem
  await card.getByRole('button', { name: 'Wpisz odliczenia z zeznań' }).click()
  await card.locator('[data-loss-filed="2026"]').fill('30000')
  await card.getByRole('button', { name: 'Zapisz odliczenia z zeznań' }).click()
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('30 000,00'))
  await reopen(page)
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('30 000,00'))
  await expect(card.locator('[data-loss-warnings]')).toContainText('odliczenie jednorazowe nie jest stosowane')
  expect(await read(page, 'losses')).toEqual([{ year: 2025, amount: 100000, origin: 'zeznanie', oneOff: { year: 2026, amount: 100000 }, filed: { 2026: 30000 } }])
})

test('strata z 2024 r. rozliczona już w zeznaniu: „Już rozliczona…” w całości – odliczenie 0 i podatek 1900 zł w Podatku i w Optymalizuj, także po przeładowaniu; „Cofnij rozliczenie” przywraca odliczenie; w części 3000 zł – zostaje 1000 zł', async ({ page }) => {
  await start(page, { accounts: [A], tx: [...result(1, 2024, -8000), ...result(3, 2026, 10000)] })
  await tab(page, /Podatek/)
  const card = page.locator('#straty'), banner = card.locator('[data-loss-pending="2024"]')
  await expect(banner).toContainText(/Po uwzględnieniu podatek za 2026 r\. spadnie o 760,00 zł/)
  await expect(banner).toContainText('Jeśli tę stratę odliczono już w złożonym zeznaniu')

  // w całości, bez podawania roku
  await banner.locator('[data-loss-settled-open="2024"]').click()
  const form = card.locator('[data-loss-settled-form="2024"]')
  await expect(form).toBeInViewport()
  await expect(form.getByLabel('w całości')).toBeChecked()
  await form.locator('[data-loss-settled-save]').click()
  await expect(card.locator('[data-loss-pending]')).toHaveCount(0)
  expect(await read(page, 'losses')).toEqual([{ year: 2024, amount: 8000, origin: 'aplikacja', confirmedAmount: 8000, settled: { all: true } }])
  await reopen(page)
  await expect(card.locator('[data-loss-pending]')).toHaveCount(0)
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('0,00'))
  await expect(summary(page, 'Podatek od zbycia')).toContainText(zł('1 900,00'))
  const row = card.locator('[data-loss-row="2024"]')
  await expect(row.locator('[data-loss-settled="2024"]')).toContainText('rozliczona w całości wcześniej')
  await expect(row.locator('td').nth(5)).toContainText(zł('0,00')) // zostało
  await tab(page, /Optymalizuj/)
  await expect(page.locator('[data-harvest]')).toContainText(zł('1 900,00')) // podatek roku bez odliczenia rozliczonej straty

  // cofnięcie: strata znów jest odliczana (została uwzględniona przy oznaczeniu)
  await tab(page, /Podatek/)
  await card.getByRole('button', { name: 'Cofnij rozliczenie' }).click()
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('4 000,00'))
  expect(await read(page, 'losses')).toEqual([{ year: 2024, amount: 8000, origin: 'aplikacja', confirmedAmount: 8000 }])

  // w części: 3000 zł w zeznaniu za 2025 r.; za dużo → komunikat, nic się nie zapisuje
  await card.locator('[data-loss-actions="2024"]').getByRole('button', { name: 'Już rozliczona…' }).click()
  await form.getByLabel('w części').check()
  await form.locator('[data-loss-settled-amount]').fill('9000')
  await form.locator('[data-loss-settled-save]').click()
  await expect(card.locator('[data-loss-error]')).toContainText('Kwota przekracza stratę')
  expect(await read(page, 'losses')).toEqual([{ year: 2024, amount: 8000, origin: 'aplikacja', confirmedAmount: 8000 }])
  await form.locator('[data-loss-settled-amount]').fill('3000')
  await form.locator('[data-loss-settled-year]').selectOption('2025')
  await form.locator('[data-loss-settled-save]').click()
  await expect(card.locator('[data-loss-settled-form]')).toHaveCount(0)
  expect(await read(page, 'losses')).toEqual([{ year: 2024, amount: 8000, origin: 'aplikacja', confirmedAmount: 8000, filed: { 2025: 3000 } }])
  await reopen(page)
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('4 000,00'))
  await expect(row).toContainText(/w zeznaniu za 2025 r\. odliczono 3000,00 zł/)
  await expect(row.locator('td').nth(3)).toContainText(zł('3 000,00')) // wykorzystano do teraz
  await expect(row.locator('td').nth(5)).toContainText(zł('1 000,00')) // zostało po 2026 r.
})

test('strata z ubiegłego roku nie ma jeszcze zeznania, w którym mogła być odliczona – przycisku „Już rozliczona…” nie ma', async ({ page }) => {
  await start(page, { accounts: [A], tx: [...result(1, 2025, -8000), ...result(3, 2026, 10000)] })
  await tab(page, /Podatek/)
  await expect(page.locator('#straty [data-loss-pending="2025"]')).toBeVisible()
  await expect(page.locator('#straty').getByRole('button', { name: 'Już rozliczona…' })).toHaveCount(0)
})

test('#213: zmiana rozliczenia częściowego (3000 zł za 2025 r.) na „w całości” za 2024 r. pokazuje konflikt przed zapisem; anulowanie nic nie zmienia, „zostaw” ostrzega w każdym roku i nie liczy ponad stratę, „usuń” czyści wpis – także po przeładowaniu', async ({ page }) => {
  const part = { year: 2023, amount: 8000, origin: 'zeznanie', filed: { 2025: 3000 } }
  await start(page, { accounts: [A], tx: [...result(1, 2024, 12000), ...result(3, 2025, 12000), ...result(5, 2026, 12000)], losses: [part] })
  await tab(page, /Podatek/)
  const card = page.locator('#straty'), form = card.locator('[data-loss-settled-form="2023"]'), clash = card.locator('[data-loss-clash]')
  const openWhole = async (year: string) => {
    await card.locator('[data-loss-actions="2023"]').getByRole('button', { name: 'Już rozliczona…' }).click()
    await form.getByLabel('w całości').check()
    await form.locator('[data-loss-settled-year]').selectOption(year)
    await form.locator('[data-loss-settled-save]').click()
  }
  // rok wcześniejszy: konflikt przed zapisem, anulowanie zostawia wszystko
  await openWhole('2024')
  await expect(clash).toContainText(/3000,00 zł za 2025 r\./)
  expect(await read(page, 'losses')).toEqual([part])
  await clash.locator('[data-loss-clash-cancel]').click()
  await expect(form).toHaveCount(0)
  expect(await read(page, 'losses')).toEqual([part])

  // „zostaw do wyjaśnienia”: zapis sprzeczny, ale suma nie przekracza straty i ostrzeżenie jest w bieżącym roku
  await openWhole('2024')
  await clash.locator('[data-loss-clash-keep]').click()
  expect(await read(page, 'losses')).toEqual([{ ...part, settled: { all: true, year: 2024 } }])
  await reopen(page)
  const row = card.locator('[data-loss-row="2023"]')
  await expect(row.locator('td').nth(3)).toContainText(zł('8 000,00')) // wykorzystano do teraz – nie 11 000
  await expect(row.locator('[data-loss-conflict="2023"]')).toBeVisible()
  await expect(row).toContainText(/w zeznaniu za 2025 r\. odliczono 3000,00 zł/) // wpis znów widoczny
  await expect(card.locator('[data-loss-warnings]')).toContainText(/rozliczona w całości w zeznaniu za 2024 r\., a zapisano też odliczenia: 3000,00 zł za 2025 r\./)
  await page.locator('select').first().selectOption('2025')
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('0,00'))
  await expect(summary(page, 'Podatek od zbycia')).toContainText(zł('2 280,00'))
  await page.locator('select').first().selectOption('2026')

  // ten sam zapis ponownie: „usuń te kwoty i zapisz”
  await openWhole('2024')
  await clash.locator('[data-loss-clash-drop]').click()
  expect(await read(page, 'losses')).toEqual([{ year: 2023, amount: 8000, origin: 'zeznanie', settled: { all: true, year: 2024 } }])
  await reopen(page)
  await expect(card.locator('[data-loss-conflict]')).toHaveCount(0)
  await expect(card.locator('[data-loss-warnings]')).toHaveCount(0)
})

test('#213: „w całości” w tym samym albo późniejszym roku niż zapisana kwota nie jest konfliktem; 5000 + 5000 zł w odliczeniach z zeznań dla straty 8000 zł jest odrzucane', async ({ page }) => {
  const part = { year: 2022, amount: 8000, origin: 'zeznanie', filed: { 2024: 3000 } }
  await start(page, { accounts: [A], tx: [...result(1, 2024, 12000), ...result(3, 2025, 12000), ...result(5, 2026, 12000)], losses: [part] })
  await tab(page, /Podatek/)
  const card = page.locator('#straty'), form = card.locator('[data-loss-settled-form="2022"]'), actions = card.locator('[data-loss-actions="2022"]')
  for (const year of ['2024', '2025']) {
    await actions.getByRole('button', { name: 'Już rozliczona…' }).click()
    await form.getByLabel('w całości').check()
    await form.locator('[data-loss-settled-year]').selectOption(year)
    await form.locator('[data-loss-settled-save]').click()
    await expect(form).toHaveCount(0)
    expect(await read(page, 'losses')).toEqual([{ ...part, settled: { all: true, year: +year } }])
    await expect(card.locator('[data-loss-conflict]')).toHaveCount(0)
  }
  await actions.getByRole('button', { name: 'Cofnij rozliczenie' }).click()
  await actions.getByRole('button', { name: 'Wpisz odliczenia z zeznań' }).click()
  await card.locator('[data-loss-filed="2024"]').fill('5000')
  await card.locator('[data-loss-filed="2025"]').fill('5000')
  await card.getByRole('button', { name: 'Zapisz odliczenia z zeznań' }).click()
  await expect(card.locator('[data-loss-error]')).toContainText(/przekraczają stratę/)
  expect(await read(page, 'losses')).toEqual([{ year: 2022, amount: 8000, origin: 'zeznanie' }])
})

test('odbiór 24.12: strata „rozliczona w całości” dodana ponownie przez „Dodaj stratę z zeznania” zachowuje oznaczenie – podatek się nie zmienia (3800 zł), także po przeładowaniu', async ({ page }) => {
  await start(page, { accounts: [A], tx: result(1, 2026, 20000), losses: [{ year: 2024, amount: 8000, origin: 'zeznanie', settled: { all: true } }] })
  await tab(page, /Podatek/)
  const card = page.locator('#straty')
  await expect(summary(page, 'Podatek od zbycia')).toContainText(zł('3 800,00'))
  await card.locator('[data-loss-new-year]').fill('2024')
  await card.locator('[data-loss-new-amount]').fill('8000')
  await card.getByRole('button', { name: 'Dodaj stratę z zeznania' }).click()
  await expect(card.locator('[data-loss-info]')).toContainText('Zostały jej ustawienia: rozliczona w całości wcześniej')
  expect(await read(page, 'losses')).toEqual([{ year: 2024, amount: 8000, origin: 'zeznanie', settled: { all: true } }])
  await expect(summary(page, 'Podatek od zbycia')).toContainText(zł('3 800,00'))
  await reopen(page)
  await expect(summary(page, 'Odliczenie strat z lat ubiegłych')).toContainText(zł('0,00'))
  await expect(summary(page, 'Podatek od zbycia')).toContainText(zł('3 800,00'))
  await expect(card.locator('[data-loss-settled="2024"]')).toContainText('rozliczona w całości')
})
