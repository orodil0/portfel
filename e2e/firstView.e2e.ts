/** Audyt #74 pkt 2: opis prywatności zgodny z rzeczywistymi żądaniami, ręczny rachunek z pierwszego widoku, wyjaśnienie przed symulacją sprzedaży. Dane fikcyjne. */
import { test, expect, open, start, tab, read, acc, tx, KNOWN_HOSTS } from './helpers'

test('powitanie wymienia wszystkie źródła, z którymi aplikacja się łączy; po starcie z danymi nie ma żądań poza tą listą', async ({ page, net }) => {
  await open(page)
  const info = page.locator('#prywatnosc')
  await expect(info).toContainText('Operacje, kwoty, numery rachunków i pliki nie są nigdzie wysyłane')
  await expect(info).toContainText('z serwera aplikacji: lista instrumentów i osobny plik dla każdego Twojego symbolu')
  await expect(info).toContainText('api.nbp.pl')
  await expect(info).toContainText('waluty i zakres dat')
  await expect(info).toContainText('Eurostatu')
  await expect(info).toContainText('adres IP')
  // rzeczywiste żądania: rachunek w euro z papierem → kursy (NBP), notowania (serwer aplikacji), inflacja (Eurostat)
  await start(page, { accounts: [acc(1, 'Alfa', { currency: 'EUR' })], tx: [tx('Test|1', '2025-06-02', 'DEPOSIT', { amount: 1000, currency: 'EUR' }), tx('Test|1', '2025-06-03', 'BUY', { symbol: 'ABC.DE', quantity: 2, price: 100, currency: 'EUR' })] })
  await expect(page.locator('.hero')).toBeVisible()
  await expect.poll(() => net.feed.some(u => u.includes('index.json'))).toBe(true)
  await expect.poll(() => net.external.some(u => u.includes('api.nbp.pl') && /\/eur\//.test(u))).toBe(true)
  await page.waitForTimeout(500)
  const hosts = [...new Set(net.external.map(u => new URL(u).hostname))]
  for (const h of hosts) expect(KNOWN_HOSTS, `żądanie do ${h} nie jest opisane na powitaniu`).toContain(h)
  // zapytania nie niosą niczego poza walutą, datami i symbolem
  for (const u of [...net.external, ...net.feed]) expect(u).not.toMatch(/Alfa|Test%7C1|1000/)
})

test('start bez pliku: trzy wybory; ręczny stan w dwóch krokach zapisuje rachunek i gotówkę; inne zakładki prowadzą na start', async ({ page }) => {
  await start(page)
  await expect(page.locator('#start-recznie')).toBeVisible()
  await expect(page.locator('#start-kopia')).toBeVisible()
  await expect(page.getByRole('heading', { name: /Import/ }).first()).toBeVisible()
  for (const t of [/Podatek/, /Optymalizuj/, /IKE/, /Transakcje/]) {
    await tab(page, t)
    await expect(page.locator('main')).toContainText('Najpierw dodaj dane')
  }
  await page.locator('main').getByRole('button', { name: 'Zacznij' }).click()
  await page.locator('#start-recznie').getByRole('button').click()
  await page.getByLabel('Nazwa rachunku').fill('Konto próbne')
  await page.getByRole('button', { name: 'Dalej' }).click()
  await page.getByLabel(/^Wolne środki w zł/).fill('1234')
  await page.getByRole('button', { name: 'Zapisz stan' }).click()
  await expect(page.locator('#kreator-stan')).toHaveCount(0)
  await expect(page.locator('main')).toContainText('1234,00 zł')
  await expect(page.locator('main')).not.toContainText('NaN')
  expect(await read(page, 'accounts')).toMatchObject([{ label: 'Konto próbne', manual: true }])
  expect(await read(page, 'snapshots')).toMatchObject([{ cash: 1234 }])
})

test('rachunek bez operacji: Portfel proponuje pierwszą operację, bez NaN', async ({ page }) => {
  await start(page, { accounts: [acc(1, 'Pusty')] })
  await expect(page.locator('#pierwsza-operacja')).toBeVisible()
  await expect(page.locator('main')).not.toContainText('NaN')
})

test('symulacja sprzedaży: pozycja znana tylko z raportu dostaje wyjaśnienie zamiast „brakuje sztuk”; pozycja z historią liczy się jak dotąd', async ({ page }) => {
  await start(page, {
    accounts: [acc(1, 'Z historią'), acc(2, 'Tylko raport')],
    tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 5000 }), tx('Test|1', '2025-01-15', 'BUY', { symbol: 'ABC.PL', quantity: 10, price: 100 })],
    prices: [{ symbol: 'ABC.PL', price: 150, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }],
    snapshots: [{ account: 'Test|2', broker: 'Test', number: '2', asOf: '2026-11-30T12:00:00.000Z', manual: true,
      positions: [{ symbol: 'RAP.PL', name: 'Papier z raportu', quantity: 10, price: 50, currency: 'PLN', value: 500, valueCurrency: 'PLN', cost: null }] }],
  })
  await tab(page, /Optymalizuj/)
  const sim = page.locator('.card', { has: page.getByRole('heading', { name: 'Co jeśli sprzedam?' }) })
  const pick = sim.getByLabel('Pozycja')
  await pick.selectOption({ label: await pick.locator('option', { hasText: 'ABC.PL' }).innerText() })
  await expect(sim.locator('.kpis')).toContainText('1500,00 zł')
  await expect(sim.locator('#symulacja-raport')).toHaveCount(0)
  await pick.selectOption({ label: await pick.locator('option', { hasText: 'RAP.PL' }).innerText() })
  await expect(sim.locator('#symulacja-raport')).toContainText('jest znana tylko z raportu stanu z')
  await expect(sim.locator('#symulacja-raport')).toContainText('dopisz zakup')
  await expect(sim.locator('.kpis')).toHaveCount(0)
  await expect(sim).not.toContainText('Brakuje')
})

