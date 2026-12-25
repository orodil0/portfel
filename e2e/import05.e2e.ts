/** 05: zamykanie wpisów rejestru, podgląd różnic kopii, strefa ryzyka, błędy wierszy CSV. Dane fikcyjne. */
import { strToU8, zipSync } from 'fflate'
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
  // #230: ten sam błędny plik wraca pod tą samą nazwą – sprawa wraca do otwartych, także po odświeżeniu; kolejna próba nie tworzy duplikatu
  await importFiles(page, [{ name: 'zly.csv', text: BAD }])
  await expect(page.locator('[data-row-fail="zly.csv"]')).toBeVisible()
  await expect.poll(async () => (await read(page, 'issues')).map(x => x.status)).toEqual(['open'])
  expect((await read(page, 'issues'))[0].history.map((h: any) => h.status)).toEqual(['open', 'fixed', 'open'])
  expect(await read(page, 'tx')).toHaveLength(2)
  await page.reload()
  await tab(page, /Transakcje/)
  await expect(page.getByRole('heading', { name: 'Do poprawy (1)' })).toBeVisible()
  await importFiles(page, [{ name: 'zly.csv', text: BAD }])
  await expect(page.locator('[data-row-fail="zly.csv"]')).toBeVisible()
  const again = await read(page, 'issues')
  expect(again.map(x => [x.status, x.history.length])).toEqual([['open', 3]])
  expect(await read(page, 'tx')).toHaveLength(2)
})

test('#230: poprawny plik z innego miesiąca pod tą samą nazwą nie zamyka sprawy błędnego pliku', async ({ page }) => {
  await start(page, {})
  await importFiles(page, [{ name: 'eksport.csv', text: BAD }])
  await expect(page.locator('[data-row-fail="eksport.csv"]')).toBeVisible()
  await importFiles(page, [{ name: 'eksport.csv', text: HEAD + '2026-04-02;D;A;DEPOSIT;;;;PLN;;700;;;\n' }])
  await expect(page.getByText(/1 nowych transakcji/)).toBeVisible()
  expect((await read(page, 'tx')).map(t => t.date.slice(0, 7))).toEqual(['2026-04'])
  const [i] = await read(page, 'issues')
  expect([i.status, i.history.length]).toEqual(['open', 1])
  await page.reload()
  await tab(page, /Transakcje/)
  await expect(page.getByRole('heading', { name: 'Do poprawy (1)' })).toBeVisible()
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

test('#230: poprawiony plik wskazany z komunikatu pyta o rachunek – po zapisaniu operacji sprawa błędnego pliku się zamyka', async ({ page }) => {
  await start(page, { accounts: [acc(1, 'Pierwszy')] })
  await importFiles(page, [{ name: 'zly.csv', text: BAD }])
  const fail = page.locator('[data-row-fail="zly.csv"]')
  await expect(fail).toBeVisible()
  await fail.locator('[data-fixed-file]').setInputFiles({ name: 'dobry.csv', mimeType: 'text/csv', buffer: Buffer.from(GOOD, 'utf8') })
  const held = page.locator('.held').first()
  await expect(held).toBeVisible()
  // pytanie o rachunek: nic nie zapisano, sprawa nadal otwarta
  expect(await read(page, 'tx')).toHaveLength(0)
  expect((await read(page, 'issues')).map(i => i.status)).toEqual(['open'])
  await held.locator('select').selectOption('Test|1')
  await held.getByRole('button', { name: 'Zaimportuj' }).click()
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  await expect.poll(async () => (await read(page, 'issues')).map(i => i.status)).toEqual(['fixed'])
  expect((await read(page, 'issues'))[0].history.at(-1).why).toBe('poprawione: ponowny import nie zgłasza problemu')
})

/** #239: poprawka A („dobry.csv”) czeka na wybór rachunku; powiązanie z błędnym plikiem dotyczy tego konkretnego pliku, nie jego nazwy. */
/** Drugi plik też pyta o rachunek (nowy rachunek X 9) – jego zatwierdzenie nie może zamknąć cudzej sprawy. */
const OTHER = HEAD + '2026-04-02;X;9;DEPOSIT;;;;PLN;;700;;;\n'
async function waitingFix(page: import('@playwright/test').Page) {
  await start(page, { accounts: [acc(1, 'Pierwszy')] })
  await importFiles(page, [{ name: 'zly.csv', text: BAD }])
  await page.locator('[data-row-fail="zly.csv"] [data-fixed-file]').setInputFiles({ name: 'dobry.csv', mimeType: 'text/csv', buffer: Buffer.from(GOOD, 'utf8') })
  await expect(page.locator('.held').first()).toBeVisible()
}
const issueStates = async (page: import('@playwright/test').Page) => (await read(page, 'issues')).filter(i => i.level === 'error').map(i => i.status)

for (const c of [
  { name: 'poprawka nadal czeka, inny plik o tej samej nazwie', before: async () => {}, other: 'dobry.csv', cards: 2 },
  { name: '„Zamknij” w wyniku importu, potem inny plik o tej samej nazwie', before: async (page: import('@playwright/test').Page) => { await page.getByRole('button', { name: 'Zamknij', exact: true }).click() }, other: 'dobry.csv', cards: 1 },
  { name: '„Zamknij”, potem plik o innej nazwie', before: async (page: import('@playwright/test').Page) => { await page.getByRole('button', { name: 'Zamknij', exact: true }).click() }, other: 'kwiecien.csv', cards: 1 },
  { name: '„Anuluj” na karcie pytania o rachunek, potem inny plik o tej samej nazwie', before: async (page: import('@playwright/test').Page) => { await page.locator('.held').first().getByRole('button', { name: /Anuluj/ }).click() }, other: 'dobry.csv', cards: 1 },
]) test(`#239: ${c.name} – sprawa błędnego pliku zostaje otwarta`, async ({ page }) => {
  await waitingFix(page)
  await c.before(page)
  if (c.cards === 1) await expect(page.locator('.held')).toHaveCount(0)
  await importFiles(page, [{ name: c.other, text: OTHER }])
  // karta drugiego pliku jest ostatnia; karta poprawki zostaje tylko wtedy, gdy nadal czeka
  await expect(page.locator('.held')).toHaveCount(c.cards)
  const second = page.locator('.held').last()
  await second.locator('select').selectOption('Test|1')
  await second.getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/1 nowych transakcji/)).toBeVisible()
  // zapisano tylko operację z drugiego pliku; poprawki nikt nie zatwierdził
  expect((await read(page, 'tx')).map(t => t.amount)).toEqual([700])
  expect(await issueStates(page)).toEqual(['open'])
  await page.reload()
  await tab(page, /Transakcje/)
  await expect(page.getByRole('heading', { name: 'Do poprawy (1)' })).toBeVisible()
})

