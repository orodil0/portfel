/** Etap 4 importu w przeglądarce: lista importów, podgląd i „Cofnij import” – na telefonie (390 px) i na komputerze. */
import { test, expect, start, state, importFiles, tab } from './helpers'

const MBANK = (rows: string[]) => 'mBank S.A.\n\neMAKLER - Historia transakcji\n\n#Imię i nazwisko\nJan Testowy\n\n#Nr rachunku mBM\n11112222\n\n#Data od\n01.01.2024\n#Data do\n31.12.2024\n\n'
  + ['Czas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta', ...rows, ''].join('\n')
const BUY = '10.01.2024 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN', SELL = '10.07.2024 11:00:00;ALFA;WWA-GPW;S;4;60,00;PLN;3,00;PLN;240,00;PLN'
const BUY2 = '12.02.2024 10:00:00;BETA;WWA-GPW;K;2;20,00;PLN;3,00;PLN;40,00;PLN'

for (const [name, viewport] of [['telefon', { width: 390, height: 844 }], ['komputer', { width: 1280, height: 900 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport })

    test('import, podgląd i cofnięcie: operacje i rachunek znikają, po przeładowaniu bez zmian', async ({ page }) => {
      await start(page, {})
      await importFiles(page, [{ name: 'pierwszy.csv', text: MBANK([SELL, BUY]) }])
      await expect.poll(async () => (await state(page)).tx.length).toBe(2)
      const list = page.locator('#dziennik-importow')
      await list.locator('summary').click()
      const row = list.locator('[data-import]').filter({ hasText: 'pierwszy.csv' })
      await expect(row).toContainText('dodano 2, już było 0')
      await row.getByRole('button', { name: 'Cofnij import…' }).click()
      const preview = row.locator('[data-import-preview]')
      await expect(preview).toContainText('Cofnięcie usunie 2 operacji dodanych przez ten import')
      await expect(preview).toContainText('utworzony tym importem zostanie usunięty')
      await expect(row.locator('[data-import-value]')).toContainText('po cofnięciu')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      // „Anuluj” niczego nie zmienia
      await row.getByRole('button', { name: 'Anuluj (nic nie zmieniaj)' }).click()
      expect((await state(page)).tx).toHaveLength(2)
      await row.getByRole('button', { name: 'Cofnij import…' }).click()
      await row.locator('[data-import-undo]').click()
      await expect(list.getByRole('status')).toContainText('Cofnięto import pliku pierwszy.csv: usunięto 2 operacji')
      await expect(row.locator('[data-import-undone]')).toBeVisible()
      await expect(row.getByRole('button', { name: 'Cofnij import…' })).toHaveCount(0)
      const s = await state(page)
      expect([s.tx.length, s.accounts.length]).toEqual([0, 0])
      await page.reload()
      const after = await state(page)
      expect([after.tx.length, after.accounts.length]).toEqual([0, 0])
    })

    test('ten sam wpis w dwóch plikach zostaje po cofnięciu jednego; ostrzeżenie o ilości poniżej zera', async ({ page }) => {
      await start(page, {})
      await importFiles(page, [{ name: 'a.csv', text: MBANK([BUY]) }])
      await expect.poll(async () => (await state(page)).tx.length).toBe(1)
      await importFiles(page, [{ name: 'b.csv', text: MBANK([SELL, BUY2, BUY]) }])
      await expect.poll(async () => (await state(page)).tx.length).toBe(3)
      const list = page.locator('#dziennik-importow')
      await list.locator('summary').click()
      const b = list.locator('[data-import]').filter({ hasText: 'b.csv' })
      await expect(b).toContainText('dodano 2, już było 1')
      await b.getByRole('button', { name: 'Cofnij import…' }).click()
      await expect(b.locator('[data-import-preview]')).toContainText('Cofnięcie usunie 2 operacji')
      await expect(b.locator('[data-import-stays]')).toContainText('1 operacja zostaje, bo jest także w innym imporcie')
      await b.getByRole('button', { name: 'Anuluj (nic nie zmieniaj)' }).click()
      // cofnięcie pliku z zakupem: zakup zostaje (jest też w b.csv), więc nic nie spada poniżej zera
      const a = list.locator('[data-import]').filter({ hasText: 'a.csv' })
      await a.getByRole('button', { name: 'Cofnij import…' }).click()
      await expect(a.locator('[data-import-preview]')).toContainText('Cofnięcie usunie 0 operacji')
      await expect(a.locator('[data-import-negative]')).toHaveCount(0)
      await a.locator('[data-import-undo]').click()
      await expect(list.getByRole('status')).toContainText('usunięto 0 operacji, 1 zostaje')
      expect((await state(page)).tx.map(t => [t.type, t.symbol, t.quantity]).sort()).toEqual([['BUY', 'ALFA', 5], ['BUY', 'BETA', 2], ['SELL', 'ALFA', 4]])
      await page.reload()
      expect((await state(page)).tx).toHaveLength(3)
    })
  })
}

