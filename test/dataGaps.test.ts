import { describe, expect, it } from 'vitest'
import { dataGaps, gapText, withoutPrices, type GapInput } from '../src/core/dataGaps'

const none: GapInput = { missingPrices: 0, unpricedCost: 0, missingNoCost: 0, untrackedAccounts: 0, untracked: 0, fx: null, hasTx: true, quotesMissing: false, unquoted: 0, hasReports: false, pendingFlows: 0, loading: false }
const kinds = (i: Partial<GapInput>) => dataGaps({ ...none, ...i }).map(g => g.kind)

describe('10: lista braków danych', () => {
  it('komplet danych – brak wpisów', () => expect(dataGaps(none)).toEqual([]))
  it('brak bieżącej ceny: liczba pozycji i koszt', () => {
    const [g] = dataGaps({ ...none, missingPrices: 1, unpricedCost: 2000 })
    expect(g).toMatchObject({ kind: 'price', count: 1, amount: 2000, text: 'Brak bieżącej ceny: 1 poz.', href: '#brakujace-ceny' })
  })
  it('pozycja z raportu bez ceny i kosztu ma własny dopisek', () => {
    expect(dataGaps({ ...none, missingPrices: 1, missingNoCost: 1 })[0].text).toBe('Brak bieżącej ceny: 1 poz. (brak ceny i kosztu)')
    expect(dataGaps({ ...none, missingPrices: 3, missingNoCost: 1, unpricedCost: 500 })[0].text).toBe('Brak bieżącej ceny: 3 poz. (w tym 1: brak ceny i kosztu)')
  })
  it('brak kosztu zakupu albo historii wpłat: rachunki i kwota', () => {
    const [g] = dataGaps({ ...none, untrackedAccounts: 2, untracked: 12000, hasReports: true })
    expect(g).toMatchObject({ kind: 'cost', count: 2, amount: 12000, text: 'Brak kosztu zakupu albo historii wpłat: 2 rachunki' })
  })
  it('brak kursu waluty', () => expect(dataGaps({ ...none, fx: 'USD' })[0]).toMatchObject({ kind: 'fx', text: 'Brak kursu waluty: USD' }))
  it('brak notowań w okresie', () => {
    expect(gapText(dataGaps({ ...none, quotesMissing: true }), 'quotes')).toBe('Masz operacje, brakuje notowań za wybrany okres')
    expect(dataGaps({ ...none, unquoted: 2 })[0]).toMatchObject({ kind: 'quotes', count: 2 })
    // w trakcie wczytywania nie zgłaszamy jeszcze braku notowań
    expect(kinds({ unquoted: 2, loading: true })).toEqual(['loading'])
  })
  it('brak operacji', () => {
    expect(kinds({ hasTx: false })).toEqual(['history'])
    expect(kinds({ hasTx: false, hasReports: true })).toEqual([])
  })
  it('wpłata czekająca na nowszą wycenę', () => expect(dataGaps({ ...none, pendingFlows: 1, hasReports: true })[0]).toMatchObject({ kind: 'pendingFlow', text: 'Wpisane wpłaty czekają na nowszą wycenę: 1 rachunek' }))
  it('notowania w trakcie wczytywania', () => {
    expect(dataGaps({ ...none, loading: true })[0]).toMatchObject({ kind: 'loading', text: 'Wczytuję notowania…' })
    expect(kinds({ hasTx: false, loading: true })).toEqual(['history'])
  })
  it('kilka braków naraz: kolejność cena > koszt > kurs > notowania', () => {
    expect(kinds({ unquoted: 1, fx: 'EUR', untrackedAccounts: 1, untracked: 10, missingPrices: 2, pendingFlows: 1 })).toEqual(['price', 'cost', 'fx', 'quotes', 'pendingFlow'])
  })
  it('dopisek sumy częściowej', () => { expect(withoutPrices(1)).toBe('bez 1 ceny'); expect(withoutPrices(3)).toBe('bez 3 cen') })
})