test('#239: poprawka czeka, wchodzi inny plik o tej samej nazwie, a potem poprawka zostaje zatwierdzona – dopiero wtedy sprawa się zamyka', async ({ page }) => {
  await waitingFix(page)
  await importFiles(page, [{ name: 'dobry.csv', text: OTHER }])
  await expect(page.locator('.held')).toHaveCount(2)
  const second = page.locator('.held').last()
  await second.locator('select').selectOption('Test|1')
  await second.getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/1 nowych transakcji/)).toBeVisible()
  expect(await issueStates(page)).toEqual(['open'])
  const held = page.locator('.held').first()
  await held.locator('select').selectOption('Test|1')
  await held.getByRole('button', { name: 'Zaimportuj' }).click()
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(3)
  await expect.poll(() => issueStates(page)).toEqual(['fixed'])
})

/** #240: dwa różne błędne pliki o tej samej nazwie mają osobne sprawy i osobne karty. */
const BAD_B = HEAD + '2026-05-02;D;A;SELL;XYZ;;10;PLN;;100;;;\n'
const wholeFile = async (page: import('@playwright/test').Page) => (await read(page, 'issues')).filter(i => i.account === undefined).map(i => i.status)

test('#240: A pominięty, potem inny błędny plik pod tą samą nazwą – druga sprawa jest otwarta, także po odświeżeniu; ponownie A nie zmienia decyzji', async ({ page }) => {
  await start(page, DATA)
  await importFiles(page, [{ name: 'eksport.csv', text: BAD }])
  await expect(page.locator('[data-row-fail="eksport.csv"]')).toHaveCount(1)
  await tab(page, /Transakcje/)
  await page.locator('.issue').getByRole('button', { name: 'Pomiń' }).click()
  await expect.poll(() => wholeFile(page)).toEqual(['ignored'])
  await importFiles(page, [{ name: 'eksport.csv', text: BAD_B }])
  await expect.poll(() => wholeFile(page)).toEqual(['ignored', 'open'])
  await importFiles(page, [{ name: 'eksport.csv', text: BAD }])
  await expect(page.getByText(/eksport\.csv: nie zaimportowano/).last()).toBeVisible()
  expect(await wholeFile(page)).toEqual(['ignored', 'open'])
  await page.reload()
  await tab(page, /Transakcje/)
  await expect(page.getByRole('heading', { name: 'Do poprawy (1)' })).toBeVisible()
})

test('#240: A i B pod tą samą nazwą, poprawka wskazana dla B – sprawa A zostaje otwarta i zachowuje swoją kartę', async ({ page }) => {
  await start(page, {})
  await importFiles(page, [{ name: 'eksport.csv', text: BAD }])
  await importFiles(page, [{ name: 'eksport.csv', text: BAD_B }])
  const cards = page.locator('[data-row-fail="eksport.csv"]')
  await expect(cards).toHaveCount(2)
  expect(await wholeFile(page)).toEqual(['open', 'open'])
  // karta B to ta z wierszem sprzedaży XYZ (jeden błąd); karta A ma dwa błędy
  const cardB = cards.filter({ has: page.locator('[data-row-error]') }).filter({ hasNot: page.locator('[data-row-error]').nth(1) })
  await expect(cardB).toHaveCount(1)
  await cardB.locator('[data-fixed-file]').setInputFiles({ name: 'eksport.csv', mimeType: 'text/csv', buffer: Buffer.from(HEAD + '2026-05-02;D;A;DEPOSIT;;;;PLN;;100;;;\n', 'utf8') })
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(1)
  await expect.poll(() => wholeFile(page)).toEqual(['open', 'fixed'])
  await expect(cards).toHaveCount(1)
  await expect(cards.locator('[data-row-error]')).toHaveCount(2)
  await page.reload()
  await tab(page, /Transakcje/)
  await expect(page.getByRole('heading', { name: 'Do poprawy (1)' })).toBeVisible()
})

