/**
 * A11 w przeglądarce: szyfrowanie pliku kopii hasłem – opcjonalne, z ostrzeżeniem przed zapisem; odczyt pyta o hasło,
 * błędne hasło niczego nie zmienia; kopie bez hasła działają jak dotąd. Sprawdzane są zapisane dane i ekran po przeładowaniu.
 * Dane fikcyjne.
 */
import { test, expect, start, state, meta, tab, saveMode, written, seed, acc, tx } from './helpers'
import type { Page } from '@playwright/test'

const A = acc(1, 'Rachunek testowy')
const data = () => ({ accounts: [A], tx: [
  { id: 1, ...tx(A.key, '2026-12-10', 'DEPOSIT', { amount: 5000, source: 'csv', extId: 'csv:a' }) },
  { id: 2, ...tx(A.key, '2026-12-11', 'DEPOSIT', { amount: 300, source: 'csv', extId: 'csv:b' }) }],
  wealth: [{ id: 'w1', kind: 'saving', type: 'lokata', name: 'Lokata testowa', currency: 'PLN', balances: [{ date: '2026-12-01', amount: 12345 }] }] })
const SKIP = ['lastBackup', 'backupSnooze', 'backupPending', 'settingsUnconfirmed', 'persistAsked', 'backupEncrypt']
const file = (name: string, body: string) => ({ name, mimeType: 'application/json', buffer: Buffer.from(body) })
const restoreInput = (page: Page) => page.locator('input[type=file][accept=".json"]')
const PASS = 'Zażółć-gęślą 24'