test('#266: zapis notatki z formularza otwartego przed drugim importem nie gubi jego potwierdzenia', async ({ page }) => {
  await start(page, {})
  await importFiles(page, [{ name: 'a.csv', text: MBANK([BUY]) }])
  await expect.poll(async () => (await state(page)).tx.length).toBe(1)
  await tab(page, /Transakcje/)
  await page.getByRole('button', { name: /Edytuj: Kupno/ }).click()
  // drugi import (inna karta) potwierdza tę samą operację, gdy formularz jest otwarty
  await page.evaluate(() => new Promise<void>((res, rej) => {
    const rq = indexedDB.open('portfel')
    rq.onsuccess = () => {
      const d = rq.result, t = d.transaction('tx', 'readwrite'), s = t.objectStore('tx'), all = s.getAll()
      all.onsuccess = () => { for (const row of all.result) s.put({ ...row, imports: [...row.imports, 'i9-drugi'] }) }
      t.oncomplete = () => { d.close(); res() }; t.onerror = () => rej(t.error)
    }
  }))
  await page.getByLabel('Notatka').fill('opis')
  await page.getByRole('button', { name: 'Zapisz', exact: true }).click()
  await expect.poll(async () => (await state(page)).tx[0]).toMatchObject({ note: 'opis', handEdited: true })
  expect((await state(page)).tx[0]!.imports).toHaveLength(2)
})

test('#267: import sprzed oznaczania edycji pokazuje listę operacji; zaznaczona zostaje po cofnięciu', async ({ page }) => {
  await start(page, {})
  await importFiles(page, [{ name: 'a.csv', text: MBANK([BUY, BUY2]) }])
  await expect.poll(async () => (await state(page)).tx.length).toBe(2)
  // dziennik jak ze starszej wersji: bez znacznika
  await page.evaluate(() => new Promise<void>((res, rej) => {
    const rq = indexedDB.open('portfel')
    rq.onsuccess = () => {
      const d = rq.result, t = d.transaction('meta', 'readwrite'), s = t.objectStore('meta'), g = s.get('importJournal')
      g.onsuccess = () => { const row = g.result; for (const e of row.value.entries) delete e.marked; s.put(row) }
      t.oncomplete = () => { d.close(); res() }; t.onerror = () => rej(t.error)
    }
  }))
  await page.setViewportSize({ width: 390, height: 844 })
  const list = page.locator('#dziennik-importow')
  await list.locator('summary').first().click()
  const row = list.locator('[data-import]').filter({ hasText: 'a.csv' })
  await row.getByRole('button', { name: 'Cofnij import…' }).click()
  const check = row.locator('[data-import-check]')
  await expect(check).toContainText('nie oznaczała ręcznych zmian')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await check.getByRole('checkbox').first().check()
  await expect(row.locator('[data-import-preview]').first()).toContainText('Cofnięcie usunie 1 operację')
  await row.locator('[data-import-undo]').click()
  await expect(list.getByRole('status')).toContainText('usunięto 1 operacji')
  expect((await state(page)).tx).toHaveLength(1)
})