test('#240: poprawka, która sama ma błąd, a potem dobra – zamknięte są obie sprawy', async ({ page }) => {
  await start(page, {})
  await importFiles(page, [{ name: 'eksport.csv', text: BAD }])
  await page.locator('[data-row-fail="eksport.csv"] [data-fixed-file]').setInputFiles({ name: 'poprawka.csv', mimeType: 'text/csv', buffer: Buffer.from(BAD_B, 'utf8') })
  const next = page.locator('[data-row-fail="poprawka.csv"]')
  await expect(next).toBeVisible()
  await expect(page.locator('[data-row-fail="eksport.csv"]')).toHaveCount(0)
  await expect.poll(() => wholeFile(page)).toEqual(['open', 'open'])
  await next.locator('[data-fixed-file]').setInputFiles({ name: 'poprawka2.csv', mimeType: 'text/csv', buffer: Buffer.from(GOOD, 'utf8') })
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  await expect.poll(() => wholeFile(page)).toEqual(['fixed', 'fixed'])
})

test('#240: trzy kolejne błędne poprawki, obok niezależny błędny plik – udana poprawka zamyka tylko swój łańcuch', async ({ page }) => {
  await start(page, {})
  // niezależna sprawa: inny błędny plik pod tą samą nazwą, którego nikt nie poprawia
  await importFiles(page, [{ name: 'eksport.csv', text: BAD_B }])
  await importFiles(page, [{ name: 'eksport.csv', text: BAD }])
  const cards = page.locator('[data-row-fail]')
  await expect(cards).toHaveCount(2)
  const bad = (n: number) => HEAD + `2026-03-0${n};D;A;BUY;ABC;;10;PLN;;100;;;\n2026-03-1${n};D;A;BUY;ABC;x;10;PLN;;100;;;\n`
  // karta pliku A ma dwa błędy; każda kolejna poprawka też ma dwa, pod tą samą nazwą co niezależny plik
  let chain = cards.filter({ has: page.locator('[data-row-error]').nth(1) })
  for (const n of [5, 6, 7]) {
    await expect(chain).toHaveCount(1)
    await chain.locator('[data-fixed-file]').setInputFiles({ name: 'eksport.csv', mimeType: 'text/csv', buffer: Buffer.from(bad(n), 'utf8') })
    await expect(chain.locator('[data-row-error]').first()).toHaveText(new RegExp(`Wiersz 2 ·`))
    await expect.poll(async () => (await wholeFile(page)).length).toBe(n - 2)
  }
  expect(await wholeFile(page)).toEqual(['open', 'open', 'open', 'open', 'open'])
  await expect(cards).toHaveCount(2)
  await chain.locator('[data-fixed-file]').setInputFiles({ name: 'eksport.csv', mimeType: 'text/csv', buffer: Buffer.from(GOOD, 'utf8') })
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  // zamknięte: A i trzy błędne poprawki; niezależny plik (pierwszy wpis) zostaje otwarty i ma swoją kartę
  await expect.poll(() => wholeFile(page)).toEqual(['open', 'fixed', 'fixed', 'fixed', 'fixed'])
  await expect(cards).toHaveCount(1)
  await expect(cards.locator('[data-row-error]')).toHaveCount(1)
  await page.reload()
  expect(await wholeFile(page)).toEqual(['open', 'fixed', 'fixed', 'fixed', 'fixed'])
})

/** #242: A ma błąd, poprawka B też; lista wcześniejszych prób nie ginie przy ponownym zwykłym imporcie, a sukces zdejmuje wszystkie karty łańcucha. */
type P = import('@playwright/test').Page
const fixFrom = (page: P, card: string, name: string, text: string) =>
  page.locator(`[data-row-fail="${card}"] [data-fixed-file]`).setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(text, 'utf8') })
/** A (a.csv) błędny, poprawka B (b.csv) też błędna: dwie otwarte sprawy, jedna karta (B). */
async function aThenB(page: P, seed: Parameters<typeof start>[1] = {}) {
  await start(page, seed)
  await importFiles(page, [{ name: 'a.csv', text: BAD }])
  await fixFrom(page, 'a.csv', 'b.csv', BAD_B)
  await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(1)
  await expect(page.locator('[data-row-fail="a.csv"]')).toHaveCount(0)
  await expect.poll(() => wholeFile(page)).toEqual(['open', 'open'])
}
const settled = async (page: P, states: string[], cards: number, tx: number) => {
  await expect.poll(() => wholeFile(page)).toEqual(states)
  await expect(page.locator('[data-row-fail]')).toHaveCount(cards)
  // karta znika już na początku importu poprawki, więc na operacje trzeba poczekać osobno
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(tx)
  await page.reload()
  expect(await wholeFile(page)).toEqual(states)
}