test('szyfrowanie jest opcjonalne: bez zaznaczenia kopia jest zwykłym plikiem; po zaznaczeniu zapis pyta o hasło z ostrzeżeniem, anulowanie i błędy nic nie zapisują, a plik nie zawiera danych jawnie', async ({ page }) => {
  await start(page, data())
  await tab(page, /Więcej/)
  await saveMode(page, 'ok')
  const dialog = page.locator('#haslo-kopii'), out = page.locator('#wynik-kopii'), box = page.locator('#szyfrowanie-kopii input')
  await expect(box).not.toBeChecked()
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  expect((await written(page)).tx).toHaveLength(2) // zwykła kopia, bez pytania o hasło
  await expect(dialog).toHaveCount(0)

  await box.click()
  await expect(box).toBeChecked()
  expect(await meta(page, 'backupEncrypt')).toBe(true)
  await page.reload(); await expect(page.locator('.app')).toBeVisible(); await tab(page, /Więcej/)
  await expect(box).toBeChecked()
  await seed(page, { tx: [{ id: 3, ...tx(A.key, '2026-12-12', 'DEPOSIT', { amount: 50, source: 'csv', extId: 'csv:c' }) }] })
  await tab(page, /Więcej/)
  await saveMode(page, 'ok')
  const mark0 = await meta(page, 'lastBackup')

  // anulowanie pytania o hasło: brak pliku, data kopii bez zmian
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await expect(dialog.locator('[data-backup-password-warning]')).toContainText('Zapomnianego hasła nie da się odzyskać')
  await dialog.getByRole('button', { name: 'Anuluj' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(out).toContainText('Zapis kopii anulowany')
  expect(await page.evaluate(() => (window as any).__written)).toBeNull()
  expect(await meta(page, 'lastBackup')).toEqual(mark0)

  // za krótkie hasło i różne hasła: komunikat, nic nie zapisane
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await dialog.locator('[data-backup-password]').fill('krótkie')
  await dialog.locator('[data-backup-password2]').fill('krótkie')
  await dialog.locator('[data-backup-password-ok]').click()
  await expect(dialog.locator('[data-backup-password-error]')).toContainText('co najmniej 8 znaków')
  await dialog.locator('[data-backup-password]').fill(PASS)
  await dialog.locator('[data-backup-password2]').fill(PASS + 'x')
  await dialog.locator('[data-backup-password-ok]').click()
  await expect(dialog.locator('[data-backup-password-error]')).toContainText('nie są takie same')
  expect(await page.evaluate(() => (window as any).__written)).toBeNull()

  // poprawne hasło: plik to koperta bez jawnych danych, kopia potwierdzona
  await dialog.locator('[data-backup-password2]').fill(PASS)
  await dialog.locator('[data-backup-password-ok]').click()
  const env = await written(page)
  expect(env).toMatchObject({ app: 'portfel', encrypted: 1, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000 }, cipher: { name: 'AES-GCM' } })
  expect(Object.keys(env).sort()).toEqual(['app', 'cipher', 'data', 'encrypted', 'exportedAt', 'kdf'])
  const text = JSON.stringify(env)
  for (const secret of ['Lokata testowa', 'Rachunek testowy', '12345', PASS]) expect(text).not.toContain(secret)
  await expect(out).toHaveAttribute('data-outcome', 'saved')
  expect((await meta(page, 'lastBackup')).counts.tx).toBe(3)
  expect(JSON.stringify(await state(page))).not.toContain(PASS) // hasło nie jest zapisywane na urządzeniu
})

test('odczyt zaszyfrowanej kopii: błędne hasło i anulowanie niczego nie zmieniają; właściwe hasło prowadzi do zwykłego podglądu i przywraca dokładnie dane z kopii (także majątek), także po ponownym otwarciu', async ({ page }) => {
  await start(page, { ...data(), meta: [{ key: 'backupEncrypt', value: true }] })
  await tab(page, /Więcej/)
  await saveMode(page, 'ok')
  const dialog = page.locator('#haslo-kopii')
  const saved = await state(page, SKIP)
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await dialog.locator('[data-backup-password]').fill(PASS)
  await dialog.locator('[data-backup-password2]').fill(PASS)
  await dialog.locator('[data-backup-password-ok]').click()
  const body = JSON.stringify(await written(page))

  // dane zmienione po kopii
  await seed(page, { tx: [{ id: 2, ...tx(A.key, '2026-12-11', 'DEPOSIT', { amount: 999, source: 'csv', extId: 'csv:b' }) }], wealth: [{ id: 'w1', kind: 'saving', type: 'lokata', name: 'Zmieniona', currency: 'PLN', balances: [{ date: '2026-12-01', amount: 1 }] }] })
  const changed = await state(page, SKIP)
  await tab(page, /Więcej/)
  const preview = page.locator('.card', { hasText: 'Przywrócić kopię?' })

  await restoreInput(page).setInputFiles(file('kopia.json', body))
  await expect(dialog).toContainText('Plik kopia.json jest zaszyfrowany')
  await dialog.locator('[data-backup-password]').fill('złe hasło 123')
  await dialog.locator('[data-backup-password-ok]').click()
  await expect(dialog.locator('[data-backup-password-error]')).toContainText('Błędne hasło albo plik jest uszkodzony')
  await expect(preview).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Anuluj' }).click()
  await expect(dialog).toHaveCount(0)
  expect(await state(page, SKIP)).toEqual(changed)

  await restoreInput(page).setInputFiles(file('kopia.json', body))
  await dialog.locator('[data-backup-password]').fill(PASS)
  await dialog.locator('[data-backup-password-ok]').click()
  await expect(preview).toBeVisible()
  await preview.getByRole('button', { name: /^Przywróć( i zastąp dane)?$/ }).click()
  await expect(preview).toHaveCount(0)
  expect(await state(page, SKIP)).toEqual(saved)
  await page.reload(); await expect(page.locator('.app')).toBeVisible()
  expect(await state(page, SKIP)).toEqual(saved)
  await tab(page, /Więcej/)
  await expect(page.locator('#stan-kopii')).toBeVisible()
})

test('zaszyfrowana kopia w nieznanej wersji i uszkodzona koperta są odrzucane bez pytania o hasło; pobranie bez potwierdzenia da się potwierdzić wskazaniem zaszyfrowanego pliku', async ({ page }) => {
  await start(page, { ...data(), meta: [{ key: 'backupEncrypt', value: true }] })
  await tab(page, /Więcej/)
  const dialog = page.locator('#haslo-kopii'), out = page.locator('#wynik-kopii')
  const before = await state(page, SKIP)
  const alerts: string[] = []
  page.on('dialog', d => { alerts.push(d.message()); d.accept() })
  await restoreInput(page).setInputFiles(file('nowa.json', JSON.stringify({ app: 'portfel', encrypted: 2, data: 'x' })))
  await expect.poll(() => alerts.join(' ')).toContain('nieznanej wersji')
  await restoreInput(page).setInputFiles(file('zla.json', JSON.stringify({ app: 'portfel', encrypted: 1, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 1000, salt: 'AA==' }, cipher: { name: 'AES-GCM', iv: 'AA==' }, data: '' })))
  await expect.poll(() => alerts.join(' ')).toContain('niepełna')
  await expect(dialog).toHaveCount(0)
  expect(await state(page, SKIP)).toEqual(before)

  await saveMode(page, 'anchor')
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await dialog.locator('[data-backup-password]').fill(PASS)
  await dialog.locator('[data-backup-password2]').fill(PASS)
  const [dl] = await Promise.all([page.waitForEvent('download'), dialog.locator('[data-backup-password-ok]').click()])
  const text = await (await import('node:fs/promises')).readFile(await dl.path(), 'utf8')
  expect(JSON.parse(text).encrypted).toBe(1)
  await expect(out).toHaveAttribute('data-outcome', 'unknown')
  expect(await meta(page, 'lastBackup')).toBeUndefined()
  await out.locator('[data-verify]').setInputFiles(file('kopia.json', text))
  await expect(out).toContainText('Kopia potwierdzona')
  expect((await meta(page, 'lastBackup')).counts.tx).toBe(2)
})