test('aktualne pozycje: kolumna „Zysk %” przy każdej pozycji i w wierszu Razem, sortowanie po niej', async ({ page }) => {
  await start(page, {
    accounts: [acc(1, 'Alfa')],
    tx: [tx('Test|1', '2025-01-10', 'DEPOSIT', { amount: 5000 }), tx('Test|1', '2025-01-15', 'BUY', { symbol: 'AAA.PL', quantity: 10, price: 100 }), tx('Test|1', '2025-01-16', 'BUY', { symbol: 'BBB.PL', quantity: 10, price: 100 })],
    prices: [{ symbol: 'AAA.PL', price: 150, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }, { symbol: 'BBB.PL', price: 90, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }],
  })
  await tab(page, /Pozycje/)
  const table = page.locator('.card', { has: page.getByRole('heading', { name: /Aktualne pozycje/ }) }).locator('table')
  const head = table.getByRole('button', { name: 'Zysk %' })
  await expect(head).toBeVisible()
  const cells = table.locator('td[data-col="zysk-pc"]')
  await head.click()
  const first = await cells.allInnerTexts()
  expect([...first].sort()).toEqual(['+50,00%', '−10,00%'])
  await head.click()
  await expect(cells).toHaveText([...first].reverse())
  await expect(table.locator('tfoot th').nth(8)).toHaveText('+20,00%')
  // udział w portfelu: 1500 i 900 zł pozycji przy 3000 zł wolnych środków
  await expect(table.locator('tbody tr', { hasText: 'AAA' }).locator('td[data-col="udzial"]')).toHaveText('27,8%')
  await expect(table.locator('#wolne-srodki td[data-col="udzial"]')).toHaveText('55,6%')
  await expect(table.locator('tfoot th[data-col="udzial"]')).toHaveText('100%')
  // wiersz wolnych środków ma tyle samo kolumn co pozycje
  expect(await table.locator('#wolne-srodki td:not(.phone-only)').count()).toBe(await table.locator('thead th').count())
})

