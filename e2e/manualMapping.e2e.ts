/** Ręczne mapowanie pliku o nieznanym układzie (src/mapping) na ekranie importu: od błędu rozpoznania do zapisanych operacji. Dane fikcyjne. */
import { test, expect, start, state, importFiles, acc } from './helpers'
import type { Page } from '@playwright/test'

const BROKER = `Account statement,,,,,,
Generated for client,,,,,,
Trade Date,Action,Ticker,Shares,Price,Total,Ccy
15/03/2026 10:15,Buy,AAA,10,"1,250.50","12,505.00",USD
20/06/2026,Dividend,AAA,,,12.40,USD
20/06/2026,Tax,AAA,,,1.86,USD
01/02/2026,Cash In,,,,"20,000.00",USD
17/08/2026,Fee,,,,n/a,USD
31/12/2026,Summary,,,,,
`
const rows = (s: Awaited<ReturnType<typeof state>>) => s.tx.map(t => [t.account, t.date, t.type, t.symbol ?? '', t.quantity, t.price, t.amount, t.currency, t.source]).sort()

/** Od wybrania pliku do ekranu z trzema przykładowymi wierszami. */
async function mapTo(page: Page, account: string, pick?: () => Promise<void>) {
  if (pick) await pick(); else await importFiles(page, [{ name: 'broker.csv', text: BROKER }])
  await expect(page.getByText('nie rozpoznano układu pliku')).toBeVisible()
  const mm = page.locator('.mm')
  await mm.getByRole('button', { name: 'Zmapuj ręcznie' }).click()
  // wiersz nagłówków nie jest pierwszym wierszem pliku
  await expect(mm.locator('input[type=number]')).toHaveValue('3')
  await mm.getByRole('button', { name: 'Wczytaj kolumny z wiersza 3' }).click()
  // bez wymaganego rachunku i bez przypisania wszystkich typów nie da się przejść dalej
  const toTypes = mm.getByRole('button', { name: 'Dalej: oznaczenia operacji' })
  await expect(toTypes).toBeDisabled()
  await mm.getByLabel('Rachunek', { exact: true }).selectOption('const')
  await mm.getByLabel('Rachunek – wartość').fill(account)
  await mm.getByText('Kwoty w pliku są bez znaku').click()
  await toTypes.click()
  // osobny krok: analiza kolumny typu – do wskazania są tylko oznaczenia, których aplikacja nie rozpoznała, z przykładowym wierszem
  await expect(mm.getByText('6 różnych oznaczeń operacji, z tego 4 rozpoznanych')).toBeVisible()
  const todo = mm.locator('fieldset').filter({ hasText: 'Do wskazania (2)' })
  await expect(todo.locator('tbody tr')).toHaveCount(2)
  await expect(todo.getByText('np. wiersz 7: 01/02/2026 · Cash In · 20,000.00 · USD')).toBeVisible()
  await expect(mm.locator('fieldset').filter({ hasText: 'Rozpoznane (4)' }).getByLabel('Typ dla Buy')).toHaveValue('BUY')
  const confirm = mm.getByRole('button', { name: 'Zatwierdź mapowanie' })
  await expect(confirm).toBeDisabled()
  await mm.getByLabel('Typ dla Cash In').selectOption('DEPOSIT')
  await expect(confirm).toBeDisabled()
  await mm.getByLabel('Typ dla Summary').selectOption('SKIP')
  await confirm.click()
  // walidacja: jeden wiersz z nieczytelną kwotą blokuje dalszy krok do jawnej decyzji
  await expect(mm.getByText('wiersz 8: Kwota: „n/a” nie jest liczbą')).toBeVisible()
  const next = mm.getByRole('button', { name: 'Pokaż przykładowe wiersze' })
  await expect(next).toBeDisabled()
  await mm.getByText(/Pomiń ten wiersz/).click()
  await next.click()
  await expect(mm.locator('.mm-sample tbody tr')).toHaveCount(3)
  return mm
}

