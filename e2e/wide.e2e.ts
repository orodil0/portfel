// 17b: szeroki ekran – pasek zakładek na górze, szczegóły pozycji obok listy, filtry historii obok listy. Dane fikcyjne.
import { test, expect, start, tab, acc, tx } from './helpers'

const SYMS = ['AAA.PL', 'BBB.PL', 'CCC.PL', 'DDD.PL', 'EEE.PL', 'FFF.PL', 'GGG.PL', 'HHH.PL', 'III.PL', 'JJJ.PL', 'KKK.PL', 'LLL.PL']
const DATA = {
  accounts: [acc(1, 'Alfa')],
  tx: [tx('Test|1', '2025-01-02', 'DEPOSIT', { amount: 500000 }), ...SYMS.map((s, i) => tx('Test|1', '2025-02-03', 'BUY', { symbol: s, quantity: 10 + i, price: 100 }))],
  prices: SYMS.map((s, i) => ({ symbol: s, price: 100 + 5 * i, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' })),
}
// wiersz na środek ekranu: kliknięcie nie wymaga wtedy przewinięcia przez Playwright (przycisk nie jest pod przyklejonym paskiem)
const center = (row: import('@playwright/test').Locator) => row.evaluate(e => e.scrollIntoView({ block: 'center', behavior: 'instant' }))
// miarą „strona się nie przewija” jest położenie wiersza na ekranie: scrollY może się zmienić, gdy karta wyżej (mapa) dorysuje się później, a przeglądarka utrzyma widok w miejscu
const topOf = (row: import('@playwright/test').Locator) => row.evaluate(e => e.getBoundingClientRect().top)
// układ ustalony: animacje kart skończone i wysokość strony stoi – inaczej Playwright, czekając na nieruchomy przycisk, sam przewija stronę przed kliknięciem
const settled = (page: import('@playwright/test').Page) => page.evaluate(async () => {
  for (let h = -1, same = 0; same < 3;) {
    await Promise.all(document.getAnimations().map(a => a.finished.catch(() => null)))
    await new Promise(r => setTimeout(r, 100))
    const now = document.documentElement.scrollHeight
    same = now === h ? same + 1 : 0; h = now
  }
})
const rect = (page: import('@playwright/test').Page, sel: string) => page.locator(sel).first().evaluate(e => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom } })

for (const width of [1024, 1440]) test(`${width} px: „Popraw” otwiera szczegóły obok listy, strona się nie przewija, lista zostaje z najważniejszymi kolumnami`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 })
  await start(page, DATA)
  await tab(page, /Pozycje/)
  const table = page.locator('#pozycje table.positions')
  await expect(table.locator('thead th:visible')).toHaveCount(10)
  const row = table.locator('tr[data-walor="FFF.PL"]')
  await settled(page)
  await center(row)
  const y = await topOf(row)
  await row.getByRole('button', { name: 'Popraw' }).click()
  const detail = page.getByRole('complementary', { name: 'Szczegóły pozycji' })
  await expect(detail.getByRole('heading', { name: 'Popraw pozycję' })).toBeVisible()
  await expect(detail).toContainText('FFF.PL')
  expect(Math.abs(await topOf(row) - y)).toBeLessThanOrEqual(2)
  // lista widoczna obok, zwężona do czterech kolumn; wybrany wiersz wyróżniony
  await expect(table.locator('thead th:visible')).toHaveText([/Walor/, /Wartość/, /Zysk niezrealizowany/, /Zysk %/])
  await expect(row).toHaveClass(/sel/)
  const list = await rect(page, '#pozycje'), side = await rect(page, '.split-detail')
  expect(list.right).toBeLessThanOrEqual(side.left)
  expect(side.right).toBeLessThanOrEqual(width)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  // szczegóły zostają na ekranie przy przewijaniu listy
  await expect(detail).toBeInViewport()
  // inna pozycja podmienia szczegóły bez przewijania strony
  const other = table.locator('tr[data-walor="GGG.PL"]')
  await settled(page)
  await center(other)
  const y2 = await topOf(other)
  await other.getByRole('button', { name: 'Popraw' }).click()
  await expect(detail).toContainText('GGG.PL')
  expect(Math.abs(await topOf(other) - y2)).toBeLessThanOrEqual(2)
  await detail.getByRole('button', { name: 'Zamknij' }).click()
  await expect(detail).toHaveCount(0)
  await expect(table.locator('thead th:visible')).toHaveCount(10)
})