test('aktualne pozycje: „Dywidendy do kosztu zakupu” – dywidendy netto od zakupu do kosztu, sortowanie, wiersz Razem', async ({ page }) => {
  await start(page, {
    accounts: [acc(1, 'Alfa')],
    tx: [tx('Test|1', '2024-01-10', 'DEPOSIT', { amount: 5000 }),
      tx('Test|1', '2024-01-15', 'BUY', { symbol: 'AAA.PL', quantity: 10, price: 100 }), tx('Test|1', '2024-01-16', 'BUY', { symbol: 'BBB.PL', quantity: 10, price: 100 }), tx('Test|1', '2024-01-17', 'BUY', { symbol: 'CCC.PL', quantity: 10, price: 100 }),
      tx('Test|1', '2023-06-01', 'DIVIDEND', { symbol: 'AAA.PL', amount: 500 }), // sprzed zakupu – nie liczy się
      tx('Test|1', '2024-06-01', 'DIVIDEND', { symbol: 'AAA.PL', amount: 500 }), tx('Test|1', '2024-06-01', 'WHT', { symbol: 'AAA.PL', amount: -95 }),
      tx('Test|1', '2025-06-01', 'DIVIDEND', { symbol: 'AAA.PL', amount: 700 }), tx('Test|1', '2025-06-01', 'WHT', { symbol: 'AAA.PL', amount: -133 }),
      tx('Test|1', '2025-06-02', 'DIVIDEND', { symbol: 'BBB.PL', amount: 100 })],
    prices: ['AAA.PL', 'BBB.PL', 'CCC.PL'].map(symbol => ({ symbol, price: 120, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' })),
  })
  await tab(page, /Pozycje/)
  const table = page.locator('.card', { has: page.getByRole('heading', { name: /Aktualne pozycje/ }) }).locator('table')
  const head = table.getByRole('button', { name: 'Dywidendy do kosztu zakupu' })
  await expect(head).toBeVisible()
  const cell = (symbol: string) => table.locator('tbody tr', { hasText: symbol }).locator('td[data-col="zwrot-dywidendy"]')
  await expect(cell('AAA')).toContainText('97,2%') // (500 − 95 + 700 − 133) ÷ 1000
  await expect(cell('AAA')).toContainText('972,00 zł')
  await expect(cell('AAA')).not.toContainText('koszt odzyskany')
  await expect(cell('BBB')).toContainText('10,0%')
  await expect(cell('CCC')).toHaveText('—')
  await expect(table.locator('tfoot th[data-col="zwrot-dywidendy"]')).toContainText('35,7%') // 1072 ÷ 3000
  // sortowanie: w obu kierunkach pozycja bez dywidend zostaje na końcu
  await head.click()
  const order = await table.locator('td[data-col="zwrot-dywidendy"]').allInnerTexts()
  expect(order[2]).toBe('—')
  await head.click()
  const back = await table.locator('td[data-col="zwrot-dywidendy"]').allInnerTexts()
  expect(back.slice(0, 2)).toEqual(order.slice(0, 2).reverse())
  expect(await table.locator('#wolne-srodki td:not(.phone-only)').count()).toBe(await table.locator('thead th').count())
})

for (const wrapper of ['IKE', 'IKZE', 'OKI', 'Zwykły']) test(`zwrot kosztu w dywidendach na rachunku ${wrapper}: wypłata bez zapisanego podatku liczona w całości`, async ({ page }) => {
  await start(page, {
    accounts: [acc(1, 'Alfa', { wrapper })],
    tx: [tx('Test|1', '2024-01-10', 'DEPOSIT', { amount: 5000 }), tx('Test|1', '2024-01-15', 'BUY', { symbol: 'AAA.PL', quantity: 10, price: 100 }),
      tx('Test|1', '2024-06-01', 'DIVIDEND', { symbol: 'AAA.PL', amount: 500 }), tx('Test|1', '2025-06-01', 'DIVIDEND', { symbol: 'AAA.PL', amount: 450 })],
    prices: [{ symbol: 'AAA.PL', price: 120, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }],
  })
  await tab(page, /Pozycje/)
  const cell = page.locator('.card', { has: page.getByRole('heading', { name: /Aktualne pozycje/ }) }).locator('tbody td[data-col="zwrot-dywidendy"]').first()
  await expect(cell).toContainText('95,0%')
  await expect(cell).toContainText('950,00 zł')
})

test('dywidendy do kosztu zakupu po częściowej sprzedaży: adnotacja zamiast „koszt odzyskany” (#164)', async ({ page }) => {
  await start(page, {
    accounts: [acc(1, 'Alfa')],
    tx: [tx('Test|1', '2024-01-10', 'DEPOSIT', { amount: 10000 }), tx('Test|1', '2024-01-15', 'BUY', { symbol: 'AAA.PL', quantity: 100, price: 100 }),
      tx('Test|1', '2024-06-01', 'DIVIDEND', { symbol: 'AAA.PL', amount: 150 })],
    prices: [{ symbol: 'AAA.PL', price: 100, currency: 'PLN', asOf: '2026-12-18T16:00:00.000Z', source: 'ręcznie' }],
  })
  await tab(page, /Pozycje/)
  const cell = () => page.locator('.card', { has: page.getByRole('heading', { name: /Aktualne pozycje/ }) }).locator('tbody td[data-col="zwrot-dywidendy"]').first()
  await expect(cell()).toContainText('1,5%')
  await expect(cell()).not.toContainText('sprzedaży')
  // sprzedaż 99 z 100 sztuk: koszt spada do 100 zł, procent rośnie do 150%, ale to nie jest zwrot kosztu
  await page.evaluate(() => new Promise<void>((res, rej) => {
    const rq = indexedDB.open('portfel')
    rq.onsuccess = () => { const d = rq.result, t = d.transaction('tx', 'readwrite'); t.objectStore('tx').add({ account: 'Test|1', date: '2025-01-10T10:00:00.000Z', type: 'SELL', symbol: 'AAA.PL', quantity: 99, price: 100, currency: 'PLN', fee: 0, amount: 0, source: 'manual' }); t.oncomplete = () => { d.close(); res() }; t.onerror = () => rej(t.error) }
  }))
  await page.reload()
  await expect(cell()).toContainText('150,0%')
  await expect(cell()).toContainText('w tym wypłaty z dnia sprzedaży lub wcześniejsze')
  await expect(cell()).not.toContainText('koszt odzyskany')
  await expect(cell()).not.toContainText('dywidendy ≥ koszt')
  // po przeładowaniu to samo, dane zapisane w bazie
  await page.reload()
  await expect(cell()).toContainText('w tym wypłaty z dnia sprzedaży lub wcześniejsze')
})
