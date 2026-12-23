/**
 * #71 i #72 po uwagach audytora z 22.12 (2/4 i 3/4), w przeglądarce na kompilacji produkcyjnej z prawdziwą IndexedDB:
 * – cofnięcie dopisania zatwierdza konkretny plan: zmiana w drugiej karcie wstrzymuje cały zapis i pokazuje nowy podgląd,
 * – operacje bez znacznika wyłącznego pochodzenia zostają, chyba że użytkownik je zaznaczy; podgląd uwzględnia wybór,
 * – zbieżne wpisy pozostawione na rachunku są wskazywane przed kolejnym importem tego pliku,
 * – awaria zapisu bilansu albo jego oznaczenia nie zostawia części importu; ponowienie i cofnięcie działają od początku.
 * Sprawdzane są zapisane dane i ekran po przeładowaniu. Dane fikcyjne (przykład T02).
 */
import { test, expect, start, state, meta, importFiles, tab, acc, read } from './helpers'
import type { Page } from '@playwright/test'

const A = acc(1, 'Mój rachunek')
const REST = '@RESZTA'
const pos = (symbol: string, name: string, quantity: number, price: number, extra: Record<string, unknown> = {}) => ({ symbol, name, quantity, price, currency: 'PLN', value: quantity * price, valueCurrency: 'PLN', cost: null, ...extra })
const SNAP = { account: A.key, broker: 'Test', number: '1', asOf: '2026-01-01T23:59:59', manual: true,
  positions: [pos(REST, 'Pozostałe aktywa – opis właściciela', 1, 9500, { category: 'Aktywo (kwota)' }), pos('ABC', 'Fundusz ABC', 5, 100)] }
const PRICES = [{ symbol: 'ABC', price: 100, currency: 'PLN', asOf: '2026-01-01', source: 'ręcznie' }, { symbol: REST, price: 9500, currency: 'PLN', asOf: '2026-01-01', source: 'ręcznie' }]
const HEAD = 'data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota\n'
const CSV = HEAD + '2026-01-01;Fundusz;B;DEPOSIT;;;;PLN;;500\n2026-01-01;Fundusz;B;BUY;ABC;5;100;PLN;0;\n'
const CSV_700 = CSV + '2026-01-01;Fundusz;B;DEPOSIT;;;;PLN;;700\n'
const seedT02 = (page: Page) => start(page, { accounts: [A], snapshots: [SNAP], prices: PRICES })

async function hero(page: Page, value: string) {
  await page.reload()
  await expect(page.locator('.app')).toBeVisible()
  await tab(page, /Pulpit/) // przeładowanie zostaje w bieżącym widoku
  await expect(page.locator('.hero .big')).toHaveText(value)
}
const card = (page: Page) => page.locator('.held').first()
/** Dopisanie pliku do ręcznego rachunku z bilansem otwarcia (wybór z karty). */
async function linkFile(page: Page, bilans = true) {
  await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
  await card(page).locator('select').selectOption(A.key)
  if (!bilans) await card(page).getByRole('checkbox', { name: /utwórz bilans otwarcia/ }).uncheck()
  await card(page).getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/2 nowych transakcji.*dopisano do: Mój rachunek/)).toBeVisible()
}
async function openUndo(page: Page) {
  await tab(page, /Więcej/)
  await page.locator('#dopisane-pliki summary').click()
  const link = page.locator('[data-link="Fundusz|B"]')
  await link.getByRole('button', { name: /Cofnij dopisanie…/ }).click()
  await expect(link.locator('[data-undo-preview]')).toContainText('po cofnięciu')
  return link
}
/** Zmiana wierszy wprost w bazie (jak zapis z drugiej karty). */
type Change = 'swap' | 'amount' | 'opening' | 'unmark'
const edit = (page: Page, change: Change) => page.evaluate(change => new Promise<void>((res, rej) => {
  const rq = indexedDB.open('portfel')
  rq.onsuccess = () => {
    const d = rq.result, t = d.transaction('tx', 'readwrite'), store = t.objectStore('tx'), all = store.getAll()
    all.onsuccess = () => {
      const rows = all.result as any[], dep = rows.find(r => r.type === 'DEPOSIT'), op = rows.find(r => r.source === 'opening')
      if (change === 'swap') { store.delete(dep.id); const { id: _id, ...rest } = dep; store.add({ ...rest, amount: 700, extId: 'csv2:inna:1' }) }
      else if (change === 'amount') store.put({ ...dep, amount: 650 })
      else if (change === 'opening') store.put({ ...op, price: op.price + 100 })
      else for (const r of rows) if (r.linked) { const { linked: _l, ...rest } = r; store.put(rest) }
    }
    t.oncomplete = () => { d.close(); res() }
    t.onerror = () => rej(t.error)
  }
}), change)
const confirm = (link: ReturnType<Page['locator']>) => link.getByRole('button', { name: 'Cofnij dopisanie', exact: true })

