/** Majątek netto M1: oszczędności w przeglądarce – wpis, saldo z datą, lokata, przypomnienie, kopia zapasowa. Dane fikcyjne. */
import { test, expect, start, read, meta, tab, localIso, saveMode, written, acc, tx } from './helpers'

const iso = localIso
const saving = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'saving', type: 'konto oszczędnościowe', name, currency: 'PLN', balances: [{ date: iso(3), amount: 25000 }], ...extra })

test('dodanie oszczędności, nowe saldo i lokata: sumy dostępnych środków i lokat', async ({ page }) => {
  await start(page)
  await tab(page, /Majątek/)
  const card = page.locator('#oszczednosci')
  await expect(card).toContainText('Brak wpisów')
  await card.getByRole('button', { name: '+ Dodaj oszczędności' }).click()
  const form = card.locator('[data-saving-form]')
  // błędny wpis zostaje w formularzu z komunikatem
  await form.getByRole('button', { name: 'Zapisz wpis' }).click()
  await expect(form.getByRole('alert')).toContainText('Podaj nazwę')
  await form.getByLabel('Nazwa').fill('Poduszka')
  await form.getByLabel('Oprocentowanie roczne').fill('5')
  await form.getByLabel('Saldo').fill('25 000,50')
  await form.getByLabel('Stan na dzień').fill(iso(5))
  await form.getByRole('button', { name: 'Zapisz wpis' }).click()
  await expect(card.locator('[data-kpi=dostepne]')).toContainText('25 000,50 zł')
  await expect(card.locator('[data-kpi=odsetki]')).toContainText('1012,52 zł')

  // lokata przed terminem: osobna suma, poza dostępnymi
  await card.getByRole('button', { name: '+ Dodaj oszczędności' }).click()
  await form.getByLabel('Nazwa').fill('Lokata roczna')
  await form.getByLabel('Rodzaj').selectOption('lokata')
  await form.getByLabel('Koniec lokaty').fill(iso(-90))
  await form.getByLabel('Saldo').fill('40000')
  await form.getByRole('button', { name: 'Zapisz wpis' }).click()
  await expect(card.locator('[data-kpi=lokaty]')).toContainText('40 000,00 zł')
  await expect(card.locator('[data-kpi=dostepne]')).toContainText('25 000,50 zł')
  await expect(card.locator('[data-saving="Lokata roczna"]')).toContainText('zablokowane do')

  // nowe saldo z dzisiejszą datą; historia ma dwa wpisy
  const line = card.locator('[data-saving="Poduszka"]')
  await line.getByRole('button', { name: 'Aktualizuj saldo' }).click()
  await line.getByLabel('Stan na dzień').fill(iso(1))
  await line.getByLabel(/Nowe saldo/).fill('26000')
  await line.getByRole('button', { name: 'Zapisz saldo' }).click()
  await expect(card.locator('[data-kpi=dostepne]')).toContainText('26 000,00 zł')
  const rows = await read(page, 'wealth')
  expect(rows.find(r => r.name === 'Poduszka')!.balances).toHaveLength(2)

  // zmiana opisu
  await line.getByRole('button', { name: 'Edytuj' }).click()
  await line.getByLabel('Nazwa').fill('Poduszka finansowa')
  await line.getByRole('button', { name: 'Zapisz zmiany' }).click()
  await expect(card.locator('[data-saving="Poduszka finansowa"]')).toBeVisible()

  // usunięcie
  page.once('dialog', d => d.accept())
  await card.locator('[data-saving="Lokata roczna"]').getByRole('button', { name: 'Usuń' }).click()
  await expect(card.locator('[data-kpi=lokaty]')).toHaveCount(0)
  expect(await read(page, 'wealth')).toHaveLength(1)
})

test('przypomnienie o saldzie starszym niż 31 dni; waluta bez kursu zostaje poza sumą', async ({ page }) => {
  await start(page, { wealth: [saving('a', 'Stare konto', { balances: [{ date: iso(40), amount: 1000 }] }), saving('b', 'Świeże konto'), saving('c', 'Euro', { currency: 'EUR', balances: [{ date: iso(1), amount: 500 }] })] })
  await tab(page, /Majątek/)
  const card = page.locator('#oszczednosci')
  await expect(card.locator('[data-saving="Stare konto"] [data-stale]')).toContainText('Saldo sprzed 40 dni')
  await expect(card.locator('[data-saving="Świeże konto"] [data-stale]')).toHaveCount(0)
  // sieć w teście jest odcięta: kursu EUR nie ma, więc wpis nie wchodzi do sumy w złotych
  await expect(card.locator('[data-unconverted]')).toContainText('Euro (500,00 EUR)')
  await expect(card.locator('[data-kpi=dostepne]')).toContainText('26 000,00 zł')
  // kurs zapasowy z „Dane i ustawienia” wystarcza do przeliczenia
  await tab(page, /Dane i ustawienia/)
  await page.getByLabel('EUR/PLN').fill('4'); await page.getByLabel('EUR/PLN').press('Enter') // #229: zapis po Enter albo wyjściu z pola
  await expect.poll(() => meta(page, 'fxFallback')).toEqual({ EUR: 4 }) // zapis jest asynchroniczny – przeładowanie dopiero po nim
  await page.reload()
  await tab(page, /Majątek/)
  await expect(card.locator('[data-kpi=dostepne]')).toContainText('28 000,00 zł')
  await expect(card.locator('[data-unconverted]')).toHaveCount(0)
})

test('kopia zapasowa zawiera oszczędności; starsza kopia bez tej sekcji zostawia je na urządzeniu', async ({ page }) => {
  const A = acc(1, 'Rachunek testowy')
  const data = { accounts: [A], tx: [{ id: 1, ...tx(A.key, '2026-12-10', 'DEPOSIT', { amount: 300 }) }] }
  await start(page, { ...data, wealth: [saving('a', 'Poduszka')] })
  await tab(page, /Dane i ustawienia/)
  await saveMode(page, 'ok')
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  const file = await written(page)
  expect(file.wealth).toHaveLength(1)
  expect(file.wealth[0].name).toBe('Poduszka')

  // kopia sprzed tej funkcji: bez sekcji wealth
  const { wealth: _w, ...old } = file
  await page.locator('label.btn', { hasText: 'Importuj kopię' }).locator('input[type=file]').setInputFiles({ name: 'stara.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(old)) })
  await expect(page.locator('#sekcje-zostaja')).toContainText('(1 na urządzeniu)')
  await page.getByRole('button', { name: 'Przywróć i zastąp dane' }).click()
  await expect(page.locator('#kopia-przywrocona')).toBeVisible()
  expect(await read(page, 'wealth')).toHaveLength(1)
  await tab(page, /Majątek/)
  await expect(page.locator('#oszczednosci [data-saving="Poduszka"]')).toBeVisible()
})
