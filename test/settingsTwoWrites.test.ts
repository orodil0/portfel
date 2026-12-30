/** #310: równoczesne zmiany jednego ustawienia-mapy nie nadpisują się. Dane fikcyjne. */
import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
const { db, getMeta, setMeta, setMetaEntry, addMetaItem } = await import('../src/db')
const { saveAccountPrice } = await import('../src/ui/Prices')

it('dwa zapisy naraz zostają oba, ten sam wpis – wygrywa późniejszy, usunięcie nie rusza reszty', async () => {
  await db.meta.clear()
  await Promise.all([saveAccountPrice('DOM|1', 'ALFA', { price: 1, currency: 'PLN' }), saveAccountPrice('DOM|1', 'BETA', { price: 2, currency: 'PLN' })])
  expect(Object.keys(await getMeta('accountPrices', {})).sort()).toEqual(['DOM|1§ALFA', 'DOM|1§BETA'])
  await Promise.all([setMetaEntry('m', 'a', 1), setMetaEntry('m', 'a', 2)])
  expect(await getMeta('m', {})).toEqual({ a: 2 })
  await setMeta('m', { a: 1, b: 2 })
  await Promise.all([setMetaEntry('m', 'a', undefined), setMetaEntry('m', 'c', false), addMetaItem('l', 'x'), addMetaItem('l', 'y'), addMetaItem('l', 'x')])
  expect(await getMeta('m', {})).toEqual({ b: 2, c: false })
  expect(await getMeta('l', [])).toEqual(['x', 'y'])
})