test('#242: po B ponownie B zwykłym importem, potem dobra poprawka C – obie sprawy zamknięte, bez kart', async ({ page }) => {
  await aThenB(page)
  await importFiles(page, [{ name: 'b.csv', text: BAD_B }])
  await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(1)
  expect(await wholeFile(page)).toEqual(['open', 'open'])
  await fixFrom(page, 'b.csv', 'c.csv', GOOD)
  await settled(page, ['fixed', 'fixed'], 0, 2)
})

test('#242: samo ponowienie B, bez C – obie sprawy otwarte, karta B', async ({ page }) => {
  await aThenB(page)
  await importFiles(page, [{ name: 'b.csv', text: BAD_B }])
  await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(1)
  await settled(page, ['open', 'open'], 1, 0)
})

test('#242: po B ponownie A (karta A wraca), potem C z karty B – obie sprawy zamknięte i obie karty znikają', async ({ page }) => {
  await aThenB(page)
  await importFiles(page, [{ name: 'a.csv', text: BAD }])
  await expect(page.locator('[data-row-fail]')).toHaveCount(2)
  await fixFrom(page, 'b.csv', 'c.csv', GOOD)
  await settled(page, ['fixed', 'fixed'], 0, 2)
})

test('#242: po B ponownie B, a poprawka C pyta o rachunek – po zatwierdzeniu obie sprawy zamknięte, bez kart', async ({ page }) => {
  await aThenB(page, { accounts: [acc(1, 'Pierwszy')] })
  await importFiles(page, [{ name: 'b.csv', text: BAD_B }])
  await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(1)
  await fixFrom(page, 'b.csv', 'c.csv', GOOD)
  const held = page.locator('.held')
  await expect(held).toHaveCount(1)
  expect(await wholeFile(page)).toEqual(['open', 'open'])
  await held.locator('select').selectOption('Test|1')
  await held.getByRole('button', { name: 'Zaimportuj' }).click()
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  await settled(page, ['fixed', 'fixed'], 0, 2)
})

test('#242: jak wyżej, obok inny błędny plik o nazwie B – jego sprawa zostaje otwarta z własną kartą', async ({ page }) => {
  await aThenB(page)
  const OTHER_B = HEAD + '2026-06-02;D;A;BUY;QQQ;;10;PLN;;100;;;\n2026-06-03;D;A;BUY;QQQ;;11;PLN;;100;;;\n2026-06-04;D;A;BUY;QQQ;;12;PLN;;100;;;\n'
  await importFiles(page, [{ name: 'b.csv', text: OTHER_B }])
  await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(2)
  await importFiles(page, [{ name: 'b.csv', text: BAD_B }])
  await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(2)
  // karta poprawki B ma jeden błąd, karta niezależnego pliku trzy
  const cardB = page.locator('[data-row-fail="b.csv"]').filter({ hasNot: page.locator('[data-row-error]').nth(1) })
  await expect(cardB).toHaveCount(1)
  await cardB.locator('[data-fixed-file]').setInputFiles({ name: 'c.csv', mimeType: 'text/csv', buffer: Buffer.from(GOOD, 'utf8') })
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  await expect.poll(() => wholeFile(page)).toEqual(['fixed', 'fixed', 'open'])
  await expect(page.locator('[data-row-fail]')).toHaveCount(1)
  await expect(page.locator('[data-row-fail="b.csv"] [data-row-error]')).toHaveCount(3)
})

test('#242: „Anuluj” na pytaniu o rachunek przy poprawce – sprawy zostają otwarte, a karta błędnego pliku wraca', async ({ page }) => {
  await aThenB(page, { accounts: [acc(1, 'Pierwszy')] })
  await fixFrom(page, 'b.csv', 'c.csv', GOOD)
  const held = page.locator('.held')
  await expect(held).toHaveCount(1)
  await expect(page.locator('[data-row-fail]')).toHaveCount(0)
  await held.getByRole('button', { name: /Anuluj/ }).click()
  await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(1)
  expect(await wholeFile(page)).toEqual(['open', 'open'])
  expect(await read(page, 'tx')).toHaveLength(0)
  // karta nadal pamięta łańcuch: dobra poprawka zamyka obie sprawy
  await fixFrom(page, 'b.csv', 'c.csv', GOOD)
  await page.locator('.held').locator('select').selectOption('Test|1')
  await page.locator('.held').getByRole('button', { name: 'Zaimportuj' }).click()
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  await expect.poll(() => wholeFile(page)).toEqual(['fixed', 'fixed'])
  await expect(page.locator('[data-row-fail]')).toHaveCount(0)
})

/** #242 (uzupełnienie): A, z jego karty błędny B, z karty B poprawka C, która pyta o rachunek. */
async function cAsks(page: P) {
  await aThenB(page, { accounts: [acc(1, 'Pierwszy')] })
  await fixFrom(page, 'b.csv', 'c.csv', GOOD)
  await expect(page.locator('.held')).toHaveCount(1)
  await expect(page.locator('[data-row-fail]')).toHaveCount(0)
}
const confirmHeld = async (page: P) => {
  await page.locator('.held').last().locator('select').selectOption('Test|1')
  await page.locator('.held').last().getByRole('button', { name: 'Zaimportuj' }).click()
}

