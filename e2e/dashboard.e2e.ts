/** Audyt #93 (po #150): okres „Max” dla samej gotówki i rachunku z raportów – bez notowań. Dane fikcyjne. */
import { test, expect, start, acc, tx } from './helpers'

test('„Max” bez notowań: A (wpłata 2000 z 1.06.2026) + B (wycena 1000 i wpłata 1000 z 1.02.2025, stan 1100) – początek 1.02.2025, koniec 3100, wynik 100 po potwierdzeniu wpłat', async ({ page }) => {
  await start(page, {
    accounts: [acc(1, 'A'), acc(2, 'B')],
    tx: [tx('Test|1', '2026-06-01', 'DEPOSIT', { amount: 2000 })],
    snapshots: [{ account: 'Test|2', broker: 'Test', number: '2', asOf: '2026-12-10T12:00:00.000Z', cash: 1100, positions: [], manual: true }],
    valuations: [{ account: 'Test|2', date: '2025-02-01', cash: 1000, instruments: 0, foreign: 0, total: 1000, source: 'raport' }],
    meta: [{ key: 'capitalFlows', value: { 'Test|2': [{ mode: 'day', when: '2025-02-01', amount: 1000 }] } }],
  })
  const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Wartość portfela w czasie' }) })
  await card.getByRole('button', { name: 'Max' }).click()
  // przed potwierdzeniem wpłat: pełna wartość od pierwszej wyceny, zmiana wyceny B poza wynikiem
  await expect(card).toContainText('3100 zł · zmiana w okresie +2100 zł, z tego wpłaty minus wypłaty +2000 zł i wynik +0 zł oraz zmiana wyceny rachunków z raportów +100 zł')
  await expect(card).not.toContainText('Za mało danych')
  await expect(card).toContainText('2025') // oś czasu sięga 2025 r.
  // po potwierdzeniu kompletności wpłat rachunek B wchodzi do wyniku: wynik 100 zł
  await page.getByRole('button', { name: /Potwierdzam: to wszystkie wpłaty i wypłaty/ }).click()
  await expect(card).toContainText('3100 zł · zmiana w okresie +2100 zł, z tego wpłaty minus wypłaty +2000 zł i wynik +100 zł')
  // sam rachunek A (tylko gotówka): wykres od wpłaty, a nie „Za mało danych”
  const pick = page.getByRole('combobox').first()
  await pick.selectOption({ label: 'A' })
  await expect(card).toContainText('2000 zł')
  await expect(card).not.toContainText('Za mało danych')
  // sam rachunek B
  await pick.selectOption({ label: 'B' })
  await expect(card).toContainText('1100 zł · zmiana w okresie +100 zł')
})
