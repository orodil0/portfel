import { describe, expect, it } from 'vitest'
import { afterTerm, type Loan } from '../src/core/loans'

const loan = (balances: Loan['balances']): Loan => ({ id: 'l', kind: 'loan', type: 'gotówkowy', name: 'K', currency: 'PLN', principal: 1200, start: '2025-01-10', months: 12, rates: [{ from: '2025-01-10', rate: 0 }], installments: 'równe', overpayments: [], balances })

describe('#207: kwota po planowanej ostatniej racie', () => {
  it('saldo z banku z dnia ostatniej raty zostaje do sprawdzenia', () => {
    expect(afterTerm(loan([{ date: '2026-01-10', amount: 90 }]))).toEqual({ planned: '2026-01-10', date: '2026-02-10', amount: 90 })
  })
  it('harmonogram w terminie nie ostrzega', () => {
    expect(afterTerm(loan([]))).toBeNull()
    expect(afterTerm(loan([{ date: '2025-06-10', amount: 500 }]))).toBeNull()
    expect(afterTerm(loan([{ date: '2026-01-10', amount: 0 }]))).toBeNull()
  })
})