test('#242: w trakcie pytania o C ponownie B, „Anuluj” C, potem C z karty B – obie sprawy zamknięte, bez kart', async ({ page }) => {
  await cAsks(page)
  await importFiles(page, [{ name: 'b.csv', text: BAD_B }])
  await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(1)
  await page.locator('.held').getByRole('button', { name: /Anuluj/ }).click()
  await expect(page.locator('.held')).toHaveCount(0)
  await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(1)
  await fixFrom(page, 'b.csv', 'c.csv', GOOD)
  await expect(page.locator('.held')).toHaveCount(1)
  await confirmHeld(page)
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  await settled(page, ['fixed', 'fixed'], 0, 2)
})

test('#242: w trakcie pytania o C ponownie B i zatwierdzone C – obie sprawy zamknięte, bez kart', async ({ page }) => {
  await cAsks(page)
  await importFiles(page, [{ name: 'b.csv', text: BAD_B }])
  await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(1)
  await confirmHeld(page)
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  await settled(page, ['fixed', 'fixed'], 0, 2)
})

test('#242: w trakcie pytania o C ponownie B, z nowej karty B zatwierdzona poprawka D, potem „Anuluj” C – obie sprawy zamknięte, karta B nie wraca', async ({ page }) => {
  await cAsks(page)
  await importFiles(page, [{ name: 'b.csv', text: BAD_B }])
  await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(1)
  await fixFrom(page, 'b.csv', 'd.csv', GOOD)
  await expect(page.locator('.held')).toHaveCount(2)
  await confirmHeld(page)
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  await expect.poll(() => wholeFile(page)).toEqual(['fixed', 'fixed'])
  await expect(page.locator('.held')).toHaveCount(1)
  await page.locator('.held').getByRole('button', { name: /Anuluj/ }).click()
  await expect(page.locator('.held')).toHaveCount(0)
  await settled(page, ['fixed', 'fixed'], 0, 2)
})

test('#242: w trakcie pytania o C ponownie A, „Anuluj” C, potem C z karty B – obie sprawy zamknięte, bez kart', async ({ page }) => {
  await cAsks(page)
  await importFiles(page, [{ name: 'a.csv', text: BAD }])
  await expect(page.locator('[data-row-fail="a.csv"]')).toHaveCount(1)
  await page.locator('.held').getByRole('button', { name: /Anuluj/ }).click()
  await expect(page.locator('[data-row-fail]')).toHaveCount(2)
  await fixFrom(page, 'b.csv', 'c.csv', GOOD)
  await expect(page.locator('.held')).toHaveCount(1)
  await confirmHeld(page)
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(2)
  await settled(page, ['fixed', 'fixed'], 0, 2)
})

/** #243: zakończona wcześniej poprawka nie zamyka sprawy otwartej później. */
const GOOD_D = HEAD + '2026-05-02;D;A;DEPOSIT;;;;PLN;;70;;;\n'
const cardA = (page: P) => page.locator('[data-row-fail="a.csv"]')
/** A → błędny B; ponownie A i dobra poprawka C z karty A (A poprawiony, B otwarty); potem ponownie A – obie sprawy otwarte. */
async function reopenedByImport(page: P) {
  await aThenB(page)
  await importFiles(page, [{ name: 'a.csv', text: BAD }])
  await fixFrom(page, 'a.csv', 'c.csv', GOOD)
  await expect.poll(() => wholeFile(page)).toEqual(['fixed', 'open'])
  await importFiles(page, [{ name: 'a.csv', text: BAD }])
  await expect.poll(() => wholeFile(page)).toEqual(['open', 'open'])
  await expect(cardA(page)).toHaveCount(1)
}

test('#243: poprawka B nie zamyka ponownie otwartej sprawy A – karta A zostaje', async ({ page }) => {
  await reopenedByImport(page)
  await fixFrom(page, 'b.csv', 'd.csv', GOOD_D)
  await expect.poll(() => wholeFile(page)).toEqual(['open', 'fixed'])
  await expect(page.locator('[data-row-fail]')).toHaveCount(1)
  await expect(cardA(page)).toHaveCount(1)
  await page.reload()
  expect(await wholeFile(page)).toEqual(['open', 'fixed'])
  expect((await read(page, 'issues')).find(i => i.file === 'a.csv')!.history.map((h: { status: string }) => h.status)).toEqual(['open', 'fixed', 'open'])
  expect(await read(page, 'tx')).toHaveLength(3)
})

test('#243: poprawka wstrzymana przed ponownym błędem A, zatwierdzona po nim – A zostaje otwarta', async ({ page }) => {
  await aThenB(page, { accounts: [acc(1, 'Pierwszy')] })
  await fixFrom(page, 'b.csv', 'd.csv', GOOD_D)
  const held = page.locator('.held')
  await expect(held).toHaveCount(1)
  // w trakcie pytania: A poprawiona z karty w rejestrze i otwarta ponownie – to już inne otwarcie niż w chwili wskazania D
  await tab(page, /Transakcje/)
  const a = page.locator('.issue', { hasText: 'a.csv' })
  await a.getByRole('button', { name: 'Pomiń' }).click()
  await page.locator('.card', { hasText: 'Do poprawy' }).getByRole('combobox').first().selectOption('all')
  await a.getByRole('button', { name: 'Otwórz ponownie' }).click()
  await expect.poll(() => wholeFile(page)).toEqual(['open', 'open'])
  await tab(page, /Pulpit/)
  await held.locator('select').selectOption('Test|1')
  await held.getByRole('button', { name: 'Zaimportuj' }).click()
  await expect.poll(async () => (await read(page, 'tx')).length).toBe(1)
  await expect.poll(() => wholeFile(page)).toEqual(['open', 'fixed'])
})

