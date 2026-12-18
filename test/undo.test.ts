import { describe, expect, it } from 'vitest'
import { dismissUndo, offerUndo, pendingUndo } from '../src/ui/Undo'

describe('A08: cofnięcie usunięcia', () => {
  it('ostatnie usunięcie da się przywrócić; nowe zastępuje poprzednie', async () => {
    const rows = new Map([[1, 'a'], [2, 'b']])
    const del = (id: number) => { const v = rows.get(id)!; rows.delete(id); offerUndo(`Usunięto ${id}`, async () => { rows.set(id, v) }) }
    del(1)
    expect(pendingUndo()?.label).toBe('Usunięto 1')
    del(2)
    expect(pendingUndo()?.label).toBe('Usunięto 2')
    await pendingUndo()!.restore()
    expect([...rows.keys()]).toEqual([2])
  })
  it('zamknięcie starego paska nie zamyka nowszego', () => {
    offerUndo('pierwsze', async () => {}); const first = pendingUndo()!.id
    offerUndo('drugie', async () => {})
    dismissUndo(first)
    expect(pendingUndo()?.label).toBe('drugie')
    dismissUndo()
    expect(pendingUndo()).toBeNull()
  })
})
