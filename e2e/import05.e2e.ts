/** 05: zamykanie wpisów rejestru, podgląd różnic kopii, strefa ryzyka, błędy wierszy CSV. Dane fikcyjne. */
import { test, expect, start, tab, read, acc, tx, importFiles, saveMode, written } from './helpers'

const HEAD = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin;nazwa;notatka\n'
const BAD = HEAD + '2026-03-02;D;A;BUY;ABC;;10;PLN;;100;;;\n2026-03-03;D;A;BUY;ABC;x;10;PLN;;100;;;\n2026-03-04;D;A;DEPOSIT;;;;PLN;;500;;;\n'
const GOOD = HEAD + '2026-03-02;D;A;BUY;ABC;2;10;PLN;;;;;\n2026-03-04;D;A;DEPOSIT;;;;PLN;;500;;;\n'
const DATA = { accounts: [acc(1, 'Pierwszy')], tx: [tx('Test|1', '2026-01-10', 'DEPOSIT', { amount: 1000 }), tx('Test|1', '2026-02-10', 'DEPOSIT', { amount: 500 }), tx('Test|1', '2026-03-10', 'BUY', { symbol: 'ABC', quantity: 3, price: 100 })] }
const issue = (key: string, extra: Record<string, unknown> = {}) => ({ key, file: 'stary.csv', broker: 'Test', account: 'Test|1', at: '2026-01-01T00:00:00.000Z', status: 'open', where: 'wiersz 5', raw: 'wiersz testowy ' + key, reason: 'brak liczby sztuk', level: 'error', history: [{ at: '2026-01-01T00:00:00.000Z', status: 'open', why: 'wykryte w stary.csv' }], ...extra })

test('błędny CSV: jeden komunikat na wiersz, a wczytanie poprawionego pliku zamyka wpis w rejestrze', async ({ page }) => {
  await start(page, {})
  await importFiles(page, [{ name: 'zly.csv', text: BAD }])
  const fail = page.locator('[data-row-fail="zly.csv"]')
  await expect(fail.locator('[data-row-error]')).toHaveText(['Wiersz 2 · kupno/sprzedaż bez ilości', /^Wiersz 3 · pole „ilosc” nie jest liczbą/])
  await expect(page.getByText('Wynik importu')).toHaveCount(1)
  expect(await read(page, 'tx')).toHaveLength(0)
  expect((await read(page, 'issues')).map(i => [i.status, i.account])).toEqual([['open', undefined]])
  // poprawiony plik pod inną nazwą, wybrany z komunikatu
  await fail.locator('[data-fixed-file]').setInputFiles({ name: 'dobry.csv', mimeType: 'text/csv', buffer: Buffer.from(GOOD, 'utf8') })
  await expect(fail).toHaveCount(0)
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  await expect.poll(async () => (await read(page, 'issues')).map(i => i.status)).toEqual(['fixed'])
  const [i] = await read(page, 'issues')
  expect(i.history.at(-1).why).toBe('poprawione: ponowny import nie zgłasza problemu')
  expect(i.manual).toBeUndefined()
})

test('rejestr: ręczne zamknięcie wymaga powodu i zostawia znacznik „ręcznie”; niezgodności z raportem nie zamyka się ręcznie', async ({ page }) => {
  await start(page, { ...DATA, issues: [issue('r:1'), issue('m:Test|1:ABC', { level: 'mismatch', reason: 'różnica 1 szt.', symbol: 'ABC' })] })
  await tab(page, /Transakcje/)
  const row = page.locator('.issue', { hasText: 'brak liczby sztuk' }), mism = page.locator('.issue', { hasText: 'różnica 1 szt.' })
  await expect(mism.locator('[data-manual-open]')).toHaveCount(0)
  await expect(mism.locator('[data-mismatch-note]')).toBeVisible()
  await expect(row.getByRole('button', { name: 'Poprawione', exact: true })).toHaveCount(0)
  await row.locator('[data-manual-open]').click()
  const form = row.locator('[data-manual-form]'), ok = form.getByRole('button', { name: 'Zamknij wpis' })
  await expect(ok).toBeDisabled()
  await form.getByRole('textbox').fill('ab')
  await expect(ok).toBeDisabled()
  await form.getByRole('textbox').fill('dopisane u brokera')
  await ok.click()
  await expect.poll(async () => (await read(page, 'issues')).find(i => i.key === 'r:1')?.status).toBe('fixed')
  const saved = (await read(page, 'issues')).find(i => i.key === 'r:1')!
  expect(saved.manual).toBe(true)
  expect(saved.history.at(-1).why).toBe('poprawione poza aplikacją: dopisane u brokera')
  // po przeładowaniu: wpis zamknięty, z oznaczeniem i powodem w historii
  await page.reload()
  await tab(page, /Transakcje/)
  await page.locator('.card', { hasText: 'Do poprawy' }).getByRole('combobox').first().selectOption('all')
  const closed = page.locator('.issue', { hasText: 'brak liczby sztuk' })
  await expect(closed.locator('[data-manual]')).toHaveText('ręcznie')
  await closed.getByText(/Historia \(2\)/).click()
  await expect(closed).toContainText('poprawione poza aplikacją: dopisane u brokera')
  // ponowne otwarcie zdejmuje oznaczenie
  await closed.getByRole('button', { name: 'Otwórz ponownie' }).click()
  await expect.poll(async () => (await read(page, 'issues')).find(i => i.key === 'r:1')?.manual).toBeUndefined()
})

