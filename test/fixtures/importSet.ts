/** Sztuczny zestaw plików wszystkich domów dla porównywarki importu. Dane fikcyjne. */
import { sheets } from './xtbSample'

const text = (name: string, body: string) => ({ name, size: body.length, lastModified: 0, text: async () => body, arrayBuffer: async () => new TextEncoder().encode(body).buffer }) as unknown as File
const lines = (...l: string[]) => l.join('\n')
const head = (kind: string) => `mBank S.A.\n\neMAKLER - ${kind}\n\n#Imię i nazwisko\nJan Testowy\n\n#Nr rachunku mBM\n11112222\n\n#Data od\n01.01.2024\n#Data do\n31.12.2024\n\n`

export const importSet = (): File[] => [
  { name: 'PLN_11111111.xlsx', size: 1, lastModified: 0, sheets, arrayBuffer: async () => new TextEncoder().encode('xtb').buffer } as unknown as File,
  text('mbank_transakcje.csv', head('Historia transakcji') + lines('Czas transakcji;Papier;Giełda;K/S;Liczba;Kurs;Waluta;Prowizja;Waluta;Wartość;Waluta',
    '10.07.2024 11:00:00;ALFA;WWA-GPW;S;4;60,00;PLN;3,00;PLN;240,00;PLN', '10.01.2024 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN',
    '10.01.2024 10:00:00;ALFA;WWA-GPW;K;5;50,00;PLN;3,00;PLN;250,00;PLN', '12.02.2024 12:00:00;ETFX GR ETF;DEU-XETRA;K;10;20,00;EUR;14,00;PLN;860,00;PLN', '')),
  text('mbank_finanse.csv', head('Historia finansowa') + lines('Data;Opis;Kwota',
    '20.12.2024 15:00:00;Dywidenda z 10 PW: IE0000000001 DP: 2024-12-10 stawka brutto w wal.: 0.5 stawka podatku: 0% kurs przewalutowania: 4.3 |DV1;21,5',
    '05.01.2024 08:00:00;IKZE WPŁATA  JAN TESTOWY;2 000,00', '04.01.2024 08:00:00;Coś nowego;1,00', '')),
  text('mbank_portfel.pdf', lines('eMAKLER - Portfel', 'Nr rachunku BM - 11112222', 'Data - 31.12.2024', 'ALFA WWA-GPW 5 60,00 PLN 300,00 PLN', 'ETFX GR ETF DEU-XETRA 10 21,00 EUR 903,00 PLN')),
  text('pko_instrumenty.pdf', lines('INSTRUMENTY FINANSOWE RAPORT', 'Rachunek inwestycyjny: 11223344', 'Stan na: 2026-12-14 17:00:00', 'Rynek kasowy',
    'ETFX 20 300,00 PLN 6 000,00 PLN', 'ISIN: IE0000000001', 'Koszt nabycia: 5 000,00 PLN')),
  text('pko_wycena.pdf', lines('WYCENA NA DZIEŃ : 2026-12-15', 'Stan na: 2026-12-15 17:20:49', 'Rachunek inwestycyjny: 11223344',
    'Wycena instr. i środków finansowych [PLN]: 7 000,00', 'Środki finansowe sumaryczne [PLN]: 1 000,00', 'Instrumenty finansowe [PLN]: 6 000,00',
    'Instrument finansowy Ilość Kurs Data ustal. kursu Wartość Udział %', '(PLN)', 'ETFX 20 300,00 PLN 15.12.2026 6 000,00 PLN 100,00%', 'Razem 6 000,00 PLN')),
  text('pko_raport.pdf', lines('RAPORT WYCENY PORTFELA', 'Stan na: 2026-12-15 17:22:12', 'Rachunek inwestycyjny: 11223344', 'Data start: 01.01.2025 Data stop: 31.12.2025',
    'Wycena za dni', 'Data wyceny Wycena Wycena Wycena zagranicznych Wycena całkowita', '31.12.2025 326,22 PLN 102 900,12 PLN 0,00 PLN 103 226,34 PLN', '30.12.2025 326,22 PLN 102 889,07 PLN 0,00 PLN 103 215,29 PLN')),
  text('Raport_historia_zlecen.csv', '\uFEFF' + ['Id zlecenia;Walor;Giełda;Waluta notowania;Oferta;Ilość;Ilość wykonana;Typ zlecenia;Limit ceny;Waluta Limit ceny;Stan;Ważność',
    '9000002;BBB;WWA;PLN;Sprzedaż;5;5;LIMIT;172,00;PLN;Zrealizowane;25.07.2025', '9000001;BBB;WWA;PLN;Kupno;15;15;LIMIT;133,00;PLN;Zrealizowane;07.02.2025', ''].join('\r\n')),
  text('wlasne.csv', lines('data;broker;rachunek;typ;symbol;ilosc;cena;waluta;prowizja;kwota;isin;nazwa;notatka',
    '2025-03-10 10:15;Inny;5;BUY;PZU;100;61,20;PLN;19,00;;PLPZU0000011;PZU;', '2025-11-05;Inny;5;SELL;PZU;40;66,10;PLN;7,90;;;;', '2025-06-20;Inny;5;DIVIDEND;PZU;;;PLN;;12,40;;;', '')),
]