/** #243: sprawa A pominięta w chwili wskazania poprawki, a potem otwarta ponownie – poprawka B jej nie zamyka. */
for (const held of [false, true]) {
  test(`#243: A pominięta przed wskazaniem poprawki B${held ? ', potem D czeka na rachunek' : ''}, otwarta ponownie – zostaje otwarta z kartą`, async ({ page }) => {
    // rachunek zgodny z plikiem: import nie pyta o rachunek; inny: poprawka D czeka na wybór
    await start(page, { accounts: [held ? acc(1, 'Pierwszy') : acc(1, 'Pierwszy', { key: 'D|A', broker: 'D' })] })
    await importFiles(page, [{ name: 'a.csv', text: BAD }])
    await tab(page, /Transakcje/)
    await page.locator('.issue', { hasText: 'a.csv' }).getByRole('button', { name: 'Pomiń' }).click()
    await expect.poll(() => wholeFile(page)).toEqual(['ignored'])
    await tab(page, /Pulpit/)
    await fixFrom(page, 'a.csv', 'b.csv', BAD_B)
    await expect(page.locator('[data-row-fail="b.csv"]')).toHaveCount(1)
    const reopen = async () => {
      await tab(page, /Transakcje/)
      await page.locator('.card', { hasText: 'Do poprawy' }).getByRole('combobox').first().selectOption('all')
      await page.locator('.issue', { hasText: 'a.csv' }).getByRole('button', { name: 'Otwórz ponownie' }).click()
      await expect.poll(() => wholeFile(page)).toEqual(['open', 'open'])
      await tab(page, /Pulpit/)
    }
    if (!held) await reopen()
    await fixFrom(page, 'b.csv', 'd.csv', GOOD_D)
    if (held) {
      await expect(page.locator('.held')).toHaveCount(1)
      await reopen()
      await page.locator('.held select').selectOption('Test|1')
      await page.locator('.held').getByRole('button', { name: 'Zaimportuj' }).click()
    }
    await expect.poll(() => wholeFile(page)).toEqual(['open', 'fixed'])
    await expect(page.getByText(/sprawa pliku a\.csv pozostała otwarta/)).toBeVisible()
  })
}

test('#243: stary wpis bez historii nadal zamyka się poprawką z jego karty', async ({ page }) => {
  await start(page)
  await importFiles(page, [{ name: 'a.csv', text: BAD }])
  await page.evaluate(() => new Promise<void>((res, rej) => {
    const rq = indexedDB.open('portfel')
    rq.onsuccess = () => {
      const d = rq.result, t = d.transaction('issues', 'readwrite'), s = t.objectStore('issues'), all = s.getAll()
      all.onsuccess = () => { for (const i of all.result) { delete i.history; s.put(i) } }
      t.oncomplete = () => { d.close(); res() }; t.onerror = () => rej(t.error)
    }
  }))
  await fixFrom(page, 'a.csv', 'c.csv', GOOD)
  await settled(page, ['fixed'], 0, 2)
})

