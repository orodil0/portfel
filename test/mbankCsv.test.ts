import { describe, expect, it } from 'vitest'
import { detectMbankCsv, fillDividendNames, mbankPosition, parseMbankCsv, warsawIso } from '../src/core/parsers/mbankCsv'

// Dane fikcyjne (format eksportu eMakler, po dekodowaniu z cp1250).
const head = (kind: string, from: string, to: string) =>
  `mBank S.A.\n\neMAKLER - ${kind}\n\n#Imię i nazwisko\nJan Testowy\n\n#Nr rachunku mBM\n11112222\n\n#Data od\n${from}\n#Data do\n${to}\n\n`

export const TRANS = head('Historia transakcji', '01.01.2024', '31.12.2024') +
  'Czas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta\n' +
  '10.07.2024 11:00:00;ALFA;WWA-GPW;S;4;60,00;PLN;3,00;PLN;240,00;PLN\n' +
  '10.01.2024 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN\n' +
  '10.01.2024 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN\n' +
  '12.02.2024 12:00:00;ETFX GR ETF;DEU-XETRA;K;10;20,00;EUR;14,00;PLN;860,00;PLN\n'

export const FIN = head('Historia finansowa', '01.01.2024', '31.12.2024') +
  'Data;Opis;Kwota\n' +
  '20.12.2024 15:00:00;Dywidenda z 10 PW: IE0000000001 DP: 2024-12-10 stawka brutto w wal.: 0.5 stawka podatku: 0% kurs przewalutowania: 4.3 |DV1;21,5\n' +
  '20.06.2024 15:00:00;Dywidenda: DP: 2024-06-10 IE0000000001 (ETFX GR ETF);20,00\n' +
  '10.07.2024 11:00:01;WYC: 4 NOT: 123;237,00\n' +
  '10.01.2024 09:59:00;Odblokowanie środków pod zlecenie nr 9 (realizacja);506,00\n' +
  '10.01.2024 09:58:00;Blokada środków pod zlecenie kupna nr 9;-506,00\n' +
  '05.01.2024 08:00:00;IKZE WPŁATA  JAN TESTOWY;2 000,00\n' +
  '04.01.2024 08:00:00;Coś nowego;1,00\n'

describe('mBank eMakler CSV', () => {
  it('rozpoznaje rodzaj pliku', () => {
    expect(detectMbankCsv(TRANS)).toBe('transakcje')
    expect(detectMbankCsv(FIN)).toBe('finanse')
    expect(detectMbankCsv('Data;Opis;Kwota')).toBeNull()
  })

  it('transakcje: kupna/sprzedaże w PLN z prowizją, identyczne wiersze to dwie operacje', () => {
    const f = parseMbankCsv(TRANS)
    expect(f.number).toBe('11112222')
    expect([f.from, f.to]).toEqual(['2024-01-01', '2024-12-31'])
    expect(f.tx).toHaveLength(4)
    const buys = f.tx.filter(t => t.symbol === 'ALFA' && t.type === 'BUY')
    expect(buys).toHaveLength(2)
    expect(new Set(buys.map(t => t.extId)).size).toBe(2)
    const etf = f.tx.find(t => t.symbol === 'ETFX')!
    expect(etf.name).toBe('ETFX GR ETF')
    expect(etf.price).toBe(86)
    expect(etf.fee).toBe(14)
    expect(etf.note).toContain('20,00 EUR')
    expect(f.unknown).toEqual([])
  })

  it('czas warszawski → UTC z czasem letnim', () => {
    expect(warsawIso('2024-01-10', '10:00:00')).toBe('2024-01-10T09:00:00.000Z')
    expect(warsawIso('2024-07-10', '11:00:00')).toBe('2024-07-10T09:00:00.000Z')
  })

  it('historia finansowa: wpłata IKZE, dywidendy, pomija blokady i rozliczenia', () => {
    const f = parseMbankCsv(FIN)
    expect(f.ikze).toBe(true)
    expect(f.skipped).toBe(3)
    expect(f.tx.map(t => t.type).sort()).toEqual(['DEPOSIT', 'DIVIDEND', 'DIVIDEND'])
    expect(f.unknown).toHaveLength(1)
    // problem wskazuje linię w pliku, datę i kwotę, żeby dało się go odszukać i poprawić ręcznie
    const lines = FIN.split('\n')
    expect(f.unknown[0]).toMatchObject({ level: 'error', date: '2024-01-04', amount: 1, raw: '04.01.2024 08:00:00;Coś nowego;1,00' })
    expect(lines[Number(f.unknown[0].where.replace('linia ', '')) - 1]).toBe(f.unknown[0].raw)
    expect(f.cashDelta).toBe(2279.5)
    fillDividendNames(f.tx)
    expect(f.tx.filter(t => t.type === 'DIVIDEND').every(t => t.symbol === 'ETFX')).toBe(true)
  })

  it('ponowny parse daje te same klucze', () => {
    expect(parseMbankCsv(TRANS).tx.map(t => t.extId)).toEqual(parseMbankCsv(TRANS).tx.map(t => t.extId))
  })

  it('księga: ilości i gotówka zgodne z przepływami', () => {
    const tx = [...parseMbankCsv(TRANS).tx, ...parseMbankCsv(FIN).tx]
    const p = mbankPosition(tx)
    expect(p.qty).toEqual({ ALFA: 6, ETFX: 10 })
    // 2000 + 21.5 + 20 − (253·2) − 874 + (240 − 3)
    expect(p.cash).toBe(898.5)
  })
})

import { spinOffProposal } from '../src/core/issues'
describe('wydzielenie', () => {
  it('proponuje nowe aktywo z ceną 0, oznaczone jako ręczne', () => {
    const p = spinOffProposal('NOWA', 6, '2026-12-14T11:00:00.000Z', 'PLN')!
    expect(p).toMatchObject({ type: 'BUY', symbol: 'NOWA', quantity: 6, price: 0, fee: 0, source: 'manual' })
    expect(p.note).toContain('wydzielenie')
  })
})

import { rowProposal } from '../src/core/issues'
describe('propozycja z nierozpoznanego wiersza', () => {
  it('bez papieru: wpływ = wpłata z kwotą, do przejrzenia', () => {
    const p = rowProposal({ where: 'linia 7', date: '2024-01-04', amount: 1, currency: 'PLN', raw: 'x', reason: 'r', level: 'error' }, 'plik.csv')!
    expect(p).toMatchObject({ type: 'DEPOSIT', amount: 1, source: 'manual' })
    expect(p.note).toContain('plik.csv, linia 7')
  })
  it('z papierem: wydatek = kupno, ilość do uzupełnienia', () => {
    expect(rowProposal({ where: 'w', symbol: 'AAA', amount: -100, raw: 'x', reason: 'r', level: 'error' }, 'f')).toMatchObject({ type: 'BUY', symbol: 'AAA', quantity: 0 })
  })
  it('ostrzeżenia i wiersze bez danych nie dostają propozycji', () => {
    expect(rowProposal({ where: 'w', amount: 1, raw: 'x', reason: 'r', level: 'warning' }, 'f')).toBeUndefined()
    expect(rowProposal({ where: 'w', raw: 'x', reason: 'r', level: 'error' }, 'f')).toBeUndefined()
  })
})