test('zmiana szerokości 1280 → 800 → 1280 zachowuje wybraną pozycję: obok listy albo zamiast niej', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await start(page, DATA)
  await tab(page, /Pozycje/)
  await page.locator('tr[data-walor="CCC.PL"]').getByRole('button', { name: 'Popraw' }).click()
  await expect(page.locator('.split-detail')).toContainText('CCC.PL')
  await page.setViewportSize({ width: 800, height: 1100 })
  await expect(page.locator('#popraw-pozycje')).toContainText('CCC.PL')
  await expect(page.locator('#pozycje')).toHaveCount(0)
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.locator('.split-detail')).toContainText('CCC.PL')
  await expect(page.locator('#pozycje tr.sel')).toHaveAttribute('data-walor', 'CCC.PL')
})

test('1280 px: pasek zakładek na górze nad paskiem widoku; Historia ma filtry w kolumnie z lewej, listę z prawej', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await start(page, DATA)
  const nav = await rect(page, 'nav.tabbar'), bar = await rect(page, '.toolbar')
  expect(nav.top).toBe(0)
  expect(bar.top).toBeGreaterThanOrEqual(nav.bottom - 1)
  // po przewinięciu oba paski zostają na górze, jeden pod drugim
  await page.evaluate(() => window.scrollTo(0, 600))
  const nav2 = await rect(page, 'nav.tabbar'), bar2 = await rect(page, '.toolbar')
  expect(nav2.top).toBe(0)
  expect(Math.abs(bar2.top - nav2.bottom)).toBeLessThanOrEqual(1)
  await tab(page, /Historia/)
  await expect(page.locator('#tx-filtry')).toHaveJSProperty('open', true)
  const side = await rect(page, '.hist-side'), main = await rect(page, '.hist-main')
  expect(side.right - side.left).toBeCloseTo(240, 0)
  expect(side.right).toBeLessThanOrEqual(main.left)
  await expect(page.locator('.hist-main .list .row').first()).toBeVisible()
  // filtr z kolumny działa na listę obok
  await page.locator('#tx-filtry').getByLabel('Tytuł lub nazwa waloru').fill('CCC.PL')
  await expect(page.locator('#tx-licznik')).toContainText('Znaleziono 1 z 13')
})

test('390 px: pasek zakładek zostaje na dole, filtry historii są zwinięte nad listą', async ({ page }) => {
  await start(page, DATA)
  const nav = await rect(page, 'nav.tabbar')
  expect(nav.bottom).toBe(844)
  await tab(page, /Historia/)
  await expect(page.locator('#tx-filtry')).toHaveJSProperty('open', false)
  const f = await rect(page, '#tx-filtry'), l = await rect(page, '.card.list')
  expect(f.bottom).toBeLessThanOrEqual(l.top)
})