test('#71 dwie karty: import wpłaty 700 w drugiej karcie po otwarciu podglądu – zatwierdzenie niczego nie usuwa, karta pokazuje nowy podgląd; po ponownej decyzji wynik zgadza się z pokazaną kwotą', async ({ page, context }) => {
  await seedT02(page)
  await linkFile(page)
  const link = await openUndo(page)
  await expect(link.locator('[data-undo-preview]')).toHaveText('Wartość portfela: dziś 10 000,00 zł, po cofnięciu 10 000,00 zł.')
  // druga karta: nowszy eksport tego samego rachunku z dodatkową wpłatą 700 zł
  const second = await context.newPage()
  await second.goto('./'); await expect(second.locator('.app')).toBeVisible()
  await importFiles(second, [{ name: 'fundusz-nowszy.csv', text: CSV_700 }])
  await expect(second.getByText(/1 nowych transakcji/)).toBeVisible()
  const changed = await state(page)
  await confirm(link).click()
  await expect(link.locator('[data-undo-changed]')).toContainText('Dane zmieniły się od wyświetlenia podglądu')
  await expect(link.locator('[data-undo-changed]')).toContainText('DEPOSIT 700 PLN')
  expect(await state(page)).toEqual(changed) // nic nie zapisano: stan jak po zmianie w drugiej karcie
  // nowy podgląd: wpłata 700 jest jedyną operacją dodaną wyłącznie przez ostatni plik; dwie wcześniejsze stały się niepewne (rozpoznał je inny plik)
  await expect(link.locator('[data-undo-unsure] input[type=checkbox]')).toHaveCount(2)
  await expect(link.locator('[data-undo-preview]')).toHaveText('Wartość portfela: dziś 10 700,00 zł, po cofnięciu 10 000,00 zł.')
  await confirm(link).click()
  await expect(page.getByText(/Cofnięto dopisanie.*usunięto 1 operacji.*zostało 2 operacji o niepewnym pochodzeniu/)).toBeVisible()
  const left = await read(page, 'tx')
  expect(left.filter(t => t.source === 'csv').map(t => t.amount || t.quantity).sort()).toEqual([5, 500])
  await hero(page, '10 000,00 zł')
  await second.close()
})

for (const [name, change, value] of [
  ['zamiana przy tej samej liczbie wpisów (wpłata 700 zamiast 500)', 'swap', '10 200,00 zł'],
  ['edycja kwoty bez zmiany identyfikatora (500 → 650)', 'amount', '10 150,00 zł'],
  ['zmiana bilansu otwarcia (cena wpisu +100)', 'opening', null],
] as [string, Change, string | null][]) {
  test(`#71 dwie karty: ${name} – zapis wstrzymany, dane jak po zmianie; nowy podgląd zgadza się z wynikiem po przeładowaniu`, async ({ page }) => {
    await seedT02(page)
    await linkFile(page)
    const link = await openUndo(page)
    await edit(page, change)
    const changed = await state(page)
    await confirm(link).click()
    await expect(link.locator('[data-undo-changed]')).toContainText('Nic nie zmieniono')
    expect(await state(page)).toEqual(changed)
    const text = await link.locator('[data-undo-preview]').innerText()
    const after = /po cofnięciu (.+ zł)\./.exec(text)![1]
    if (value) await expect(link.locator('[data-undo-preview]')).toContainText(`dziś ${value}`)
    await confirm(link).click()
    await expect(page.getByText(/Cofnięto dopisanie/)).toBeVisible()
    await hero(page, after)
  })
}

test('#71 dwie karty: cofnięcie wykonane wcześniej w drugiej karcie – w pierwszej nie ma już czego zatwierdzić, dane bez zmian', async ({ page, context }) => {
  await seedT02(page)
  await linkFile(page)
  const link = await openUndo(page)
  const second = await context.newPage()
  await second.goto('./'); await expect(second.locator('.app')).toBeVisible()
  await confirm(await openUndo(second)).click()
  await expect(second.getByText(/Cofnięto dopisanie/)).toBeVisible()
  const done = await state(page)
  // pierwsza karta widzi, że powiązania już nie ma: otwarta karta cofnięcia znika, nie ma czego zatwierdzić
  await expect(page.locator('#dopisane-pliki')).toHaveCount(0)
  expect(await state(page)).toEqual(done)
  await hero(page, '10 000,00 zł')
  await second.close()
})