test('nieznany plik: propozycja mapowania, blokada bez pól wymaganych, walidacja, 3 wiersze, zapis; dane i ekran zgodne po przeładowaniu', async ({ page }) => {
  await start(page)
  const mm = await mapTo(page, 'ABC-1')
  expect((await state(page)).tx, 'przed akceptacją nic nie jest zapisane').toEqual([])
  await mm.getByRole('button', { name: /załaduj wszystkie 4 wierszy/ }).click()
  await expect(mm.getByText('Czy mogę przekazać autorowi schemat tego mapowania?')).toBeVisible()
  // treść zgłoszenia: nazwy kolumn i formaty, bez wartości z pliku
  const report = await mm.locator('.mm-report').innerText()
  expect(report).toContain('| Data operacji (`data`) | Trade Date |')
  for (const secret of ['ABC-1', 'AAA', '1,250.50', '20,000', '15/03/2026', 'broker.csv']) expect(report).not.toContain(secret)
  // oznaczenia operacji są dołączone domyślnie; po odznaczeniu znikają z treści
  expect(report).toContain('| Cash In | DEPOSIT (Wpłata) |')
  await mm.getByText('Dołącz oznaczenia operacji z pliku').click()
  await expect(mm.locator('.mm-report')).not.toContainText('Cash In')
  const want = [
    ['Inny|ABC-1', '2026-02-01T11:00:00.000Z', 'DEPOSIT', '', 0, 0, 20000, 'USD', 'csv'],
    ['Inny|ABC-1', '2026-03-15T09:15:00.000Z', 'BUY', 'AAA', 10, 1250.5, 0, 'USD', 'csv'],
    ['Inny|ABC-1', '2026-06-20T10:00:00.000Z', 'DIVIDEND', 'AAA', 0, 0, 12.4, 'USD', 'csv'],
    ['Inny|ABC-1', '2026-06-20T10:00:00.000Z', 'WHT', 'AAA', 0, 0, -1.86, 'USD', 'csv'],
  ]
  await expect.poll(async () => rows(await state(page))).toEqual(want)
  await mm.getByRole('button', { name: 'Nie, dziękuję' }).click()
  await expect(page.locator('.mm')).toHaveCount(0)
  await expect(page.getByText('✓ broker.csv: CSV: 4 nowych transakcji (z 4)')).toBeVisible()
  await page.reload()
  await expect(page.locator('.app')).toBeVisible()
  expect(rows(await state(page))).toEqual(want)
  expect((await state(page)).accounts.map(a => a.key)).toEqual(['Inny|ABC-1'])
  // ten sam plik drugi raz: zapamiętane mapowanie, żadnej podwójnej operacji
  await importFiles(page, [{ name: 'broker.csv', text: BROKER }])
  const again = page.locator('.mm')
  await again.getByRole('button', { name: 'Zmapuj ręcznie' }).click()
  await again.getByRole('button', { name: 'Wczytaj kolumny z wiersza 3' }).click()
  await expect(again.getByText('Wczytałem przypisanie zapamiętane')).toBeVisible()
  await again.getByRole('button', { name: 'Dalej: oznaczenia operacji' }).click()
  await again.getByRole('button', { name: 'Zatwierdź mapowanie' }).click()
  await again.getByText(/Pomiń ten wiersz/).click()
  await again.getByRole('button', { name: 'Pokaż przykładowe wiersze' }).click()
  await again.getByRole('button', { name: /załaduj wszystkie 4 wierszy/ }).click()
  await expect(again.getByText('0 nowych transakcji (z 4), 4 już było w aplikacji')).toBeVisible()
  expect(rows(await state(page))).toEqual(want)
})

test('pominięcie mapowania niczego nie zapisuje i zostawia wpis w rejestrze', async ({ page }) => {
  await start(page)
  await importFiles(page, [{ name: 'broker.csv', text: BROKER }])
  await page.locator('.mm').getByRole('button', { name: 'Pomiń plik' }).click()
  await expect(page.getByText('✗ broker.csv: pominięto, dane bez zmian')).toBeVisible()
  const s = await state(page)
  expect(s.tx).toEqual([])
  expect(s.issues.map(i => [i.file, i.reason])).toEqual([['broker.csv', 'nierozpoznany układ pliku – ręczne mapowanie pominięte']])
})

test('po mapowaniu działa zwykłe pytanie o rachunek: operacje trafiają na wybrany rachunek ręczny', async ({ page }) => {
  const A = acc(1, 'Ręczny A')
  await start(page, { accounts: [A] })
  const mm = await mapTo(page, 'ABC-1')
  await mm.getByRole('button', { name: /załaduj wszystkie 4 wierszy/ }).click()
  await expect(mm.getByText('import czeka na Twoją decyzję')).toBeVisible()
  expect((await state(page)).tx).toEqual([])
  const card = page.locator('.held').filter({ hasText: 'Plik zawiera rachunek, którego nie ma jeszcze w aplikacji' })
  await card.locator('select').selectOption(A.key)
  await card.getByRole('button', { name: 'Zaimportuj' }).click()
  await expect.poll(async () => (await state(page)).tx.map(t => t.account)).toEqual([A.key, A.key, A.key, A.key])
  await mm.getByRole('button', { name: 'Nie, dziękuję' }).click()
  await expect(page.getByText('mapowanie przyjęte, import czeka na wybór rachunku')).toBeVisible()
})

test('#239: poprawiony plik wskazany z komunikatu przechodzi przez ręczne mapowanie i pytanie o rachunek – sprawa błędnego pliku zamyka się dopiero po zapisie', async ({ page }) => {
  const A = acc(1, 'Ręczny A')
  await start(page, { accounts: [A] })
  const BAD = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin;nazwa;notatka\n2026-03-02;D;A;BUY;ABC;;10;PLN;;100;;;\n'
  await importFiles(page, [{ name: 'zly.csv', text: BAD }])
  const fail = page.locator('[data-row-fail="zly.csv"]')
  await expect(fail).toBeVisible()
  const issues = async () => (await state(page)).issues.map(i => i.status)
  const mm = await mapTo(page, 'ABC-1', () => fail.locator('[data-fixed-file]').setInputFiles({ name: 'broker.csv', mimeType: 'text/csv', buffer: Buffer.from(BROKER, 'utf8') }))
  await mm.getByRole('button', { name: /załaduj wszystkie 4 wierszy/ }).click()
  await expect(mm.getByText('import czeka na Twoją decyzję')).toBeVisible()
  expect(await issues()).toEqual(['open'])
  const card = page.locator('.held').filter({ hasText: 'Plik zawiera rachunek, którego nie ma jeszcze w aplikacji' })
  await card.locator('select').selectOption(A.key)
  await card.getByRole('button', { name: 'Zaimportuj' }).click()
  await expect.poll(async () => (await state(page)).tx.length).toBe(4)
  await expect.poll(issues).toEqual(['fixed'])
})