test('podgląd przywracania: starsza kopia pokazuje operacje, które zostaną usunięte; identyczna – brak zmian', async ({ page }) => {
  await start(page, DATA)
  await tab(page, /Więcej/)
  await saveMode(page, 'ok')
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await expect(page.locator('#stan-kopii')).toContainText(/Ostatnia kopia/)
  const full = await written(page)
  const pick = (name: string, data: unknown) => page.locator('input[type=file][accept=".json"]').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) })
  const preview = page.locator('.card.warn', { hasText: 'Przywrócić kopię?' })

  await pick('ta-sama.json', full)
  await expect(preview.locator('[data-diff-none]')).toContainText('(3)')
  await expect(preview.locator('[data-diff-older]')).toHaveCount(0)
  await expect(preview.getByRole('button', { name: 'Anuluj' })).toBeFocused()
  await preview.getByRole('button', { name: 'Anuluj' }).click()

  // ta sama liczba operacji, inna zawartość: podgląd się różni
  await pick('inna.json', { ...full, tx: full.tx.map((t: any) => t.type === 'BUY' ? { ...t, date: '2026-03-12T10:00:00.000Z', quantity: 4 } : t) })
  await expect(preview.locator('[data-diff=added]')).toContainText('Dojdą (są tylko w kopii): 1')
  await expect(preview.locator('[data-diff=localOnly]')).toContainText('Zostaną usunięte (są tylko na urządzeniu): 1')
  await preview.getByRole('button', { name: 'Anuluj' }).click()

  await pick('starsza.json', { ...full, tx: full.tx.slice(0, 1) })
  await expect(preview.locator('[data-diff-older]')).toBeVisible()
  const gone = preview.locator('[data-diff=localOnly]')
  await expect(gone).toContainText('Zostaną usunięte (są tylko na urządzeniu): 2')
  await expect(gone.locator('li')).toHaveText([/2026-02-10 · Pierwszy · .*500/, /2026-03-10 · Pierwszy · .*3 × ABC/])
  await expect(preview.locator('[data-backup-first]')).toHaveText('Najpierw pobierz kopię obecnych danych')
  await preview.getByRole('button', { name: 'Przywróć i zastąp dane' }).click()
  await expect(preview).toHaveCount(0)
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(1)
})

test('„Usuń wszystkie dane” leży w osobnej karcie na końcu i wymaga wpisania USUŃ', async ({ page }) => {
  await start(page, DATA)
  await tab(page, /Więcej/)
  const backup = page.locator('.card', { hasText: 'Kopia zapasowa i inne urządzenia' })
  await expect(backup.getByRole('button', { name: 'Eksportuj dane' })).toBeVisible()
  await expect(backup.getByRole('button', { name: /Usuń wszystkie dane/ })).toHaveCount(0)
  const zone = page.locator('#strefa-ryzyka')
  expect(await zone.evaluate(el => !el.nextElementSibling)).toBe(true)
  let dialogs = 0
  page.on('dialog', d => { dialogs++; void d.dismiss() })
  await zone.getByRole('button', { name: 'Usuń wszystkie dane…' }).click()
  const go = zone.getByRole('button', { name: 'Usuń wszystkie dane', exact: true })
  await expect(zone.locator('[data-wipe-backup]')).toHaveText('Pobierz kopię przed usunięciem')
  await expect(go).toBeDisabled()
  await zone.locator('[data-wipe-word]').fill('usuń')
  await expect(go).toBeDisabled()
  expect((await read(page, 'tx')).length).toBe(3)
  await zone.locator('[data-wipe-word]').fill('USUŃ')
  await go.click()
  await expect(page.getByRole('button', { name: /Rozumiem|Zaczynam|Dalej|Akceptuj/ }).first()).toBeVisible()
  expect(dialogs).toBe(0)
  expect(await read(page, 'tx').catch(() => [])).toHaveLength(0)
})