test('#71 starsze dane bez znacznika: operacje są na liście niepewnych, domyślnie niezaznaczone; podgląd zależy od wyboru; usunięta zostaje tylko zaznaczona; kolejny import pliku wskazuje pozostawiony wpis', async ({ page }) => {
  await seedT02(page)
  await linkFile(page)
  // stan jak ze starszej wersji aplikacji: dopisane operacje bez znacznika wyłącznego pochodzenia
  await edit(page, 'unmark')
  await page.reload(); await expect(page.locator('.app')).toBeVisible()
  const link = await openUndo(page)
  await expect(link).toContainText('Cofnięcie usunie 0 operacji dodanych wyłącznie przez ten plik')
  const boxes = link.locator('[data-undo-unsure] input[type=checkbox]')
  await expect(boxes).toHaveCount(2)
  for (const b of await boxes.all()) await expect(b).not.toBeChecked()
  await expect(link.locator('[data-undo-unsure]')).toContainText('Niezaznaczone nadal liczą się na „Mój rachunek”')
  await expect(link.locator('[data-undo-preview]')).toHaveText('Wartość portfela: dziś 10 000,00 zł, po cofnięciu 10 000,00 zł.')
  // zaznaczenie wpłaty 500: podgląd przelicza się z wyborem
  await link.getByRole('checkbox', { name: /DEPOSIT 500 PLN/ }).check()
  await expect(link).toContainText('oraz 1 zaznaczoną operację niepewną')
  await expect(link.locator('[data-undo-preview]')).toHaveText('Wartość portfela: dziś 10 000,00 zł, po cofnięciu 9500,00 zł.')
  await confirm(link).click()
  await expect(page.getByText(/usunięto 1 operacji z pliku.*zostało 1 operacji o niepewnym pochodzeniu/)).toBeVisible()
  const left = await read(page, 'tx')
  expect(left.filter(t => t.source === 'csv').map(t => [t.type, t.symbol, t.quantity])).toEqual([['BUY', 'ABC', 5]])
  expect(await meta(page, 'importLinks')).toEqual([])
  expect(await meta(page, 'importUndone')).toEqual({ 'Fundusz|B': { to: [A.key] } })
  await hero(page, '9500,00 zł')
  // kolejny import tego pliku: zbieżny wpis pozostawiony na rachunku jest wskazany przed zapisem; bez zaznaczenia nie liczy się drugi raz
  await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
  const left1 = card(page).locator('[data-left="Fundusz|B"]')
  await expect(left1).toContainText('zostały operacje zbieżne z 1 wierszem tego pliku')
  await expect(left1.locator('input[type=checkbox]')).toHaveCount(1)
  await expect(left1.locator('input[type=checkbox]')).not.toBeChecked()
  await card(page).getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/1 nowych transakcji.*1 pominięto jako zapisane na innym rachunku/)).toBeVisible()
  const now = await read(page, 'tx')
  expect(now.filter(t => t.account === 'Fundusz|B').map(t => [t.type, t.amount])).toEqual([['DEPOSIT', 500]])
  await hero(page, '10 000,00 zł') // 9500 + wpłata 500 na osobnym rachunku; zakup ABC nie policzył się drugi raz
})

/** Jednorazowa awaria zapisu w wybranym miejscu – jak błąd bazy w trakcie transakcji. */
const failOnce = (page: Page, what: 'opening' | 'mark') => page.evaluate(what => {
  const w = window as any, P = IDBObjectStore.prototype as any
  w.__failed = 0
  for (const m of ['add', 'put']) {
    const orig = P[m]
    P[m] = function (this: IDBObjectStore, v: any, ...rest: unknown[]) {
      const hit = what === 'opening' ? this.name === 'tx' && v?.source === 'opening' : this.name === 'meta' && v?.key === 'importLinks' && v.value.some((l: any) => l.opening)
      if (hit && !w.__failed) { w.__failed = 1; throw new DOMException('wymuszona awaria zapisu', 'UnknownError') }
      return orig.call(this, v, ...rest)
    }
  }
}, what)

