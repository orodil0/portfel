import { describe, expect, it } from 'vitest'
import { defaultAccount } from '../src/core/txDefaults'

const a = (key: string, archived?: string) => ({ key, broker: key.split('|')[0], number: key, label: key, wrapper: 'Zwykły' as const, archived })

describe('zalecenie 01: rachunek docelowy nowej operacji', () => {
  const two = [a('X|1'), a('Y|1', '2026-01-01'), a('Y|2')]
  it('filtr na aktywny rachunek jest celem', () => {
    expect(defaultAccount({ filter: 'Y|2', accounts: two })).toBe('Y|2')
  })
  it('filtr na rachunek w archiwum nie jest celem', () => {
    expect(defaultAccount({ filter: 'Y|1', accounts: two })).toBeUndefined()
    expect(defaultAccount({ filter: 'Y|1', accounts: [a('X|1'), a('Y|1', '2026-01-01')] })).toBe('X|1')
  })
  it('filtr „wszystkie” przy wielu rachunkach: brak domyślnego, formularz prosi o wybór', () => {
    expect(defaultAccount({ filter: '', accounts: two })).toBeUndefined()
  })
  it('jeden aktywny rachunek jest celem bez pytania', () => {
    expect(defaultAccount({ filter: '', accounts: [a('X|1'), a('Y|1', '2026-01-01')] })).toBe('X|1')
  })
  it('brak aktywnych rachunków i nieznany filtr', () => {
    expect(defaultAccount({ filter: '', accounts: [a('Y|1', '2026-01-01')] })).toBeUndefined()
    expect(defaultAccount({ filter: '', accounts: [] })).toBeUndefined()
    expect(defaultAccount({ filter: 'usunięty', accounts: [a('X|1')] })).toBe('X|1')
  })
})
