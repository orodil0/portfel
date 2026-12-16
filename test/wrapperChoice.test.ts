import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))
const { db } = await import('../src/db')
const { ensureAccount } = await import('../src/importer')
beforeEach(async () => { await db.accounts.clear() })

describe('rodzaj rachunku: decyduje użytkownik', () => {
  it('import proponuje, kolejny plik może doprecyzować propozycję', async () => {
    const k = await ensureAccount('mBank', '123')
    expect((await db.accounts.get(k))!.wrapper).toBe('Zwykły')
    await ensureAccount('mBank', '123', 'IKZE')
    expect((await db.accounts.get(k))!.wrapper).toBe('IKZE')
  })
  it('wybór użytkownika nie jest nadpisywany przy ponownym imporcie', async () => {
    const k = await ensureAccount('mBank', '123', 'IKZE')
    await db.accounts.update(k, { wrapper: 'IKE', wrapperSet: true })
    await ensureAccount('mBank', '123', 'IKZE')
    expect((await db.accounts.get(k))!.wrapper).toBe('IKE')
  })
})
