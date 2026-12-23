/**
 * A12: testy ścieżek interfejsu, których dotyczą zalecenia 01, 02, 04 i 16 – zabezpieczenie przed podziałem App.tsx
 * i punkt wyjścia dla tych zaleceń. Sprawdzają obecne zachowanie. Dane fikcyjne.
 */
import { test, expect, start, tab, read, acc, tx } from './helpers'

const A = 'Test|1', B = 'Test|2'
const price = (symbol: string, p: number) => ({ symbol, price: p, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' })
const TWO = {
  accounts: [acc(1, 'Alfa'), acc(2, 'Beta')],
  tx: [tx(A, '2025-01-10', 'DEPOSIT', { amount: 5000 }), tx(A, '2025-01-15', 'BUY', { symbol: 'AAA.PL', quantity: 10, price: 100 }),
    tx(B, '2025-02-10', 'DEPOSIT', { amount: 3000 }), tx(B, '2025-02-15', 'BUY', { symbol: 'BBB.PL', quantity: 5, price: 200 })],
  prices: [price('AAA.PL', 120), price('BBB.PL', 210)],
}

test('01: nowa operacja trafia na rachunek z filtra listy; bez filtra przy dwóch rachunkach formularz wymaga wyboru', async ({ page }) => {
  await start(page, TWO)
  await tab(page, /Transakcje/)
  const filter = page.locator('.card.row select')
  const form = page.locator('.card.form')
  // bez filtra: brak rachunku domyślnego, zapis zablokowany do wyboru
  await page.getByRole('button', { name: '+ Dodaj' }).click()
  await expect(form.locator('h3')).toHaveText('Nowa transakcja')
  await expect(form.getByLabel('Rachunek')).toHaveValue('')
  await expect(form.locator('button.primary')).toBeDisabled()
  await form.getByRole('button', { name: 'Anuluj' }).click()
  // filtr na Beta: formularz otwiera się na Beta i tam zapisuje
  await filter.selectOption({ label: 'Beta' })
  await page.getByRole('button', { name: '+ Dodaj' }).click()
  await expect(form.locator('h3')).toHaveText('Nowa transakcja na: Beta')
  await expect(form.getByLabel('Rachunek')).toHaveValue(B)
  await form.getByLabel('Typ').selectOption('DEPOSIT')
  await form.locator('input[type=datetime-local]').fill('2026-04-01T10:00')
  await form.locator('input[type=number]').first().fill('777')
  await expect(form.locator('button.primary')).toHaveText('Zapisz na Beta')
  await form.locator('button.primary').click()
  await expect(page.locator('.card.saved')).toContainText('na Beta')
  const saved = (await read(page, 'tx')).filter(t => t.amount === 777)
  expect(saved.map(t => [t.account, t.type, t.amount])).toEqual([[B, 'DEPOSIT', 777]])
  // filtr rachunku został po powrocie z formularza
  await expect(filter).toHaveValue(B)
})

test('02: lista operacji – licznik, szukanie po symbolu, filtr rachunku, najnowsze na górze', async ({ page }) => {
  await start(page, TWO)
  await tab(page, /Transakcje/)
  const rows = page.locator('.card.list .row.tap')
  await expect(rows).toHaveCount(4)
  await expect(page.locator('main')).toContainText('Znaleziono 4 z 4 transakcji')
  await expect(rows.first()).toContainText('BBB.PL') // 15.02.2025 – najnowsza
  await expect(rows.last()).toContainText('Alfa') // 10.01.2025 – najstarsza
  await page.getByRole('searchbox', { name: 'Szukaj operacji' }).fill('aaa')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('AAA.PL')
  await expect(page.locator('main')).toContainText('Znaleziono 1 z 4 transakcji')
  await page.getByRole('searchbox', { name: 'Szukaj operacji' }).fill('')
  await page.locator('.card.row select').selectOption({ label: 'Beta' })
  await expect(rows).toHaveCount(2)
  for (const t of await rows.allInnerTexts()) expect(t).toContain('Beta')
})

test('04: wybór portfela i ukryte sekcje pulpitu zostają po zmianie zakładki i ponownym otwarciu; powrót z formularza w to samo miejsce listy', async ({ page }) => {
  await start(page, TWO)
  const scope = page.getByRole('toolbar', { name: 'Widok portfela' }).locator('select')
  await expect(scope).toHaveValue('*')
  await expect(page.locator('.toolbar-value')).toContainText('8250,00 zł') // 4000 + 1200 + 2000 + 1050
  const beta = await scope.locator('option', { hasText: 'Beta' }).first().getAttribute('value')
  await scope.selectOption(beta!)
  await expect(page.locator('.toolbar-value')).toContainText('3050,00 zł')
  // ukrycie sekcji „Aktualne pozycje” (widok Pozycje)
  await tab(page, /Pozycje/)
  const open = page.getByRole('heading', { name: /Aktualne pozycje/ })
  await expect(open).toBeVisible()
  await page.getByRole('button', { name: 'Układ widoku' }).click()
  await page.getByLabel(/Aktualne pozycje/).click() // zapis jest asynchroniczny – stan pola zmienia się po odczycie z bazy
  await expect(page.getByLabel(/Aktualne pozycje/)).not.toBeChecked()
  await page.getByRole('button', { name: 'Gotowe' }).click()
  await expect(open).toHaveCount(0)
  // zmiana zakładki i powrót
  await tab(page, /Podatek/)
  await tab(page, /Pozycje/)
  await expect(scope).toHaveValue(beta!)
  await expect(open).toHaveCount(0)
  // ponowne otwarcie aplikacji
  await page.reload()
  await expect(page.locator('.toolbar-value')).toContainText('3050,00 zł')
  await expect(scope).toHaveValue(beta!)
  await expect(page.getByRole('heading', { name: /Aktualne pozycje/ })).toHaveCount(0)
  // #04: filtr listy transakcji zostaje na czas sesji
  await tab(page, /Transakcje/)
  await page.locator('.card.row select').selectOption({ label: 'Beta' })
  await tab(page, /Portfel/)
  await tab(page, /Transakcje/)
  await expect(page.locator('.card.row select')).not.toHaveValue('')
})

test('04: Anuluj w formularzu operacji wraca do listy w tym samym miejscu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 })
  const many = [...Array(60)].map((_, i) => tx(A, `2025-03-${String(i % 28 + 1).padStart(2, '0')}`, 'DEPOSIT', { amount: 100 + i }))
  await start(page, { accounts: [acc(1, 'Alfa')], tx: many })
  await tab(page, /Transakcje/)
  const rows = page.locator('.card.list .row.tap')
  await expect(rows).toHaveCount(60)
  // przypomnienie o kopii dochodzi nad listę z opóźnieniem i przesuwa scrollY – pozycję mierzymy dopiero po nim
  await expect(page.locator('#przypomnienie-kopia')).toBeVisible()
  await rows.nth(40).scrollIntoViewIfNeeded()
  const y = await page.evaluate(() => window.scrollY)
  expect(y).toBeGreaterThan(500)
  await rows.nth(40).click()
  await expect(page.locator('.card.form h3')).toHaveText('Edytuj transakcję')
  await page.locator('.card.form').getByRole('button', { name: 'Anuluj' }).click()
  await expect(rows).toHaveCount(60)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(y)
})

test('16: telefon 390 px – wartość portfela, pasek widoku i zakładki widoczne bez przewijania; każda zakładka ma treść', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await start(page, TWO)
  const inView = async (sel: string) => page.locator(sel).first().evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth })
  await expect(page.locator('.hero')).toContainText('8250,00 zł')
  expect(await inView('.toolbar'), 'pasek widoku na ekranie').toBe(true)
  expect(await inView('.hero'), 'wartość portfela na pierwszym ekranie').toBe(true)
  expect(await inView('nav.tabbar'), 'pasek zakładek na ekranie').toBe(true)
  const tabs = page.locator('nav.tabbar button')
  await expect(tabs).toHaveCount(5)
  for (const b of await tabs.all()) { const r = (await b.boundingBox())!; expect(r.x >= 0 && r.x + r.width <= 390.5, 'zakładka mieści się w szerokości').toBe(true) }
  for (const [name, text] of [[/Podatek/, /podat/i], [/Optymalizuj/, /sprzeda/i], [/IKE\/IKZE/, /IKE/], [/Transakcje/, /4 transakcji/], [/Więcej/, /Rachunki/]] as const) {
    await tab(page, name)
    await expect(page.locator('main')).toContainText(text)
    expect(await inView('nav.tabbar'), `pasek zakładek po przejściu na ${name.source}`).toBe(true)
  }
})

