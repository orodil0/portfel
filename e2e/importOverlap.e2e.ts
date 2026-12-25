/** Etap 3 importu w przeglądarce: pytanie o operacje zbieżne z wcześniejszym plikiem CSV oraz historia zleceń PKO bez żadnego rachunku PKO. */
import { test, expect, start, state, importFiles } from './helpers'

const CSV = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n2024-01-10 10:00;mBank;11112222;BUY;ALFA;5;50,00;PLN;;\n'
const MBANK = 'mBank S.A.\n\neMAKLER - Historia transakcji\n\n#Imię i nazwisko\nJan Testowy\n\n#Nr rachunku mBM\n11112222\n\n#Data od\n01.01.2024\n#Data do\n31.12.2024\n\n'
  + ['Czas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta', '10.07.2024 11:00:00;ALFA;WWA-GPW;S;4;60,00;PLN;3,00;PLN;240,00;PLN',
    '10.01.2024 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN', '10.01.2024 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN', ''].join('\n')
const ORDERS = '\uFEFF' + ['Id zlecenia;Walor;Giełda;Waluta notowania;Oferta;Ilość;Ilość wykonana;Typ zlecenia;Limit ceny;Waluta Limit ceny;Stan;Ważność',
  '9000002;BBB;WWA;PLN;Sprzedaż;5;5;LIMIT;172,00;PLN;Zrealizowane;25.07.2025', '9000001;BBB;WWA;PLN;Kupno;15;15;LIMIT;133,00;PLN;Zrealizowane;07.02.2025', ''].join('\r\n')

test('dom wczytany wcześniej z pliku CSV: plik domu pyta o zbieżne operacje, domyślnie ich nie dopisuje; po przeładowaniu bez zmian', async ({ page }) => {
  await start(page, {})
  await importFiles(page, [{ name: 'moje.csv', text: CSV }])
  await expect.poll(async () => (await state(page)).tx.length).toBe(1)
  await importFiles(page, [{ name: 'mbank.csv', text: MBANK }])
  const card = page.locator('[data-overlap]')
  await expect(card).toContainText('są już operacje wczytane wcześniej z pliku CSV')
  // dwa identyczne wiersze w pliku i jedna operacja z CSV: pytanie dotyczy jednego wiersza
  await expect(card.locator('input[type=checkbox]')).toHaveCount(1)
  expect((await state(page)).tx).toHaveLength(1)
  // karta mieści się na telefonie
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await card.getByRole('button', { name: 'Zaimportuj bez zbieżnych' }).click()
  await expect(page.getByText(/2 nowych operacji \(z 3\).*1 pominięto jako zapisane wcześniej z pliku CSV/)).toBeVisible()
  const saved = async () => (await state(page)).tx.map(t => [t.account, t.source, t.type, t.quantity]).sort()
  const want = [['mBank|11112222', 'csv', 'BUY', 5], ['mBank|11112222', 'mbank', 'BUY', 5], ['mBank|11112222', 'mbank', 'SELL', 4]]
  expect(await saved()).toEqual(want)
  await page.reload()
  expect(await saved()).toEqual(want)
  // ponowny import tego samego pliku: bez pytania i bez nowych operacji
  await importFiles(page, [{ name: 'mbank.csv', text: MBANK }])
  await expect(page.getByText(/0 nowych operacji \(z 3\)/)).toBeVisible()
  await expect(page.locator('[data-overlap]')).toHaveCount(0)
  expect(await saved()).toEqual(want)
})

test('historia zleceń PKO bez żadnego rachunku PKO: aplikacja pyta, rachunek powstaje dopiero po decyzji', async ({ page }) => {
  await start(page, {})
  await importFiles(page, [{ name: 'Raport_historia_zlecen.csv', text: ORDERS }])
  const card = page.locator('.held')
  await expect(card).toContainText('w aplikacji nie ma jeszcze rachunku PKO')
  await expect(card).toContainText('najpierw wczytaj raport PKO z numerem rachunku')
  expect((await state(page)).accounts).toHaveLength(0)
  await card.getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/2 nowych operacji \(z 2\)/)).toBeVisible()
  const accounts = async () => (await state(page)).accounts.map(a => String(a.key).replace(/-.*/, ''))
  expect(await accounts()).toEqual(['PKO|zlecenia'])
  await page.reload()
  expect(await accounts()).toEqual(['PKO|zlecenia'])
  expect((await state(page)).tx).toHaveLength(2)
})
