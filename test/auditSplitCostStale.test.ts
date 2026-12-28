import 'fake-indexeddb/auto'
/** #301: cofnięcie rozdziału i nieaktualny koszt. Próby losowe z zapisem składu i zmianą raportu: podgląd = zapis; po cofnięciu koszt = suma znanych kosztów części albo nieznany (albo przywrócona kwota całości). Dane fikcyjne. */
import { expect, it, vi } from 'vitest'
vi.stubGlobal('fetch', async () => { throw new Error('bez sieci') })
const { db, getMeta } = await import('../src/db')
const { buildModel, readModelData } = await import('../src/model')
const { previewSymbolSplit, saveSymbolSplit } = await import('../src/symbolSplits')
const { ensureCostBasis, saveReportCost } = await import('../src/costBasis')
const I = ['DE0000000001', 'DE0000000002', 'FR0000000003'], ID = `ABC~${I[1]}`
const rows = async () => (await buildModel(db, await readModelData())).holdings.map(h => [h.account, h.symbol, h.quantity, h.costUnknown ? null : h.cost] as [string, string, number, number | null]).sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]))
it('losowo', async () => {
  const bad: string[] = []; let sums = 0, unknown = 0, restored = 0
  for (let s = 1; s <= 400; s++) {
    let x = s * 7919; const r = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff }
    await Promise.all(db.tables.map(t => t.clear())); const log: string[] = []
    const c = () => (r() < 0.5 ? null : Math.floor(r() * 300))
    const state = async (split: boolean) => { for (const [key, manual] of [['X|1', false], ['Y|2', true]] as const) {
      await db.accounts.put({ key, broker: key[0], number: key[2], label: key, wrapper: 'Zwykły', ...(manual ? { manual: true } : {}) } as any)
      const ps = I.filter(() => r() < 0.7).map(isin => ({ symbol: 'ABC', name: 'ABC', ...(manual ? {} : { isin }), quantity: r() < 0.7 ? 1 : 2, price: 100, currency: 'PLN', value: 100, valueCurrency: 'PLN', cost: c() })).slice(0, manual ? 1 : 3) as any[]
      if (manual && split && r() < 0.7) ps.push({ symbol: ID, name: 'B', quantity: 1, price: 100, currency: 'PLN', value: 100, valueCurrency: 'PLN', cost: c() })
      await db.snapshots.put({ account: key, broker: key[0], number: key[2], asOf: '2026-03-09T12:00:00.000Z', cash: 0, cashCurrency: 'PLN', positions: ps, ...(manual ? { manual: true } : {}) } as any)
      log.push(key + ' ' + JSON.stringify(ps.map(p => [p.symbol, p.isin, p.cost]))) } }
    const type = async () => { const v: any = {}; for (const h of await rows()) if (h[3] === null && r() < 0.6) v[`${h[0]}§${h[1]}`] = Math.floor(r() * 300); for (const [k, c] of Object.entries(v)) { const i = k.lastIndexOf('§'); await saveReportCost(k.slice(0, i), k.slice(i + 1), c as number) }; log.push('koszty ' + JSON.stringify(v)) }
    const apply = async (d: any, tag: string) => { const e = await previewSymbolSplit('ABC', d); await saveSymbolSplit('ABC', d, e.print); log.push(tag)
      const got = JSON.stringify(await rows()), want = JSON.stringify(e.holdings.after.map(h => [h.account, h.symbol, h.quantity, h.cost]).sort((a: any, b: any) => (a[0] + a[1]).localeCompare(b[0] + b[1])))
      if (got !== want) bad.push(`${s} PODGLĄD ${log.join('; ')}\n ${want}\n ${got}`) }
    const dec = (isins: string[]) => ({ symbol: 'ABC', parts: [{ id: ID, name: 'B', isins }], accounts: {}, ops: {}, at: '2026-03-10T10:00:00.000Z' })
    await state(false); if (r() < 0.5) await type()
    const start = await rows(); await apply(dec([I[1]!]), 'ROZDZIAŁ'); if (r() < 0.5) await state(true); if (r() < 0.3) await ensureCostBasis()
    if (r() < 0.7) await type()
    if (r() < 0.3) { await apply(dec([I[1]!, I[2]!]), 'POPRAWKA'); if (r() < 0.5) await type() }
    const parts = await rows(), stash = (await getMeta<any>('symbolSplits', {})).ABC?.grouped ?? {}
    await apply(null, 'COFNIĘCIE'); const end = (await rows()).map(x => JSON.stringify(x)).join(); await ensureCostBasis(); if ((await rows()).map(x => JSON.stringify(x)).join() !== end) bad.push(s + ' ENSURE')
    const costs = await getMeta<any>('reportCosts', {}), basis = await getMeta<any>('reportCostBasis', {}); if (Object.keys(basis).sort().join() !== Object.keys(costs).sort().join()) bad.push(`${s} SKŁAD bez kosztu ${log.join('; ')} ${JSON.stringify([costs, basis])}`)
    for (const [account, , , cost] of await rows()) {
      const mine = parts.filter(p => p[0] === account), known = mine.every(p => p[3] !== null), sum = mine.reduce((a, p) => a + (p[3] ?? 0), 0)
      if (known ? cost === sum : cost === null) { known ? sums++ : unknown++; continue }
      if (stash[account] && (stash[account].cost === cost || (cost === null && costs[`${account}§ABC`] === stash[account].cost))) { restored++; continue }
      bad.push(`${s} SUMA ${account} ${log.join('; ')}\n części ${JSON.stringify(mine)} po ${cost} odłożone ${JSON.stringify(stash)} start ${JSON.stringify(start)}`)
    }
  }
  console.log({ sums, unknown, restored, bad: bad.length }, bad.slice(0, 4).join('\n\n'))
  expect(bad.length).toBe(0)
}, 60_000)

it('cofnięcie: kwota dla obecnego składu wygrywa z nieaktualną, a podgląd wymienia pominiętą', async () => {
  await Promise.all(db.tables.map(t => t.clear()))
  await db.accounts.put({ key: 'X|1', broker: 'X', number: '1', label: 'X', wrapper: 'Zwykły' } as never)
  const report = (isin: string) => db.snapshots.put({ account: 'X|1', broker: 'X', number: '1', asOf: '2026-03-09T12:00:00.000Z', cash: 0, cashCurrency: 'PLN', positions: [{ symbol: 'ABC', name: 'ABC', isin, quantity: 1, price: 100, currency: 'PLN', value: 100, valueCurrency: 'PLN', cost: null }] } as never)
  await report(I[2]!)
  await saveReportCost('X|1', 'ABC', 277)
  const split = { symbol: 'ABC', parts: [{ id: ID, name: 'B', isins: [I[1]!] }], accounts: {}, ops: {}, at: '2026-03-10T10:00:00.000Z' }
  await saveSymbolSplit('ABC', split, (await previewSymbolSplit('ABC', split)).print)
  await report(I[1]!)
  await saveReportCost('X|1', ID, 55)
  const e = await previewSymbolSplit('ABC', null)
  expect(e.settings.filter(c => c.note === 'outdated').map(c => [c.key, c.value])).toEqual([['X|1§ABC', 277]])
  await saveSymbolSplit('ABC', null, e.print)
  expect(await getMeta('reportCosts', {})).toEqual({ 'X|1§ABC': 55 })
  expect(await rows()).toEqual([['X|1', 'ABC', 1, 55]])
})