test('podatek: sprzedaż wskazanej pozycji XTB – koszt według tej pozycji i porównanie z FIFO', async ({ page }) => {
  const x = (date: string, type: string, pos: string, price: number) => tx(A, date, type, { symbol: 'AAA.PL', quantity: 10, price, source: 'xtb', note: `pozycja ${pos}` })
  await start(page, {
    accounts: [acc(1, 'Alfa')],
    tx: [tx(A, '2026-01-02', 'DEPOSIT', { amount: 10_000 }), x('2026-01-05', 'BUY', '1', 100), x('2026-02-05', 'BUY', '2', 300), x('2026-03-05', 'SELL', '2', 350)],
    prices: [price('AAA.PL', 350)],
  })
  // w pozycji zostaje pierwsza partia: koszt 1000 zł, nie 3000 zł
  await tab(page, /Pozycje/)
  const open = page.locator('.card', { has: page.getByRole('heading', { name: /Aktualne pozycje/ }) })
  await expect(open.locator('tbody tr').first()).toContainText('1000,00 zł')
  await tab(page, /Podatek/)
  const card = page.locator('#wybor-pozycji')
  await expect(card).toContainText('Sprzedaż wskazanych pozycji (XTB): 1')
  const rows = card.locator('tbody tr')
  await expect(rows.nth(0)).toContainText('3000,00 zł') // koszt wskazanej pozycji
  await expect(rows.nth(0)).toContainText('500,00 zł') // dochód
  await expect(rows.nth(1)).toContainText('1000,00 zł') // FIFO: koszt najstarszej
  await expect(rows.nth(1)).toContainText('2500,00 zł')
  await expect(rows.nth(2)).toContainText('−380,00 zł') // 19% × (500 − 2500)
  await expect(page.locator('.kpis')).toContainText('500,00 zł')
})

test('mapa rachunków: kafelek „Pozostałe” leży w prawym dolnym rogu mapy', async ({ page }) => {
  await start(page, {
    accounts: [acc(1, 'Alfa'), acc(2, 'Beta'), acc(3, 'Gamma'), acc(4, 'Delta')],
    tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 60_000 }), tx('Test|2', '2025-01-10', 'DEPOSIT', { amount: 38_000 }),
      tx('Test|3', '2025-01-10', 'DEPOSIT', { amount: 1200 }), tx('Test|4', '2025-01-10', 'DEPOSIT', { amount: 800 })],
  })
  await tab(page, /Pozycje/)
  const rest = page.locator('#mapa-pozostale')
  await expect(rest).toContainText('Pozostałe (2)')
  // położenie z układu mapy (w % pola mapy): prawa i dolna krawędź kafelka na krawędziach mapy
  const edge = () => rest.evaluate(e => { const s = (e as HTMLElement).style, n = (v: string) => parseFloat(v); return [n(s.left) + n(s.width), n(s.top) + n(s.height)].map(v => Math.round(v * 100) / 100) })
  await expect.poll(edge).toEqual([100, 100])
})