const savePass = async (page: Page) => {
  const dialog = page.locator('#haslo-kopii')
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await dialog.locator('[data-backup-password]').fill(PASS)
  await dialog.locator('[data-backup-password2]').fill(PASS)
  await dialog.locator('[data-backup-password-ok]').click()
}

test('odbiór: błąd samego szyfrowania jest pokazany jako nieudany zapis – pliku nie ma, data ostatniej kopii bez zmian', async ({ page }) => {
  await start(page, { ...data(), meta: [{ key: 'backupEncrypt', value: true }] })
  await tab(page, /Więcej/)
  await saveMode(page, 'ok')
  await page.evaluate(() => { crypto.subtle.encrypt = () => Promise.reject(new Error('awaria testowa')) })
  await savePass(page)
  const out = page.locator('#wynik-kopii')
  await expect(page.locator('#haslo-kopii')).toHaveCount(0)
  await expect(out).toHaveAttribute('data-outcome', 'error')
  await expect(out).toContainText('Nie udało się zapisać kopii: szyfrowanie się nie powiodło (awaria testowa)')
  expect(await page.evaluate(() => (window as any).__written)).toBeNull()
  expect(await meta(page, 'lastBackup')).toBeUndefined()
  expect(await meta(page, 'backupPending')).toBeUndefined()
})

test('odbiór: Esc zamyka okno hasła; „Wstecz” zamyka okno i nie zmienia zakładki, a po właściwym haśle podgląd przywracania się pojawia', async ({ page }) => {
  await start(page, { ...data(), meta: [{ key: 'backupEncrypt', value: true }] })
  await tab(page, /Pozycje/)
  await tab(page, /Więcej/)
  await saveMode(page, 'ok')
  const dialog = page.locator('#haslo-kopii'), out = page.locator('#wynik-kopii'), preview = page.locator('.card', { hasText: 'Przywrócić kopię?' })
  await savePass(page)
  const body = JSON.stringify(await written(page))
  await expect(dialog).toHaveCount(0)

  // Esc przy zapisie = anulowany zapis
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(out).toContainText('Zapis kopii anulowany')

  // „Wstecz” przy pytaniu o hasło do odczytu: okno znika, zakładka ta sama
  await restoreInput(page).setInputFiles(file('kopia.json', body))
  await expect(dialog).toBeVisible()
  await page.goBack()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Eksportuj dane' })).toBeVisible()
  await expect(preview).toHaveCount(0)

  // po właściwym haśle podgląd jest i zostaje; kolejne „Wstecz” prowadzi do poprzedniej zakładki (okno nie zostawia wpisu w historii)
  await restoreInput(page).setInputFiles(file('kopia.json', body))
  await dialog.locator('[data-backup-password]').fill(PASS)
  await dialog.locator('[data-backup-password-ok]').click()
  await expect(preview).toBeVisible()
  await page.waitForTimeout(300)
  await expect(preview).toBeVisible()
  await expect(page.getByRole('button', { name: 'Eksportuj dane' })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('button', { name: 'Eksportuj dane' })).toHaveCount(0)
})

