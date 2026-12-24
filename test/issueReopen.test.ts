/** #230: rejestr „Do poprawy” – powrót błędu po samoczynnym zamknięciu i inny plik o tej samej nazwie. Dane fikcyjne, prawdziwy zapis w bazie. */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImportProblem } from '../src/core/types'

vi.mock('read-excel-file/universal-single-thread', () => ({ default: async () => [] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { db } = await import('../src/db')
const { recordIssues, recordFileFailure, closeWholeFile } = await import('../src/importer')
const { manualClose, REIMPORT_FIXED } = await import('../src/core/issueClose')

const ACC = 'mBank|1', FILE = 'historia.csv'
const row = (raw: string, date?: string): ImportProblem => ({ where: 'wiersz 7', raw, reason: 'nieznany rodzaj operacji', level: 'error', ...(date ? { date } : {}) })
const BAD = row('2024-03-10;COŚ;100', '2024-03-10')
const Y2024 = { from: '2024-01-01', to: '2024-12-31' }, Y2025 = { from: '2025-01-01', to: '2025-12-31' }
const all = () => db.issues.toArray()
const statuses = async () => (await all()).map(i => i.status)
const file = (name: string) => ({ name, size: 2048, lastModified: Date.parse('2026-01-01') }) as File

beforeEach(async () => { await db.issues.clear() })

describe('#230: błąd wiersza', () => {
  it('błędny → poprawiony → błędny: ta sama sprawa wraca do otwartych z wpisem w historii; czwarty import nie tworzy duplikatu', async () => {
    await recordIssues(FILE, 'mBank', ACC, [BAD], undefined, Y2024)
    expect(await statuses()).toEqual(['open'])
    await recordIssues(FILE, 'mBank', ACC, [], undefined, Y2024)
    expect(await statuses()).toEqual(['fixed'])
    expect((await all())[0].history!.at(-1)!.why).toBe(REIMPORT_FIXED)
    await recordIssues(FILE, 'mBank', ACC, [BAD], undefined, Y2024)
    const [i] = await all()
    expect(i.status).toBe('open')
    expect(i.history!.map(h => h.status)).toEqual(['open', 'fixed', 'open'])
    expect(i.history!.at(-1)!.why).toBe(`ponownie wykryte w ${FILE}`)
    await recordIssues(FILE, 'mBank', ACC, [BAD], undefined, Y2024)
    expect(await all()).toHaveLength(1)
    expect((await all())[0].history).toHaveLength(3)
  })
  it('sprawa pominięta i sprawa zamknięta ręcznie zostają, gdy błąd wraca', async () => {
    await recordIssues(FILE, 'mBank', ACC, [BAD, row('2024-04-01;INNE;5', '2024-04-01')], undefined, Y2024)
    const [a, b] = await all()
    await db.issues.update(a.id!, { status: 'ignored', history: [...a.history!, { at: 'x', status: 'ignored', why: 'pominięte przez Ciebie' }] })
    await db.issues.update(b.id!, manualClose(b, 'dopisane ręcznie')!)
    await recordIssues(FILE, 'mBank', ACC, [BAD, row('2024-04-01;INNE;5', '2024-04-01')], undefined, Y2024)
    const after = await all()
    expect(after.map(i => i.status)).toEqual(['ignored', 'fixed'])
    expect(after[1].manual).toBe(true)
    expect(after.map(i => i.history!.length)).toEqual([2, 2])
  })
  it('historia za 2025 pod tą samą nazwą nie zamyka wiersza z 2024; plik obejmujący datę wiersza – zamyka', async () => {
    await recordIssues(FILE, 'mBank', ACC, [BAD], undefined, Y2024)
    await recordIssues(FILE, 'mBank', ACC, [], undefined, Y2025)
    expect(await statuses()).toEqual(['open'])
    await recordIssues(FILE, 'mBank', ACC, [], undefined, null)
    expect(await statuses()).toEqual(['open'])
    await recordIssues(FILE, 'mBank', ACC, [], undefined, { from: '2024-03-01', to: '2025-06-30' })
    expect(await statuses()).toEqual(['fixed'])
  })
  it('wiersz bez daty zostaje otwarty mimo ponownego importu bez tego błędu', async () => {
    await recordIssues(FILE, 'mBank', ACC, [row('za mało kolumn')], undefined, Y2024)
    await recordIssues(FILE, 'mBank', ACC, [], undefined, Y2024)
    expect(await statuses()).toEqual(['open'])
  })
})

describe('#230: cały plik', () => {
  it('błędny → wskazany poprawiony → błędny: otwarty → poprawiony → otwarty, bez duplikatu', async () => {
    await recordFileFailure(file(FILE), 'popraw 2 wierszy')
    expect(await statuses()).toEqual(['open'])
    await closeWholeFile(FILE)
    expect(await statuses()).toEqual(['fixed'])
    await recordFileFailure(file(FILE), 'popraw 2 wierszy')
    const [i] = await all()
    expect(i.status).toBe('open')
    expect(i.history!.map(h => h.status)).toEqual(['open', 'fixed', 'open'])
    await recordFileFailure(file(FILE), 'popraw 2 wierszy')
    expect(await all()).toHaveLength(1)
    expect((await all())[0].history).toHaveLength(3)
  })
  it('zapis problemów innego pliku o tej samej nazwie (udany import) nie zamyka sprawy całego pliku', async () => {
    await recordFileFailure(file(FILE), 'popraw 2 wierszy')
    await recordIssues(FILE, 'CSV', 'D|A', [], undefined, Y2025)
    expect(await statuses()).toEqual(['open'])
  })
  it('sprawa całego pliku pominięta przez użytkownika zostaje pominięta, gdy błąd wraca', async () => {
    await recordFileFailure(file(FILE), 'popraw 2 wierszy')
    const [i] = await all()
    await db.issues.update(i.id!, { status: 'ignored', history: [...i.history!, { at: 'x', status: 'ignored', why: 'pominięte przez Ciebie' }] })
    await recordFileFailure(file(FILE), 'popraw 2 wierszy')
    expect(await statuses()).toEqual(['ignored'])
  })
})

describe('#230: niezgodność z raportem (kontrola)', () => {
  it('otwarta → uzgodniona → otwarta', async () => {
    const m: ImportProblem = { where: 'raport', raw: 'ABC: z historii 1, w raporcie 2', reason: 'różnica', level: 'mismatch', symbol: 'ABC' }
    const scope = { account: ACC, positions: true, cash: false }
    await recordIssues(FILE, 'mBank', ACC, [m], scope)
    await recordIssues(FILE, 'mBank', ACC, [], scope)
    expect(await statuses()).toEqual(['fixed'])
    await recordIssues(FILE, 'mBank', ACC, [m], scope)
    expect(await statuses()).toEqual(['open'])
  })
})

describe('#230: mBank – historia transakcji i historia finansowa pod tą samą nazwą', () => {
  const head = (kind: string) => `mBank S.A.\n\neMAKLER - ${kind}\n\n#Nr rachunku mBM\n11112222\n\n#Data od\n01.01.2024\n#Data do\n31.12.2024\n\n`
  const FIN_BAD = head('Historia finansowa') + 'Data;Opis;Kwota\n20.06.2024 15:00:00;Dywidenda: DP: 2024-06-10 IE0000000001 (ALFA);20,00\n15.03.2024 08:00:00;Cos nowego;100,00\n'
  const FIN_OK = head('Historia finansowa') + 'Data;Opis;Kwota\n20.06.2024 15:00:00;Dywidenda: DP: 2024-06-10 IE0000000001 (ALFA);20,00\n10.01.2024 08:00:00;Dywidenda: DP: 2024-01-05 IE0000000001 (ALFA);5,00\n'
  const trans = (day: string) => head('Historia transakcji') + 'Czas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta\n' +
    `${day} 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN\n`
  const csv = (text: string) => ({ name: 'historia.csv', size: text.length, lastModified: 0, arrayBuffer: async () => new TextEncoder().encode(text).buffer }) as unknown as File
  const rowIssues = async () => (await all()).filter(i => i.level === 'error')

  beforeEach(async () => { await Promise.all([db.tx.clear(), db.accounts.clear(), db.snapshots.clear(), db.meta.clear()]) })

  it('pięć kroków: transakcje z tego samego dnia nie zamykają błędu historii finansowej; poprawiona historia finansowa – zamyka', async () => {
    const { importFile } = await import('../src/importer')
    await importFile(csv(FIN_BAD))
    let [i] = await rowIssues()
    expect([i.status, i.kind, i.date?.slice(0, 10)]).toEqual(['open', 'finanse', '2024-03-15'])
    await importFile(csv(trans('15.04.2024')))
    expect((await rowIssues()).map(x => x.status)).toEqual(['open'])
    await importFile(csv(trans('15.03.2024')))
    expect((await rowIssues()).map(x => x.status)).toEqual(['open'])
    await importFile(csv(FIN_BAD));
    [i] = await rowIssues()
    expect([i.status, i.history!.length]).toEqual(['open', 1])
    await importFile(csv(FIN_OK));
    [i] = await rowIssues()
    expect(i.status).toBe('fixed')
    expect(i.history!.at(-1)!.why).toBe(REIMPORT_FIXED)
  })
  it('starszy wpis bez rodzaju historii nie zamyka się sam; nowe pole przechodzi przez kopię', async () => {
    const { importFile } = await import('../src/importer')
    const { exportAll } = await import('../src/db')
    const { checkBackup, checkRows } = await import('../src/core/backup')
    await importFile(csv(FIN_BAD))
    const data = await exportAll() as Record<string, any>
    expect(data.issues.find((x: any) => x.level === 'error').kind).toBe('finanse')
    expect(() => checkBackup(data)).not.toThrow()
    expect(checkRows(data)).toEqual([])
    const [i] = await rowIssues()
    await db.issues.where(':id').equals(i.id!).modify(x => { delete x.kind })
    await importFile(csv(FIN_OK))
    expect((await rowIssues()).map(x => x.status)).toEqual(['open'])
  })
})
