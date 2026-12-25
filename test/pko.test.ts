import { describe, expect, it } from 'vitest'
import { detectPkoRaport, detectPkoWycena, parsePkoRaport, parsePkoWycena } from '../src/brokers/pko/reports'

// Dane fikcyjne w układzie wydruków PKO Supermakler (tekst tak, jak składa go aplikacja z PDF).
const WYCENA = `WYCENA NA DZIEŃ : 2026-12-15
Stan na: 2026-12-15 17:20:49
Rachunek inwestycyjny: 11223344
Wycena instr. i środków finansowych [PLN]: 12 600,00
Środki finansowe sumaryczne [PLN]: 1 000,00
Instrumenty finansowe [PLN]: 11 600,00
Instrument finansowy Ilość Kurs Data ustal. kursu Wartość Udział %
(PLN)
ETFX 20 300,00 PLN 15.12.2026 6 000,00 PLN 47,62%
EDO0732 1 200 1,50 PLN 15.12.2026 1 800,00 PLN 14,29%
Strona 1 / 2
Instrument finansowy Ilość Kurs Data ustal. kursu Wartość Udział %
EDO0732 30 120,00 PLN 15.12.2026 3 600,00 PLN 28,57%
coś dziwnego 7
Razem 11 400,00 PLN
Szczegółowa wycena walorów
Brak danych do wyświetlenia`

const RAPORT = `RAPORT WYCENY PORTFELA
Stan na: 2026-12-15 17:22:12
Rachunek inwestycyjny: 11223344
Data start: 01.01.2025 Data stop: 31.12.2025
Wycena za dni
Data wyceny Wycena Wycena Wycena zagranicznych Wycena całkowita
31.12.2025 326,22 PLN 102 900,12 PLN 0,00 PLN 103 226,34 PLN
Strona 1 / 11
30.12.2025 326,22 PLN 102 889,07 PLN 0,00 PLN 103 215,29 PLN
29.12.2025 326,22 PLN 102 836,30 PLN 0,00 PLN 999,00 PLN`

describe('PKO Supermakler PDF', () => {
  it('rozpoznaje wydruki', () => {
    expect(detectPkoWycena(WYCENA)).toBe(true)
    expect(detectPkoRaport(RAPORT)).toBe(true)
    expect(detectPkoWycena(RAPORT)).toBe(false)
  })
  it('wycena na dzień: pozycje, obligacje, środki, rozdzielenie ilości i kursu', () => {
    const w = parsePkoWycena(WYCENA)
    expect(w.snapshot.account).toBe('PKO|11223344')
    expect(w.snapshot.cash).toBe(1000)
    expect(w.snapshot.positions.map(p => [p.symbol, p.quantity, p.price])).toEqual([['ETFX', 20, 300], ['EDO0732', 1200, 1.5], ['EDO0732', 30, 120]])
    expect(w.snapshot.positions[1].category).toBe('Obligacje skarbowe')
  })
  it('wycena: nierozpoznany wiersz i różnica sumy trafiają do rejestru ze stroną', () => {
    const w = parsePkoWycena(WYCENA)
    expect(w.problems[0]).toMatchObject({ level: 'error', where: 'strona 2, tabela instrumentów', raw: 'coś dziwnego 7' })
    expect(w.problems[1]).toMatchObject({ level: 'mismatch', amount: -200 })
  })
  it('raport wyceny: dni, okres, kontrola sumy', () => {
    const r = parsePkoRaport(RAPORT)
    expect([r.number, r.from, r.to]).toEqual(['11223344', '2025-01-01', '2025-12-31'])
    expect(r.days).toHaveLength(3)
    expect(r.days[0]).toMatchObject({ date: '2025-12-31', cash: 326.22, instruments: 102900.12, total: 103226.34 })
    expect(r.problems).toHaveLength(1)
    expect(r.problems[0]).toMatchObject({ where: 'strona 2', date: '2025-12-29', level: 'warning' })
  })
  it('pusty raport', () => {
    expect(parsePkoRaport(RAPORT.split('Wycena za dni')[0] + 'Wycena za dni\nBrak danych do wyświetlenia').days).toEqual([])
  })
})