test('#245: nieudany odczyt przy wskazaniu poprawki – import kończy się, sprawa i karta zostają, druga próba zamyka', async ({ page }) => {
  await start(page)
  await importFiles(page, [{ name: 'a.csv', text: BAD }])
  await expect(cardA(page)).toHaveCount(1)
  // jeden nieudany odczyt rejestru: pierwszy po wskazaniu poprawki to chwila otwarcia sprawy
  await page.evaluate(() => {
    const orig = IDBObjectStore.prototype.openCursor
    IDBObjectStore.prototype.openCursor = function (this: IDBObjectStore, ...a) {
      if (this.name === 'issues' && this.transaction.mode === 'readonly') { IDBObjectStore.prototype.openCursor = orig; throw new Error('wymuszona awaria') }
      return orig.apply(this, a)
    }
  })
  await fixFrom(page, 'a.csv', 'c.csv', GOOD)
  await expect(page.getByText(/sprawa pliku a\.csv pozostała otwarta/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Zamknij' })).toBeVisible()
  await expect(cardA(page)).toHaveCount(1)
  expect(await wholeFile(page)).toEqual(['open'])
  await fixFrom(page, 'a.csv', 'c.csv', GOOD)
  await settled(page, ['fixed'], 0, 2)
})

test('#245: nieprzewidziany błąd w środku listy plików – import kończy się i wymienia pominięte', async ({ page }) => {
  await start(page)
  await page.locator('input[type=file][multiple]').first().setInputFiles([{ name: 'c.csv', text: GOOD }, { name: 'boom.csv', text: GOOD }, { name: 'd.csv', text: GOOD_D }]
    .map(f => ({ name: f.name, mimeType: 'text/csv', buffer: Buffer.from(f.text, 'utf8') })))
  await expect(page.locator('.staged button.primary')).toBeEnabled()
  // awaria dopiero po wstępnym przejrzeniu plików, w trakcie samego importu
  await page.evaluate(() => {
    for (const k of ['text', 'arrayBuffer', 'slice'] as const) {
      const orig = File.prototype[k] as (...a: unknown[]) => unknown
      ;(File.prototype as any)[k] = function (this: File, ...a: unknown[]) {
        if (this.name !== 'boom.csv') return orig.apply(this, a)
        const e = { get message(): string { throw new Error('boom') } }
        if (k === 'slice') throw e
        return Promise.reject(e)
      }
    }
  })
  await page.locator('.staged button.primary').click()
  await expect(page.getByText(/boom\.csv: import przerwany nieoczekiwanym błędem\. Pominięte pliki: d\.csv\./)).toBeVisible()
  await expect(page.getByText(/Gotowe: 1 z 3/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Zamknij' })).toBeVisible()
})

/** #246: rejestr odrzuca zapis sprawy wskazanego pliku – komunikat nie może twierdzić, że wpis powstał. */
const rejectIssue = (page: P, file: string) => page.evaluate(file => {
  const orig = IDBObjectStore.prototype.add
  IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...a) {
    if (this.name === 'issues' && a[0]?.file === file) throw new Error('wymuszona awaria')
    return orig.apply(this, a)
  }
}, file)
/** Gdy nic na pewno nie zapisano – od razu ponów; przy niepewnym wyniku najpierw historia transakcji. */
const NOT_SAVED = /błędu nie udało się zapisać w rejestrze – wczytaj ten plik jeszcze raz/
const CHECK_FIRST = /błędu nie udało się zapisać w rejestrze – sprawdź w historii transakcji/
const issueFiles = async (page: P) => (await read(page, 'issues')).map(i => i.file).sort()

test('#246: nieudany zapis A – ostrzeżenie przy A, potwierdzenie przy B; ponowne A dopisuje wpis', async ({ page }) => {
  await start(page)
  await rejectIssue(page, 'a.csv')
  await importFiles(page, [{ name: 'a.csv', text: BAD }, { name: 'b.csv', text: BAD_B }])
  await expect(page.getByText(/a\.csv: nie zaimportowano/)).toContainText(NOT_SAVED)
  await expect(page.getByText(/b\.csv: nie zaimportowano/)).toContainText('wpis w Transakcje › Do poprawy')
  await expect(page.getByText(/Gotowe: 0 z 2/)).toContainText('szczegóły w Transakcje › Do poprawy')
  await expect(page.locator('[data-row-fail]')).toHaveCount(2)
  await page.reload()
  expect(await issueFiles(page)).toEqual(['b.csv'])
  await importFiles(page, [{ name: 'a.csv', text: BAD }])
  await expect(page.getByText(/a\.csv: nie zaimportowano/)).toContainText('wpis w Transakcje › Do poprawy')
  expect(await issueFiles(page)).toEqual(['a.csv', 'b.csv'])
})

for (const f of [{ name: 'a.csv', text: BAD }, { name: 'zepsuty.pdf', text: 'to nie jest PDF' }]) {
  test(`#246: tylko ${f.name}, zapis odrzucony – nic nie odsyła do pustego rejestru`, async ({ page }) => {
    await start(page)
    await rejectIssue(page, f.name)
    await importFiles(page, [f])
    await expect(page.getByText(f.name.endsWith('.pdf') ? CHECK_FIRST : NOT_SAVED)).toBeVisible()
    await expect(page.getByText(/Gotowe: 0 z 1/)).not.toContainText('Do poprawy')
    await expect(page.getByText(/wpis w Transakcje/)).toHaveCount(0)
    await page.reload()
    expect(await issueFiles(page)).toEqual([])
  })
}

test('#246: „Pomiń plik” w ręcznym mapowaniu przy nieudanym zapisie ostrzega', async ({ page }) => {
  await start(page)
  await rejectIssue(page, 'nieznany.csv')
  await importFiles(page, [{ name: 'nieznany.csv', text: 'x;y\n1;2\n' }])
  await page.getByRole('button', { name: /Pomiń/ }).click()
  await expect(page.getByText(/nieznany\.csv: pominięto/)).toContainText(NOT_SAVED)
  await page.reload()
  expect(await issueFiles(page)).toEqual([])
})

test('#246: po nieudanym zapisie poprawka C z karty importuje operacje i zdejmuje kartę', async ({ page }) => {
  await start(page)
  await rejectIssue(page, 'a.csv')
  await importFiles(page, [{ name: 'a.csv', text: BAD }])
  await expect(cardA(page)).toHaveCount(1)
  await fixFrom(page, 'a.csv', 'c.csv', GOOD)
  await settled(page, [], 0, 2)
})

test('#243: stary wpis bez historii, poprawka czeka na rachunek, sprawa otwarta ponownie – zostaje otwarta', async ({ page }) => {
  await start(page, { accounts: [acc(1, 'Pierwszy')] })
  await importFiles(page, [{ name: 'a.csv', text: BAD }])
  await page.evaluate(() => new Promise<void>((res, rej) => {
    const rq = indexedDB.open('portfel')
    rq.onsuccess = () => {
      const d = rq.result, t = d.transaction('issues', 'readwrite'), s = t.objectStore('issues'), all = s.getAll()
      all.onsuccess = () => { for (const i of all.result) { delete i.history; s.put(i) } }
      t.oncomplete = () => { d.close(); res() }; t.onerror = () => rej(t.error)
    }
  }))
  await fixFrom(page, 'a.csv', 'c.csv', GOOD)
  const held = page.locator('.held')
  await expect(held).toHaveCount(1)
  await tab(page, /Transakcje/)
  await page.locator('.issue', { hasText: 'a.csv' }).getByRole('button', { name: 'Pomiń' }).click()
  await page.locator('.card', { hasText: 'Do poprawy' }).getByRole('combobox').first().selectOption('all')
  await page.locator('.issue', { hasText: 'a.csv' }).getByRole('button', { name: 'Otwórz ponownie' }).click()
  await expect.poll(() => wholeFile(page)).toEqual(['open'])
  await tab(page, /Pulpit/)
  await importFiles(page, [{ name: 'a.csv', text: BAD }])
  await held.locator('select').selectOption('Test|1')
  await held.getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/sprawa pliku a\.csv pozostała otwarta/)).toBeVisible()
  await expect(cardA(page)).toHaveCount(1)
  await page.reload()
  expect(await wholeFile(page)).toEqual(['open'])
  expect(await read(page, 'tx')).toHaveLength(2)
})

/** Najmniejszy skoroszyt XLSX z jednym arkuszem bez operacji – aplikacja pyta o układ kolumn. */
const unknownXlsx = () => Buffer.from(zipSync(Object.fromEntries(Object.entries({
  '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
  '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  'xl/workbook.xml': '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Arkusz1" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>cokolwiek</t></is></c></row></sheetData></worksheet>',
}).map(([name, xml]) => [name, strToU8(xml)]))))

test('#246: „Pomiń plik” przy mapowaniu kolumn XLSX i nieudanym zapisie ostrzega', async ({ page }) => {
  await start(page)
  await rejectIssue(page, 'inny.xlsx')
  await page.locator('input[type=file][multiple]').first().setInputFiles({ name: 'inny.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: unknownXlsx() })
  await page.locator('.staged button.primary').click()
  await page.getByRole('button', { name: 'Pomiń plik' }).click()
  await expect(page.getByText(/inny\.xlsx: pominięto/)).toContainText(NOT_SAVED)
  await page.reload()
  expect(await issueFiles(page)).toEqual([])
})

test('#246: błąd po wyborze rachunku i nieudany zapis – najpierw historia transakcji', async ({ page }) => {
  await start(page, { accounts: [acc(1, 'Pierwszy')] })
  await importFiles(page, [{ name: 'c.csv', text: GOOD }])
  const held = page.locator('.held')
  await expect(held).toHaveCount(1)
  await rejectIssue(page, 'c.csv')
  await page.evaluate(() => {
    for (const k of ['add', 'put'] as const) {
      const orig = IDBObjectStore.prototype[k]
      IDBObjectStore.prototype[k] = function (this: IDBObjectStore, ...a: [any, IDBValidKey?]) {
        if (this.name === 'tx') throw new Error('wymuszona awaria zapisu')
        return orig.apply(this, a)
      }
    }
  })
  await held.locator('select').selectOption('Test|1')
  await held.getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/c\.csv: nie zaimportowano/)).toContainText(CHECK_FIRST)
  await page.reload()
  expect(await issueFiles(page)).toEqual([])
  expect(await read(page, 'tx')).toHaveLength(0)
})

test('#240 C: dwa nieczytelne pliki pod tą samą nazwą – dwie sprawy; użytkownik wybiera „ta sama” albo „nowa”, także po odświeżeniu', async ({ page }) => {
  await start(page, DATA)
  // nieczytelność wymuszona: odczyt pliku o tej nazwie kończy się błędem, a data zmiany jest stała
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = function () { return this.name === 'zly.csv' ? Promise.reject(new Error('nieczytelny')) : read.call(this) }
    Object.defineProperty(File.prototype, 'lastModified', { get: () => 0, configurable: true })
  })
  const bad = { name: 'zly.csv', text: 'x;y\n1;2\n' }
  await importFiles(page, [bad])
  await tab(page, /Transakcje/)
  await page.locator('.issue').getByRole('button', { name: 'Pomiń' }).click()
  await expect.poll(() => wholeFile(page)).toEqual(['ignored'])
  await importFiles(page, [bad])
  await expect.poll(() => wholeFile(page)).toEqual(['ignored', 'open'])
  await tab(page, /Transakcje/)
  await expect(page.locator('[data-maybe]')).toContainText('nie da się potwierdzić')
  await page.getByRole('button', { name: 'To ta sama sprawa' }).click()
  await expect.poll(() => wholeFile(page)).toEqual(['ignored'])
  await importFiles(page, [bad])
  await tab(page, /Transakcje/)
  await page.getByRole('button', { name: 'To nowa sprawa' }).click()
  await expect(page.locator('[data-maybe]')).toHaveCount(0)
  await page.reload()
  await tab(page, /Transakcje/)
  await expect(page.getByRole('heading', { name: 'Do poprawy (1)' })).toBeVisible()
  await expect(page.locator('[data-maybe]')).toHaveCount(0)
  expect(await wholeFile(page)).toEqual(['ignored', 'open'])
})
