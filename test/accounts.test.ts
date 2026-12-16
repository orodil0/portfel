import { describe, expect, it } from 'vitest'
import { activeAccounts, leftovers, newAccountKey } from '../src/core/accounts'
import { scopeOptions } from '../src/core/view'
import type { Account, Tx } from '../src/core/types'

const acc = (key: string, extra: Partial<Account> = {}): Account => ({ key, broker: key.split('|')[0], number: key.split('|')[1], label: key, wrapper: 'Zwykły', ...extra })
const tx = (p: Partial<Tx>): Tx => ({ account: 'A|1', date: '2026-01-01', type: 'DEPOSIT', quantity: 0, price: 0, currency: 'PLN', fee: 0, amount: 0, source: 'manual', ...p })

describe('ręczne rachunki i archiwum (plan B1)', () => {
  it('klucz: instytucja + numer; bez numeru unikalny znacznik; duplikat odrzucony', () => {
    expect(newAccountKey('Bossa', '123', new Set()).key).toBe('Bossa|123')
    expect(newAccountKey(' ', '', new Set(), 1e12).key).toMatch(/^Własny\|R[0-9A-Z]+$/)
    expect(() => newAccountKey('Bossa', '123', new Set(['Bossa|123']))).toThrow(/już istnieje/)
  })

  it('co zostaje na rachunku: papiery i gotówka per waluta', () => {
    const t = [tx({ amount: 1000 }), tx({ type: 'BUY', symbol: 'X', quantity: 2, price: 100, fee: 1 }), tx({ type: 'SELL', symbol: 'X', quantity: 2, price: 150, fee: 1 }),
      tx({ type: 'WITHDRAWAL', amount: -1098 }), tx({ account: 'B|2', amount: 5 })]
    expect(leftovers(t, 'A|1')).toEqual({ positions: [], cash: [] })
    expect(leftovers(t.slice(0, 2), 'A|1')).toEqual({ positions: [{ symbol: 'X', quantity: 2 }], cash: [{ currency: 'PLN', amount: 799 }] })
  })

  it('archiwum: poza listą aktywnych, w widokach na końcu z oznaczeniem', () => {
    const list = [acc('A|1', { archived: '2026-12-01' }), acc('A|2')]
    expect(activeAccounts(list).map(a => a.key)).toEqual(['A|2'])
    expect(scopeOptions(list).map(o => o.label)).toEqual(['Wszystkie portfele (suma)', 'A – 2 rachunki razem', '  A|2', '  A|1 · archiwum'])
  })
})
