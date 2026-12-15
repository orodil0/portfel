import Dexie, { type Table } from 'dexie'
import type { Account, ImportIssue, Loss, Valuation, Price, Snapshot, Tx, XtbCash, XtbClosed, XtbLot } from './core/types'

/** Wszystkie dane leżą wyłącznie w IndexedDB tej przeglądarki. */
export interface RawXtb { key: string; account: string; kind: 'closed' | 'cash' | 'lot'; asOf: string; data: XtbClosed | XtbCash | XtbLot }
export interface Meta { key: string; value: any }

class PortfelDB extends Dexie {
  tx!: Table<Tx, number>
  accounts!: Table<Account, string>
  raw!: Table<RawXtb, string>
  snapshots!: Table<Snapshot, string>
  prices!: Table<Price, string>
  losses!: Table<Loss, number>
  meta!: Table<Meta, string>
  issues!: Table<ImportIssue, number>
  valuations!: Table<Valuation, [string, string]>
  constructor() {
    super('portfel')
    this.version(1).stores({
      tx: '++id, account, date, type, symbol, source, &extId',
      accounts: 'key',
      raw: 'key, account, kind',
      snapshots: 'account',
      prices: 'symbol',
      losses: 'year',
      meta: 'key',
    })
    this.version(2).stores({ issues: '++id, &key, status, account', valuations: '[account+date], account' })
  }
}
export const db = new PortfelDB()

export async function getMeta<T>(key: string, def: T): Promise<T> {
  return ((await db.meta.get(key))?.value as T) ?? def
}
export const setMeta = (key: string, value: unknown) => db.meta.put({ key, value })

/** Kopia zapasowa / przeniesienie na inne urządzenie. */
export async function exportAll() {
  return { app: 'portfel', version: 1, exportedAt: new Date().toISOString(),
    tx: await db.tx.toArray(), accounts: await db.accounts.toArray(), raw: await db.raw.toArray(),
    snapshots: await db.snapshots.toArray(), prices: await db.prices.toArray(), losses: await db.losses.toArray(), issues: await db.issues.toArray(), valuations: await db.valuations.toArray() }
}
export async function importAll(d: any) {
  if (d?.app !== 'portfel') throw new Error('To nie jest kopia zapasowa tej aplikacji.')
  await db.transaction('rw', [db.tx, db.accounts, db.raw, db.snapshots, db.prices, db.losses, db.issues, db.valuations], async () => {
    await Promise.all([db.tx.clear(), db.accounts.clear(), db.raw.clear(), db.snapshots.clear(), db.prices.clear(), db.losses.clear(), db.issues.clear(), db.valuations.clear()])
    if (d.issues) await db.issues.bulkPut(d.issues)
    if (d.valuations) await db.valuations.bulkPut(d.valuations)
    await db.tx.bulkAdd(d.tx); await db.accounts.bulkPut(d.accounts); await db.raw.bulkPut(d.raw)
    await db.snapshots.bulkPut(d.snapshots); await db.prices.bulkPut(d.prices); await db.losses.bulkPut(d.losses)
  })
}
export async function wipe() { await db.delete(); location.reload() }