test('odbiór: po przywróceniu zaszyfrowanej kopii na urządzeniu bez szyfrowania aplikacja mówi, że kolejne kopie będą jawne, i włącza szyfrowanie jednym kliknięciem – także po przeładowaniu; kopia bez hasła nie pokazuje propozycji', async ({ page }) => {
  await start(page, { ...data(), meta: [{ key: 'backupEncrypt', value: true }] })
  await tab(page, /Więcej/)
  await saveMode(page, 'ok')
  await savePass(page)
  const body = JSON.stringify(await written(page))
  const dialog = page.locator('#haslo-kopii'), offer = page.locator('#propozycja-szyfrowania'), preview = page.locator('.card', { hasText: 'Przywrócić kopię?' })
  const restore = async () => {
    await tab(page, /Więcej/)
    await restoreInput(page).setInputFiles(file('kopia.json', body))
    await dialog.locator('[data-backup-password]').fill(PASS)
    await dialog.locator('[data-backup-password-ok]').click()
    await preview.getByRole('button', { name: /^Przywróć( i zastąp dane)?$/ }).click()
    await expect(preview).toHaveCount(0)
  }
  // urządzenie z włączonym szyfrowaniem: bez propozycji
  await restore()
  await expect(offer).toHaveCount(0)

  // „nowe urządzenie”: szyfrowanie wyłączone
  await seed(page, { meta: [{ key: 'backupEncrypt', value: false }] })
  await restore()
  await expect(offer).toContainText('kolejne kopie będą zapisywane bez hasła')
  await page.reload(); await expect(page.locator('.app')).toBeVisible()
  await expect(offer).toBeVisible()
  await offer.locator('[data-encrypt-skip]').click()
  await expect(offer).toHaveCount(0)
  expect(await meta(page, 'backupEncrypt')).toBe(false)

  await restore()
  await offer.locator('[data-encrypt-on]').click()
  await expect(offer).toHaveCount(0)
  await expect.poll(() => meta(page, 'backupEncrypt')).toBe(true)
  await page.reload(); await expect(page.locator('.app')).toBeVisible(); await tab(page, /Więcej/)
  await expect(page.locator('#szyfrowanie-kopii input')).toBeChecked()
  await expect(offer).toHaveCount(0)

  // zwykła kopia (bez hasła) na urządzeniu bez szyfrowania: bez propozycji
  await seed(page, { meta: [{ key: 'backupEncrypt', value: false }] })
  await tab(page, /Więcej/)
  await saveMode(page, 'ok')
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  const plain = JSON.stringify(await written(page))
  await restoreInput(page).setInputFiles(file('jawna.json', plain))
  await preview.getByRole('button', { name: /^Przywróć( i zastąp dane)?$/ }).click()
  await expect(preview).toHaveCount(0)
  await expect(offer).toHaveCount(0)
})

test('#238: „pokaż hasło” dotyczy tylko bieżącego okna – następne okno hasła (po anulowaniu, po zapisie i przy odczycie) znów ukrywa wpisywany tekst', async ({ page }) => {
  await start(page, { ...data(), meta: [{ key: 'backupEncrypt', value: true }] })
  await tab(page, /Więcej/)
  await saveMode(page, 'ok')
  const dialog = page.locator('#haslo-kopii'), pw = dialog.locator('[data-backup-password]'), pw2 = dialog.locator('[data-backup-password2]'), show = dialog.getByLabel('pokaż hasło')
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await expect(pw).toHaveAttribute('type', 'password')
  await show.check()
  await expect(pw).toHaveAttribute('type', 'text'); await expect(pw2).toHaveAttribute('type', 'text')
  await dialog.getByRole('button', { name: 'Anuluj' }).click()
  // po anulowaniu
  await page.getByRole('button', { name: 'Eksportuj dane' }).click()
  await expect(show).not.toBeChecked()
  await expect(pw).toHaveAttribute('type', 'password'); await expect(pw2).toHaveAttribute('type', 'password')
  await show.check()
  await pw.fill(PASS); await pw2.fill(PASS)
  await dialog.locator('[data-backup-password-ok]').click()
  const body = JSON.stringify(await written(page))
  // po zapisie: okno odczytu
  await restoreInput(page).setInputFiles(file('kopia.json', body))
  await expect(show).not.toBeChecked()
  await expect(pw).toHaveAttribute('type', 'password')
})