// 18: dużo pozycji
const MANY = Array.from({ length: 120 }, (_, i) => `W${String(i).padStart(3, '0')}.PL`)
const big = (n: number) => ({
  accounts: [acc(1, 'Alfa')],
  tx: [tx('Test|1', '2025-01-02', 'DEPOSIT', { amount: 5_000_000 }), ...MANY.slice(0, n).map((s, i) => tx('Test|1', '2025-02-03', 'BUY', { symbol: s, quantity: 10, price: 100 + i }))],
  prices: MANY.slice(0, n).map((s, i) => ({ symbol: s, price: 100.37 + i * 3.11, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' })),
})
const cents = (s: string) => Math.round(parseFloat(s.replace(/[^0-9,−-]/g, '').replace(',', '.')) * 100)

test('18: wysokość Pulpitu nie rośnie z liczbą pozycji (8 i 120: do 100 px różnicy; 1 i 120: do 300 px); pięć największych + Pozostałe = Razem co do grosza', async ({ page }) => {
  const heights: number[] = []
  for (const n of [1, 8, 120]) {
    await page.goto('./'); await page.evaluate(() => new Promise(r => { const q = indexedDB.deleteDatabase('portfel'); q.onsuccess = q.onerror = q.onblocked = () => r(null) }))
    await start(page, big(n))
    const card = page.locator('#najwieksze-pozycje')
    await expect(card.locator('[data-top]')).toHaveCount(Math.min(n, 5))
    await expect(card.locator('[data-top-rest]')).toHaveCount(n > 5 ? 1 : 0)
    if (n > 5) await expect(card.locator('[data-top-rest]')).toContainText(`Pozostałe (${n - 5})`)
    const rows = await card.locator('[data-top] .num, [data-top-rest] .num').allInnerTexts()
    const total = cents((await card.locator('[data-top-total] .num').innerText()))
    expect(rows.map(r => cents(r.split('·')[0])).reduce((a, b) => a + b, 0)).toBe(total)
    await expect(card.getByRole('link', { name: `Wszystkie pozycje (${n}) ›` })).toBeVisible()
    // wykresy dorysowują się po wczytaniu notowań – mierzymy, gdy wysokość strony przestanie się zmieniać
    await expect(page.locator('.app')).not.toContainText('Wczytuję notowania')
    let h = 0
    await expect.poll(async () => { const prev = h; h = await page.evaluate(() => document.documentElement.scrollHeight); return h === prev }, { intervals: [400] }).toBe(true)
    heights.push(h)
  }
  // powyżej pięciu pozycji wysokość nie zależy od ich liczby; jedna pozycja ma kartę krótszą o cztery wiersze i „Pozostałe”
  expect(Math.abs(heights[2] - heights[1]), `wysokości: ${heights.join(', ')}`).toBeLessThanOrEqual(100)
  expect(Math.max(...heights) - Math.min(...heights), `wysokości: ${heights.join(', ')}`).toBeLessThanOrEqual(300)
})

test('18: „Wszystkie pozycje” prowadzi do Pozycji; „Szukaj waloru” znajduje walor po symbolu, wiersz Razem bez zmian', async ({ page }) => {
  await start(page, big(120))
  await page.locator('#najwieksze-pozycje').getByRole('link', { name: /Wszystkie pozycje/ }).click()
  await expect(page.locator('h1')).toHaveText('Pozycje')
  const body = page.locator('#pozycje table.positions tbody')
  await expect(body.locator('tr[data-walor]')).toHaveCount(120)
  const total = await page.locator('#pozycje-razem [data-col="wartosc"]').innerText()
  await page.getByRole('searchbox', { name: 'Szukaj waloru' }).fill('w07')
  await expect(body.locator('tr[data-walor]')).toHaveCount(10)
  await expect(page.locator('[data-find] [role=status]')).toContainText('Pokazano 10 z 120')
  await page.getByRole('searchbox', { name: 'Szukaj waloru' }).fill('W119.PL')
  await expect(body.locator('tr[data-walor]')).toHaveCount(1)
  await expect(page.locator('#pozycje-razem [data-col="wartosc"]')).toHaveText(total)
  await page.getByRole('searchbox', { name: 'Szukaj waloru' }).fill('nie ma takiego')
  await expect(page.locator('[data-find] [role=status]')).toContainText('brak waloru o takiej nazwie')
})

test('18: „Twoje dane” w Dane i ustawienia pokazuje liczbę rachunków, operacji i datę ostatniej operacji', async ({ page }) => {
  await start(page, DATA)
  await tab(page, /Dane i ustawienia/)
  const card = page.locator('#twoje-dane')
  await expect(card.locator('[data-count=rachunki] b')).toHaveText('1')
  await expect(card.locator('[data-count=operacje] b')).toHaveText('13')
  await expect(card.locator('[data-count=ostatnia] b')).toHaveText('03.02.2025')
  await expect(card).toContainText('tylko w tej przeglądarce')
})

test('A21: na szerokim ekranie pięć kafli Pulpitu stoi w jednym rzędzie', async ({ page }) => {
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await start(page, DATA)
    const tops = await page.locator('.tiles > .kpi').evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().top)))
    expect(tops).toHaveLength(5)
    expect(new Set(tops).size, `${width} px: ${tops.join(', ')}`).toBe(1)
  }
})

test('Pulpit: od 1024 px największe pozycje stoją obok wykresu wartości (2 : 1), węziej pod nim; bez pozycji wykres ma całą szerokość', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await start(page, DATA)
  const chart = page.locator('.duo-main .card'), top = page.locator('#najwieksze-pozycje')
  await expect(top).toBeVisible()
  await settled(page)
  const c = await chart.boundingBox(), t = await top.boundingBox()
  expect(Math.abs(c!.y - t!.y)).toBeLessThanOrEqual(1)
  expect(t!.x).toBeGreaterThanOrEqual(c!.x + c!.width)
  expect(c!.width / t!.width).toBeGreaterThan(1.8)
  expect(c!.width / t!.width).toBeLessThan(2.2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280)
  await page.setViewportSize({ width: 900, height: 800 })
  await settled(page)
  const c2 = await chart.boundingBox(), t2 = await top.boundingBox()
  expect(t2!.y).toBeGreaterThanOrEqual(c2!.y + c2!.height)
  expect(Math.abs(c2!.width - t2!.width)).toBeLessThanOrEqual(1)
  // sama gotówka: karty największych pozycji nie ma, wykres zajmuje cały wiersz
  await page.setViewportSize({ width: 1280, height: 800 })
  await start(page, { accounts: [acc(2, 'Beta')], tx: [tx('Test|2', '2025-01-02', 'DEPOSIT', { amount: 1000 })] })
  const scope = page.getByRole('toolbar', { name: 'Widok portfela' }).locator('select')
  await scope.selectOption({ label: await scope.locator('option', { hasText: 'Beta' }).first().innerText() })
  await expect(top).toHaveCount(0)
  await settled(page)
  const full = await chart.boundingBox(), tiles = await page.locator('.tiles').boundingBox()
  expect(Math.abs(full!.width - tiles!.width)).toBeLessThanOrEqual(1)
})
