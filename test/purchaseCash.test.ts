import { describe, expect, it } from 'vitest'
import { purchaseShortfall } from '../src/core/purchaseCash'

// Ręczny zakup obligacji: 10 × 100 zł = 1000 zł. Dane fikcyjne.
const buy = (extra = {}) => ({ type: 'BUY' as const, quantity: 10, price: 100, fee: 0, currency: 'PLN', ...extra })
describe('kontrola gotówki przy ręcznym zakupie', () => {
  it('środków wystarcza (także co do grosza): brak niedoboru', () => {
    expect(purchaseShortfall(buy(), [{ currency: 'PLN', amount: 1500 }])).toBeNull()
    expect(purchaseShortfall(buy(), [{ currency: 'PLN', amount: 1000 }])).toBeNull()
  })
  it('brak środków: niedobór = koszt z prowizją − gotówka', () => {
    expect(purchaseShortfall(buy({ fee: 2.5 }), [{ currency: 'PLN', amount: 500 }])).toEqual({ need: 1002.5, have: 500, missing: 502.5, currency: 'PLN' })
    expect(purchaseShortfall(buy(), [])).toMatchObject({ have: 0, missing: 1000 })
  })
  it('liczy tylko gotówkę w walucie zakupu', () => {
    expect(purchaseShortfall(buy({ currency: 'EUR' }), [{ currency: 'PLN', amount: 99999 }])).toMatchObject({ missing: 1000, currency: 'EUR' })
  })
  it('inne operacje, zakup bez ilości lub ceny i nieznane saldo z raportu nie są kontrolowane', () => {
    expect(purchaseShortfall(buy({ type: 'SELL' as any }), [])).toBeNull()
    expect(purchaseShortfall(buy({ quantity: 0 }), [])).toBeNull()
    expect(purchaseShortfall(buy({ price: NaN }), [])).toBeNull()
    expect(purchaseShortfall(buy(), [], true)).toBeNull()
  })
})
