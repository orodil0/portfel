/**
 * Kopia zapasowa w przeglądarce: znacznik kopii tylko po potwierdzonym zapisie pliku (#135)
 * oraz odtworzenie, które przy złym pliku niczego nie zmienia (#20).
 */
import { test, expect, start, state, meta, tab, saveMode, written, seed, acc, tx, NOW } from './helpers'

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

test('#135 (weryfikacja f73a015): częściowe przywrócenie pliku ze zmienioną treścią wiersza źródłowego i bez sekcji cen blokuje nadanie identyfikatorów do zapisania pełnej kopii – także po przeładowaniu', async ({ page }) => {
  const RAW = { key: `${A.key}:cash:1`, account: A.key, kind: 'cash', data: { amount: 200 } }
  await start(page, { ...data(), raw: [RAW], prices: [{ symbol: 'XYZ', price: 100, currency: 'PLN', asOf: '2026-12-17', source: 'ręcznie' }] })
  const card = page.locator('#aktywa-kwotowe')
  const step1 = card.getByRole('button', { name: /1\. Pobierz kopię danych/ }), step2 = card.getByRole('button', { name: /2\. Nadaj identyfikatory/ })
  await saveMode(page, 'ok')
  await step1.click()
  await expect(step2).toBeEnabled()
  const full = await written(page), mark = await meta(page, 'lastBackup')
  expect(full.raw).toEqual([RAW])
  // drugi plik: ten sam klucz wiersza, inna kwota, bez sekcji cen
  const { prices: _prices, ...rest } = full
  const partial = { ...rest, raw: [{ ...RAW, data: { amount: 300 } }] }
  await tab(page, /Więcej/)
  await page.locator('input[type=file][accept=".json"]').setInputFiles({ name: 'czesciowa.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(partial)) })
  const preview = page.locator('.card.warn', { hasText: 'Przywrócić kopię?' })
  await preview.getByRole('radio', { name: /zostaw lokalne/ }).check()
  await preview.getByRole('button', { name: 'Przywróć i zastąp dane' }).click()
  await expect(preview).toHaveCount(0)
  // zapisane dane: nowa kwota, cena lokalna zachowana, potwierdzenie kopii skasowane
  const s = await state(page)
  expect(s.raw).toEqual([{ ...RAW, data: { amount: 300 } }])
  expect(s.prices).toHaveLength(1)
  expect(mark).toBeTruthy()
  expect(await meta(page, 'lastBackup')).toBeUndefined()
  // ekran po przeładowaniu: krok 2 zablokowany, stan kopii nie pokazuje dawnej kopii jako aktualnej
  await page.reload()
  await expect(page.locator('.app')).toBeVisible()
  await tab(page, /Pulpit/)
  await expect(step1).toBeVisible()
  await expect(step2).toBeDisabled()
  expect((await state(page)).snapshots[0]).toMatchObject({ positions: [{ symbol: 'ABC' }] })
  // pełna kopia bieżącego stanu odblokowuje – plik zawiera nową kwotę i cenę lokalną
  await saveMode(page, 'ok')
  await step1.click()
  await expect(step2).toBeEnabled()
  const fresh = await written(page)
  expect(fresh.raw[0].data.amount).toBe(300)
  expect(fresh.prices).toHaveLength(1)
  await page.reload()
  await expect(step2).toBeEnabled()
  await step2.click()
  await expect(card).toContainText('Nadano identyfikatory: 1.')
})

test('#135: zmiana treści wiersza źródłowego pod tym samym kluczem w drugiej karcie blokuje nadanie identyfikatorów w pierwszej', async ({ page, context }) => {
  const RAW = { key: `${A.key}:cash:1`, account: A.key, kind: 'cash', data: { amount: 200 } }
  await start(page, { ...data(), raw: [RAW] })
  const card = page.locator('#aktywa-kwotowe')
  const step2 = card.getByRole('button', { name: /2\. Nadaj identyfikatory/ })
  await saveMode(page, 'ok')
  await card.getByRole('button', { name: /1\. Pobierz kopię danych/ }).click()
  await expect(step2).toBeEnabled()
  const second = await context.newPage()
  await second.goto('./')
  await seed(second, { raw: [{ ...RAW, data: { amount: 300 } }] })
  await second.close()
  await page.reload()
  await expect(step2).toBeDisabled()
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
    await preview.getByRole('button', { name: 'Przywróć i zastąp dane' }).click()
    await expect(preview).toHaveCount(0)
    const after = await state(page, SKIP)
    for (const t of ['tx', 'accounts', 'raw', 'snapshots', 'prices', 'losses', 'issues', 'valuations']) expect(after[t], `tabela ${t}`).toEqual(good[t])
    expect(after.meta.find(m => m.key === 'pitRate'), 'ustawienie spoza kopii wraca do wartości domyślnej').toBeUndefined()
    await page.reload()
    await expect(page.locator('.app')).toBeVisible()
    expect(await state(page, SKIP)).toEqual(after)
  })

  /** Bazy tymczasowe próbnego odtworzenia, które zostały w przeglądarce. */
  const trialDbs = (page: import('@playwright/test').Page) => page.evaluate(async () => (await indexedDB.databases()).map(d => d.name ?? '').filter(n => n.startsWith('portfel-proba-')))
  const exported = async (page: import('@playwright/test').Page) => {
    await saveMode(page, 'ok')
    await page.getByRole('button', { name: 'Eksportuj dane' }).click()
    const f = await written(page)
    delete f.exportedAt
    return f
  }

  test('korekta z datą null: komunikat wskazuje wpis i pole, pełny eksport przed i po bez różnic', async ({ page }) => {
    await start(page, data())
    await tab(page, /Więcej/)
    const before = await exported(page)
    const dialogs: string[] = []
    page.on('dialog', d => { dialogs.push(d.message()); void d.accept() })
    await restoreInput(page).setInputFiles(file('korekta.json', JSON.stringify({ ...before, exportedAt: '2026-12-01T10:00:00.000Z', settings: { txEdits: { 'csv:a': { date: null } } } })))
    await expect.poll(() => dialogs.length).toBe(1)
    expect(dialogs[0]).toMatch(/korekta wpisu csv:a: .*date/)
    expect(await exported(page)).toEqual(before)
    expect(await trialDbs(page)).toEqual([])
  })

  test('osierocona korekta: ostrzeżenie w podglądzie, korekta zachowana po odtworzeniu i w ponownym eksporcie; po próbie nie zostaje baza tymczasowa', async ({ page }) => {
    await start(page, data())
    await tab(page, /Więcej/)
    const base = await exported(page)
    const edits = { 'csv:a': { amount: 350 }, 'csv:nie-ma-takiego': { amount: 5 } }
    await restoreInput(page).setInputFiles(file('osierocona.json', JSON.stringify({ ...base, exportedAt: '2026-12-01T10:00:00.000Z', settings: { txEdits: edits } })))
    const preview = page.locator('.card.warn', { hasText: 'Przywrócić kopię?' })
    await expect(preview.locator('#osierocone-korekty')).toContainText('Korekty bez wpisu w kopii: 1.')
    await preview.locator('#osierocone-korekty summary').click()
    await expect(preview.locator('#osierocone-korekty')).toContainText('csv:nie-ma-takiego')
    await expect(preview.locator('#osierocone-korekty')).not.toContainText('csv:a')
    await preview.getByRole('button', { name: 'Przywróć i zastąp dane' }).click()
    await expect(page.locator('#kopia-przywrocona')).toContainText('Kopia przywrócona')
    expect(await meta(page, 'txEdits')).toEqual(edits)
    expect((await exported(page)).settings.txEdits).toEqual(edits)
    expect(await trialDbs(page)).toEqual([])
  })

  test('wymuszony błąd zapisu próbnego: komunikat, dane i ustawienia na urządzeniu bez zmian, baza tymczasowa usunięta', async ({ page }) => {
    await start(page, { ...data(), meta: [{ key: 'pitRate', value: 0.32 }] })
    await tab(page, /Więcej/)
    const good = await exported(page)
    const before = await state(page)
    // zapis do bazy tymczasowej zawodzi w połowie (jak brak miejsca); aktywna baza działa normalnie
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: any[]) {
        if (this.transaction.db.name.startsWith('portfel-proba-') && this.name === 'accounts') throw new DOMException('brak miejsca (wymuszone w teście)', 'QuotaExceededError')
        return (put as any).apply(this, a)
      }
    })
    await restoreInput(page).setInputFiles(file('kopia.json', JSON.stringify({ ...good, exportedAt: '2026-12-01T10:00:00.000Z', tx: [good.tx[0]], settings: {} })))
    const preview = page.locator('.card.warn', { hasText: 'Przywrócić kopię?' })
    await preview.getByRole('button', { name: 'Przywróć i zastąp dane' }).click()
    await expect(preview).toContainText('Kopia nie przeszła próby na osobnych danych (zapis próbny)')
    await expect(preview).toContainText('Dane na urządzeniu bez zmian')
    expect(await state(page)).toEqual(before)
    expect(await trialDbs(page)).toEqual([])
    // po usunięciu przeszkody ta sama kopia daje się przywrócić
    await page.reload()
    await tab(page, /Więcej/)
    await restoreInput(page).setInputFiles(file('kopia.json', JSON.stringify({ ...good, exportedAt: '2026-12-01T10:00:00.000Z', tx: [good.tx[0]], settings: {} })))
    await preview.getByRole('button', { name: 'Przywróć i zastąp dane' }).click()
    await expect(page.locator('#kopia-przywrocona')).toBeVisible()
    expect((await state(page)).tx).toHaveLength(1)
    expect(await meta(page, 'pitRate')).toBeUndefined()
  })

  test('bez połączenia: brak kursów walut to uwaga przy odtworzeniu, a nie uszkodzony plik', async ({ page, net }) => {
    await start(page, data())
    await tab(page, /Więcej/)
    const good = await exported(page)
    const usd = { ...good.tx[1], id: 5, currency: 'USD', amount: 100, extId: 'csv:usd' }
    await restoreInput(page).setInputFiles(file('waluta.json', JSON.stringify({ ...good, exportedAt: '2026-12-01T10:00:00.000Z', tx: [...good.tx, usd] })))
    await page.locator('.card.warn', { hasText: 'Przywrócić kopię?' }).getByRole('button', { name: 'Przywróć i zastąp dane' }).click()
    const done = page.locator('#kopia-przywrocona')
    await expect(done).toContainText('Uwagi, które nie są wadą pliku')
    await expect(done).toContainText(/kurs/i)
    expect((await state(page)).tx.map(t => t.currency)).toEqual(['PLN', 'PLN', 'USD'])
    expect(net.external.some(u => u.includes('api.nbp.pl')), 'próba pobrania kursu została zablokowana przez test').toBe(true)
    expect(await trialDbs(page)).toEqual([])
  })

  test('pozostałość po przerwanej próbie (zamknięta karta) znika przy następnym uruchomieniu', async ({ page }) => {
    await start(page, data())
    const make = (name: string) => page.evaluate(name => new Promise<void>((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => { r.result.close(); res() }; r.onerror = () => rej(r.error) }), name)
    await make(`portfel-proba-${NOW.getTime() - 11 * 60_000}-stara`)
    await make(`portfel-proba-${NOW.getTime()}-swieza`)
    await page.reload()
    await expect(page.locator('.app')).toBeVisible()
    await expect.poll(() => trialDbs(page)).toEqual([expect.stringMatching(/-swieza$/)])
  })

  test('plik kopii wskazany, zanim aplikacja skończy liczyć duży portfel: podgląd nie znika', async ({ page }) => {
    const rows = [...Array(3000)].map((_, i) => ({ id: i + 10, ...tx(A.key, `20${16 + (i % 10)}-${String(i % 12 + 1).padStart(2, '0')}-${String(i % 28 + 1).padStart(2, '0')}`, 'DEPOSIT', { amount: 10, source: 'csv', extId: 'csv:d' + i }) }))
    await start(page, { accounts: [A], tx: rows })
    await tab(page, /Więcej/)
    await restoreInput(page).setInputFiles(file('kopia.json', JSON.stringify({ app: 'portfel', version: 2, exportedAt: '2026-12-01T10:00:00.000Z', settings: {}, tx: [rows[0]], accounts: [A], raw: [], snapshots: [], prices: [], losses: [], issues: [], valuations: [] })))
    const preview = page.locator('.card.warn', { hasText: 'Przywrócić kopię?' })
    await expect(preview).toBeVisible()
    // karta stanu kopii pojawia się dopiero z policzonym modelem – podgląd ma wtedy nadal być na ekranie
    await expect(page.locator('#stan-kopii')).toBeVisible()
    await expect(page.locator('header')).not.toContainText('liczę')
    await expect(preview).toBeVisible()
    expect((await state(page)).tx).toHaveLength(3000)
  })
})

