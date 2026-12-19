/**
 * Kopia zapasowa w przeglądarce: znacznik kopii tylko po potwierdzonym zapisie pliku (#135)
 * oraz odtworzenie, które przy złym pliku niczego nie zmienia (#20).
 */
import { test, expect, start, state, meta, tab, saveMode, written, seed, acc, tx } from './helpers'

const A = acc(1, 'Rachunek testowy')
const snap = { account: A.key, broker: 'Test', number: '1', asOf: '2026-12-10T23:59:59', manual: true, positions: [{ symbol: 'ABC', name: 'ABC', quantity: 1, price: 5000, currency: 'PLN', value: 5000, valueCurrency: 'PLN', cost: null, category: 'Aktywo (kwota)' }] }
const data = () => ({ accounts: [A], snapshots: [snap], tx: [
  { id: 1, ...tx(A.key, '2026-12-10', 'BUY', { symbol: 'ABC', quantity: 1, price: 5000, source: 'opening', extId: `opening:${A.key}:ABC` }) },
  { id: 2, ...tx(A.key, '2026-12-11', 'DEPOSIT', { amount: 300, source: 'csv', extId: 'csv:a' }) }] })

test.describe('#135: kopia jest „wykonana” dopiero po potwierdzonym zapisie pliku', () => {
  test('zablokowane, niepotwierdzone, anulowane i nieudane zapisy nie odblokowują zmiany danych; potwierdzony zapis – tak', async ({ page }) => {
    await start(page, data())
    const card = page.locator('#aktywa-kwotowe'), out = page.locator('#wynik-kopii')
    const step1 = card.getByRole('button', { name: /1\. Pobierz kopię danych/ }), step2 = card.getByRole('button', { name: /2\. Nadaj identyfikatory/ })
    let downloads = 0
    page.on('download', () => downloads++)
    await expect(step2).toBeDisabled()

    // pobranie zablokowane przez przeglądarkę: brak pliku, wynik nieznany, brak znacznika
    await saveMode(page, 'blocked')
    await step1.click()
    await expect(out).toHaveAttribute('data-outcome', 'unknown')
    expect(downloads).toBe(0)
    expect(await meta(page, 'lastBackup')).toBeUndefined()
    await expect(step2).toBeDisabled()
    await out.getByRole('button', { name: 'Nie mam tego pliku' }).click()
    await expect(out).toContainText('Kopia odrzucona')
    await expect(out).toHaveAttribute('data-outcome', '')
    expect(await meta(page, 'lastBackup')).toBeUndefined()

    // zwykłe pobranie: plik jest, ale aplikacja nie ma potwierdzenia – czeka na wskazanie pliku
    await saveMode(page, 'anchor')
    const [dl] = await Promise.all([page.waitForEvent('download'), step1.click()])
    const text = await (await import('node:fs/promises')).readFile(await dl.path(), 'utf8')
    await expect(out).toHaveAttribute('data-outcome', 'unknown')
    expect(await meta(page, 'lastBackup')).toBeUndefined()
    await expect(step2).toBeDisabled()
    // inny plik niż pobrany nie potwierdza kopii
    await out.locator('[data-verify]').setInputFiles({ name: 'inna.json', mimeType: 'application/json', buffer: Buffer.from(text.replace('"amount":300', '"amount":301')) })
    await expect(out).toContainText('nie jest tą kopią')
    await expect(out).toHaveAttribute('data-outcome', 'unknown')
    expect(await meta(page, 'lastBackup')).toBeUndefined()
    await expect(step2).toBeDisabled()
    // właściwy plik potwierdza
    await out.locator('[data-verify]').setInputFiles({ name: 'kopia.json', mimeType: 'application/json', buffer: Buffer.from(text) })
    await expect(out).toContainText('Kopia potwierdzona: kopia.json')
    await expect(step2).toBeEnabled()
    const confirmed = await meta(page, 'lastBackup')
    expect(confirmed.counts.tx).toBe(2)

    // zmiana danych po kopii cofa zgodę
    await seed(page, { tx: [{ id: 3, ...tx(A.key, '2026-12-12', 'DEPOSIT', { amount: 50, source: 'csv', extId: 'csv:z' }) }] })
    await expect(step2).toBeDisabled()

    // anulowane okno zapisu i brak miejsca: znacznik bez zmian
    await saveMode(page, 'abort')
    await step1.click()
    await expect(out).toHaveAttribute('data-outcome', 'cancelled')
    await saveMode(page, 'quota')
    await step1.click()
    await expect(out).toHaveAttribute('data-outcome', 'error')
    await expect(out).toContainText('brak miejsca')
    expect(await meta(page, 'lastBackup')).toEqual(confirmed)
    await expect(step2).toBeDisabled()

    // potwierdzony zapis: plik zawiera bieżące dane, krok 2 działa
    await saveMode(page, 'ok')
    await step1.click()
    await expect(step2).toBeEnabled()
    expect((await written(page)).tx).toHaveLength(3)
    expect((await meta(page, 'lastBackup')).counts.tx).toBe(3)
    await step2.click()
    await expect(card).toContainText('Nadano identyfikatory: 1.')
    expect((await state(page)).snapshots[0]).toMatchObject({ positions: [{ symbol: expect.stringMatching(/^@[0-9A-Z]{6}$/) }] })
  })
})