for (const [what, name] of [['opening', 'błąd zapisu bilansu otwarcia'], ['mark', 'błąd oznaczenia bilansu przy powiązaniu']] as const) {
  test(`#72 ${name}: komunikat „nie zaimportowano” jest prawdziwy – baza jak przed próbą, 10 000 zł po przeładowaniu; ponowienie zapisuje wszystko bez duplikatów, cofnięcie wraca do stanu początkowego`, async ({ page }) => {
    await seedT02(page)
    const before = await state(page)
    await failOnce(page, what)
    await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
    await card(page).locator('select').selectOption(A.key)
    await card(page).getByRole('button', { name: 'Zaimportuj' }).click()
    await expect(page.getByText(/fundusz\.csv: nie zaimportowano/)).toBeVisible()
    expect(await page.evaluate(() => (window as any).__failed)).toBe(1)
    const failed = await state(page)
    // poza wpisem „Do poprawy” o nieudanym pliku nic się nie zmieniło: brak operacji, przypisania, powiązania i bilansu
    expect({ ...failed, issues: [] }).toEqual({ ...before, issues: [] })
    expect(failed.issues).toHaveLength(1)
    await hero(page, '10 000,00 zł')
    // ponowienie: karta pyta od nowa, import z bilansem przechodzi w całości
    await linkFile(page)
    await expect(page.getByText(/uzupełniono bilansem otwarcia/)).toBeVisible()
    const rows = await read(page, 'tx')
    expect(rows.map(t => [t.source, t.type, t.symbol ?? null]).sort()).toEqual([['csv', 'BUY', 'ABC'], ['csv', 'DEPOSIT', null], ['opening', 'BUY', REST]].sort())
    expect(await meta(page, 'importLinks')).toMatchObject([{ from: 'Fundusz|B', to: A.key, opening: true }])
    await hero(page, '10 000,00 zł')
    await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
    await expect(page.getByText(/0 nowych transakcji.*2 już było/)).toBeVisible()
    expect((await read(page, 'tx')).length).toBe(3)
    // cofnięcie: bez operacji i bez bilansu, rachunek znów liczony z ręcznego stanu
    const link = await openUndo(page)
    await expect(link.locator('[data-undo-preview]')).toHaveText('Wartość portfela: dziś 10 000,00 zł, po cofnięciu 10 000,00 zł.')
    await confirm(link).click()
    await expect(page.getByText(/usunięto 2 operacji z pliku i bilans otwarcia/)).toBeVisible()
    const end = await state(page)
    expect(end.tx).toEqual([]); expect(end.snapshots).toEqual(before.snapshots); expect(end.accounts).toEqual(before.accounts)
    await hero(page, '10 000,00 zł')
  })
}

test('#72 świadomy import bez bilansu: 500 zł po przeładowaniu, bez wpisów bilansu i oznaczenia; cofnięcie wraca do 10 000 zł', async ({ page }) => {
  await seedT02(page)
  await linkFile(page, false)
  expect((await read(page, 'tx')).map(t => t.source)).toEqual(['csv', 'csv'])
  expect((await meta(page, 'importLinks'))[0].opening).toBeUndefined()
  await hero(page, '500,00 zł')
  const link = await openUndo(page)
  await expect(link.locator('[data-undo-preview]')).toHaveText('Wartość portfela: dziś 500,00 zł, po cofnięciu 10 000,00 zł.')
  await confirm(link).click()
  await expect(page.getByText(/Cofnięto dopisanie/)).toBeVisible()
  expect(await read(page, 'tx')).toEqual([])
  await hero(page, '10 000,00 zł')
})

