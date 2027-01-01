/**
 * Pełna ścieżka na produkcyjnym buildzie (audyt #74 pkt 1): powitanie, import, formularze, eksport,
 * ponowne otwarcie i odtworzenie kopii na drugim „urządzeniu” (osobny kontekst przeglądarki = pusta baza).
 */
import { test, expect, open, state, tab, importFiles, saveMode, written, controlNetwork, meta, unknownHosts, shiftClock } from './helpers'

const CSV = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n' +
  '2026-03-10;Fundusz;B;DEPOSIT;;;;PLN;;500\n2026-03-11;Fundusz;B;BUY;ABC;2;100;PLN;1;\n'
/** Klucze tego urządzenia – poza kopią, więc poza porównaniem stanu po odtworzeniu. */
const LOCAL = ['accepted', 'lastBackup', 'backupPending', 'backupSnooze', 'layout', 'bondsApart']

test('powitanie → import → formularze → eksport → ponowne otwarcie → odtworzenie na pustym urządzeniu', async ({ page, context, browser, net }) => {
  await open(page)
  await expect(page.getByRole('heading', { name: 'Portfel' })).toBeVisible()
  await page.getByRole('button', { name: 'Rozumiem, zaczynamy' }).click()

  // import pliku według szablonu
  await importFiles(page, [{ name: 'wplaty.csv', text: CSV }])
  await expect(page.getByText('✓ CSV: 2 nowych transakcji (z 2)')).toBeVisible()
  // ten sam plik drugi raz niczego nie dodaje
  await importFiles(page, [{ name: 'wplaty.csv', text: CSV }])
  await expect(page.getByText(/0 nowych/)).toBeVisible()
  expect((await state(page)).tx).toHaveLength(2)

  // formularz ceny: bez ceny pozycja jest poza sumą, po zapisaniu wchodzi do wyceny
  await tab(page, /Portfel/)
  await expect(page.locator('.hero')).toContainText('Znana wartość · brak ceny 1 poz.')
  const missing = page.locator('#brakujace-ceny')
  await missing.getByLabel('Cena ABC').fill('120')
  await missing.getByRole('button', { name: 'Zapisz' }).click()
  await expect(missing).toHaveCount(0)
  await expect(page.locator('.hero')).toContainText('539,00 zł') // 299 zł gotówki + 2 × 120 zł

  // formularz operacji: wpłata 777 zł
  await tab(page, /Transakcje/)
  await page.getByRole('button', { name: '+ Dodaj' }).click()
  const form = page.locator('.card.form')
  await form.getByLabel('Typ').selectOption('DEPOSIT')
  await form.locator('input[type=datetime-local]').fill('2026-04-01T10:00')
  await form.locator('input[type=number]').first().fill('777')
  await form.locator('button.primary').click()
  await expect(page.locator('.card.saved')).toBeVisible()
  await tab(page, /Portfel/)
  await expect(page.locator('.hero')).toContainText('1316,00 zł')
  const before = await state(page, LOCAL)
  expect(before.tx.map(t => [t.type, t.amount, t.source])).toEqual([['DEPOSIT', 500, 'csv'], ['BUY', 0, 'csv'], ['DEPOSIT', 777, 'manual']])

  // eksport przez okno „Zapisz jako”: plik zawiera dokładnie dane z bazy, a kopia jest odnotowana
  await tab(page, /Więcej/)
  await saveMode(page, 'ok')
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await expect(page.locator('#stan-kopii')).toContainText(/Ostatnia kopia/)
  const file = await written(page)
  expect(file).toMatchObject({ app: 'portfel', version: 2 })
  for (const t of ['tx', 'accounts', 'raw', 'snapshots', 'prices', 'losses', 'issues', 'valuations']) expect(file[t], `sekcja ${t} w pliku kopii`).toEqual(before[t])
  expect((await meta(page, 'lastBackup')).counts.tx).toBe(3)

  // ponowne otwarcie: nowa karta tej samej przeglądarki widzi te same dane
  const again = await context.newPage()
  await open(again)
  await expect(again.locator('.hero')).toContainText('1316,00 zł')
  expect(await state(again, LOCAL)).toEqual(before)
  await again.close()

  // drugie urządzenie: pusta baza, odtworzenie z pliku
  const other = await browser.newContext()
  const otherNet = await controlNetwork(other)
  await shiftClock(other)
  const p2 = await other.newPage()
  const errors: string[] = []
  p2.on('pageerror', e => errors.push(String(e)))
  await open(p2)
  await p2.getByRole('button', { name: 'Rozumiem, zaczynamy' }).click()
  await tab(p2, /Więcej/)
  await p2.locator('input[type=file][accept=".json"]').setInputFiles({ name: 'portfel.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
  const preview = p2.locator('.card.warn', { hasText: 'Przywrócić kopię?' })
  await expect(preview).toContainText('portfel.json')
  await expect(preview.locator('tr', { hasText: 'transakcje' })).toContainText(/0\s*3/)
  expect((await state(p2)).tx, 'podgląd niczego nie zapisuje').toHaveLength(0)
  await preview.getByRole('button', { name: 'Przywróć i zastąp dane' }).click()
  await expect(preview).toHaveCount(0)
  await tab(p2, /Portfel/)
  await expect(p2.locator('.hero')).toContainText('1316,00 zł')
  expect(await state(p2, LOCAL)).toEqual(before)
  // po ponownym uruchomieniu drugiego urządzenia dane zostają
  await p2.reload()
  await expect(p2.locator('.hero')).toContainText('1316,00 zł')
  expect(errors).toEqual([])
  await other.close()

  // sieć: próby połączeń tylko z publicznymi źródłami opisanymi na powitaniu (tu zablokowane), żadnych innych adresów
  expect(unknownHosts(net)).toEqual([])
  expect(unknownHosts(otherNet)).toEqual([])
})