test.describe('#20: odtworzenie kopii nie zmienia danych, dopóki plik nie przejdzie kontroli', () => {
  const restoreInput = (page: import('@playwright/test').Page) => page.locator('input[type=file][accept=".json"]')
  const file = (name: string, body: string) => ({ name, mimeType: 'application/json', buffer: Buffer.from(body) })

  test('uszkodzony JSON, obcy plik, nieznana wersja i zły wiersz: komunikat, dane bez zmian', async ({ page }) => {
    await start(page, data())
    await tab(page, /Więcej/)
    await saveMode(page, 'ok')
    await page.getByRole('button', { name: 'Eksportuj dane' }).click()
    await expect(page.locator('#stan-kopii')).toContainText(/Ostatnia kopia/)
    const good = await written(page), before = await state(page)
    const dialogs: string[] = []
    page.on('dialog', d => { dialogs.push(d.message()); void d.accept() })
    const bad: [string, string, RegExp][] = [
      ['uciety.json', JSON.stringify(good).slice(0, 200), /uszkodzony JSON/],
      ['obcy.json', JSON.stringify({ app: 'inna', tx: [] }), /nie jest kopia zapasowa tej aplikacji/],
      ['wersja.json', JSON.stringify({ ...good, version: 9 }), /Nieznana wersja kopii \(9\)/],
      ['wiersz.json', JSON.stringify({ ...good, tx: [{ ...good.tx[0], quantity: 'dużo' }, good.tx[1]] }), /Uszkodzona kopia/],
      ['sekcja.json', JSON.stringify({ ...good, tx: undefined }), /Uszkodzona kopia: brak sekcji/],
    ]
    for (const [name, body, message] of bad) {
      const n = dialogs.length
      await restoreInput(page).setInputFiles(file(name, body))
      await expect.poll(() => dialogs.length, { message: name }).toBe(n + 1)
      expect(dialogs[n], name).toMatch(message)
      expect(dialogs[n], name).toContain('Dane na urządzeniu bez zmian')
      await expect(page.getByText('Przywrócić kopię?')).toHaveCount(0)
      expect(await state(page), name).toEqual(before)
    }
  })

  test('podgląd i „Anuluj” niczego nie zapisują; „Przywróć” zastępuje dane dokładnie zawartością pliku, także po ponownym otwarciu', async ({ page }) => {
    await start(page, data())
    await tab(page, /Więcej/)
    await saveMode(page, 'ok')
    await page.getByRole('button', { name: 'Eksportuj dane' }).click()
    await expect(page.locator('#stan-kopii')).toContainText(/Ostatnia kopia/)
    const good = await written(page)
    const SKIP = ['lastBackup', 'backupPending']
    // po kopii dane się zmieniają: inna wpłata, nowa strata, ustawienie
    await seed(page, { tx: [{ id: 2, ...tx(A.key, '2026-12-11', 'DEPOSIT', { amount: 999, source: 'csv', extId: 'csv:a' }) }, { id: 7, ...tx(A.key, '2026-12-13', 'WITHDRAWAL', { amount: -10 }) }],
      losses: [{ year: 2024, amount: 100, usedBefore: 0 }], meta: [{ key: 'pitRate', value: 32 }] })
    const changed = await state(page, SKIP)
    await tab(page, /Więcej/)
    await restoreInput(page).setInputFiles(file('kopia.json', JSON.stringify(good)))
    const preview = page.locator('.card.warn', { hasText: 'Przywrócić kopię?' })
    await expect(preview.locator('tr', { hasText: 'transakcje' })).toContainText(/3\s*2/)
    await expect(preview.locator('tr', { hasText: 'straty z lat ubiegłych' })).toContainText(/1\s*0/)
    expect(await state(page, SKIP)).toEqual(changed)
    await preview.getByRole('button', { name: 'Anuluj' }).click()
    await expect(preview).toHaveCount(0)
    expect(await state(page, SKIP)).toEqual(changed)

    await restoreInput(page).setInputFiles(file('kopia.json', JSON.stringify(good)))
    await preview.getByRole('button', { name: 'Przywróć', exact: true }).click()
    await expect(preview).toHaveCount(0)
    const after = await state(page, SKIP)
    for (const t of ['tx', 'accounts', 'raw', 'snapshots', 'prices', 'losses', 'issues', 'valuations']) expect(after[t], `tabela ${t}`).toEqual(good[t])
    expect(after.meta.find(m => m.key === 'pitRate'), 'ustawienie spoza kopii wraca do wartości domyślnej').toBeUndefined()
    await page.reload()
    await expect(page.locator('.app')).toBeVisible()
    expect(await state(page, SKIP)).toEqual(after)
  })
})