test('#71 dwa cofnięcia tego samego pliku (z dwóch rachunków): zapis pamięta oba cele, kolejny import wymienia zbieżne wpisy osobno dla każdego rachunku i nie dopisuje ich drugi raz', async ({ page }) => {
  const C = acc(3, 'Drugi rachunek')
  await start(page, { accounts: [A, C], snapshots: [SNAP], prices: PRICES })
  const unmark = async () => { await edit(page, 'unmark'); await page.reload(); await expect(page.locator('.app')).toBeVisible() }
  const undoDefault = async () => { const link = await openUndo(page); await confirm(link).click(); await expect(page.getByText(/Cofnięto dopisanie/)).toBeVisible() }
  // 1. B → A, starsze dane bez znacznika, cofnięcie bez zaznaczania: obie operacje zostają na A
  await linkFile(page)
  await unmark()
  await undoDefault()
  expect(await meta(page, 'importUndone')).toEqual({ 'Fundusz|B': { to: [A.key] } })
  // 2. B → C: zbieżne wiersze jawnie jako odrębne operacje, potem cofnięcie bez zaznaczania: obie zostają także na C
  await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
  await card(page).locator('select').selectOption(C.key)
  for (const box of await card(page).locator('[data-left] input[type=checkbox]').all()) await box.check()
  await card(page).getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/2 nowych transakcji.*dopisano do: Drugi rachunek/)).toBeVisible()
  await unmark()
  await undoDefault()
  expect(await meta(page, 'importUndone')).toEqual({ 'Fundusz|B': { to: [A.key, C.key] } })
  const before = (await read(page, 'tx')).filter(t => t.type === 'DEPOSIT').map(t => [t.account, t.amount]).sort()
  expect(before).toEqual([[A.key, 500], [C.key, 500]])

  // 3. kolejny import: karta wymienia wpisy na OBU rachunkach (wcześniej tylko na ostatnim)
  await page.reload(); await expect(page.locator('.app')).toBeVisible()
  await importFiles(page, [{ name: 'fundusz.csv', text: CSV }])
  await expect(card(page).locator('[data-left-many]')).toContainText('na 2 rachunkach')
  await expect(card(page).locator(`[data-left-on="${A.key}"]`)).toContainText('Na rachunku „Mój rachunek” zostały operacje zbieżne z 2 wierszami')
  await expect(card(page).locator(`[data-left-on="${C.key}"]`)).toContainText('Na rachunku „Drugi rachunek” zostały operacje zbieżne z 2 wierszami')
  // karta mieści się w ekranie telefonu
  expect(await card(page).evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  await card(page).getByRole('button', { name: 'Zaimportuj' }).click()
  await expect(page.getByText(/0 nowych transakcji.*2 pominięto jako zapisane na innym rachunku/)).toBeVisible()
  await page.reload(); await expect(page.locator('.app')).toBeVisible()
  expect((await read(page, 'tx')).filter(t => t.type === 'DEPOSIT').map(t => [t.account, t.amount]).sort()).toEqual(before)
  expect((await read(page, 'tx')).filter(t => t.account === 'Fundusz|B')).toEqual([])
})

test('#72 starsze dane bez bilansu: karta cofnięcia wskazuje „Utwórz bilans” z wyceną po operacji; utworzenie przywraca 10 000 zł bez cofania, operacje i dopisanie zostają', async ({ page }) => {
  await seedT02(page)
  await linkFile(page, false) // dopisanie bez bilansu – jak po dawnej awarii zapisu
  await edit(page, 'unmark')
  await hero(page, '500,00 zł')
  const link = await openUndo(page)
  const box = link.locator('[data-undo-balance]')
  await expect(box).toContainText('Wycena rachunku „Mój rachunek” jest zaniżona i samo cofnięcie jej nie przywróci')
  await expect(box).toContainText('Pozostałe aktywa – opis właściciela – 9500,00 zł')
  await expect(box.locator('[data-undo-balance-preview]')).toHaveText('Wartość portfela: dziś 500,00 zł, po utworzeniu bilansu 10 000,00 zł.')
  await expect(link.locator('[data-undo-preview]')).toHaveText('Wartość portfela: dziś 500,00 zł, po cofnięciu 500,00 zł.')
  expect(await box.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  const before = await state(page)
  await box.locator('[data-undo-balance-go]').click()
  await expect(page.getByText(/Utworzono bilans otwarcia rachunku „Mój rachunek” \(wpisów: 1\)/)).toBeVisible()
  const after = await read(page, 'tx')
  expect(after.filter(t => t.source === 'csv')).toHaveLength(2)
  expect(after.filter(t => t.source === 'opening').map(t => [t.symbol, t.quantity * t.price])).toEqual([[REST, 9500]])
  expect(await meta(page, 'importLinks')).toEqual(before.meta.find(m => m.key === 'importLinks')!.value)
  await hero(page, '10 000,00 zł')
  // po utworzeniu bilansu karta cofnięcia już go nie proponuje
  const again = await openUndo(page)
  await expect(again.locator('[data-undo-balance]')).toHaveCount(0)
})

test('#72 po cofnięciu bez zaznaczania wycena zostaje zaniżona, a komunikat i zakładka Portfel prowadzą do „Utwórz bilans”', async ({ page }) => {
  await seedT02(page)
  await linkFile(page, false)
  await edit(page, 'unmark')
  await page.reload(); await expect(page.locator('.app')).toBeVisible()
  const link = await openUndo(page)
  await confirm(link).click()
  await expect(page.getByText(/Wycena rachunku nadal może być zaniżona: brakujące pozycje stanu przywraca „Utwórz bilans: Mój rachunek” w zakładce Portfel/)).toBeVisible()
  await hero(page, '500,00 zł')
  await tab(page, /Portfel/)
  await page.getByRole('button', { name: 'Utwórz bilans: Mój rachunek' }).click()
  await expect.poll(async () => (await read(page, 'tx')).filter(t => t.source === 'opening').length).toBe(1)
  await hero(page, '10 000,00 zł')
  expect((await read(page, 'tx')).filter(t => t.source === 'csv')).toHaveLength(2)
})
