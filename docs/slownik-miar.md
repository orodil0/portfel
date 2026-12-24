# Słownik miar i formatów

Każda kwota i stopa na ekranie używa jednej z poniższych nazw, a ta sama nazwa zawsze oznacza ten sam wzór.
Nazwy są w `src/ui/labels.ts`, formaty liczb w `src/fmt.ts`. Nowy widok bierze nazwę stąd; nowa miara dostaje nowy wiersz.

## Miary

| Nazwa na ekranie | Wzór (pole w kodzie) | Gdzie | Uwagi |
|---|---|---|---|
| Wartość · N rachunków | `perf.endValue`: pozycje z ceną + gotówka, także rachunki z raportów | karta główna, pasek | przy jednym rachunku nazwa rachunku zamiast „N rachunków” |
| Znana wartość · brak ceny N poz. | jak wyżej, gdy `perf.missingPrices > 0` | karta główna, pasek | zastępuje „Wycena częściowa” |
| Wartość objęta wynikiem · K z N | `endValue − untracked` | karta główna (2. linia), rząd „Wynik od początku” | tylko gdy `untracked > 0`; inaczej kafelek nazywa się „Wartość” |
| Wpłaty netto | `perf.netInvested`: wpłacono − wypłacono od początku historii | rząd „Wynik od początku”, linia wykresu | |
| Zysk | wartość objęta wynikiem − wpłaty netto (`perf.result`) | rząd „Wynik od początku” | przy braku ceny „—”, nigdy 0 |
| Stopa roczna (XIRR) | `perf.xirr` | rząd „Wynik od początku”, tabela rachunków | jedyna stopa „od początku”; brak wyniku ma podany powód |
| Wynik w okresie | zmiana wartości objętej wynikiem − wpłaty netto w okresie | karta główna, wykres wartości | zawsze w zł |
| Stopa zwrotu w okresie (TWR) | `twr(trackedPts)` | wykres porównania z indeksem | jedyne miejsce porównania z indeksem |
| Zmiana stanu bez historii wpłat | `valueLines.loose` | karta główna, wykres wartości | ani wynik, ani wpłata; z odnośnikiem „Uzupełnij wpłaty” |
| Szacunek po koszcie | wartość pozycji bez ceny przyjęta po koszcie zakupu | wykres wartości, karta główna | zawsze z kwotą i liczbą pozycji |
| Zysk niezrealizowany | wartość pozycji − koszt z prowizją | tabela pozycji, mapa | zastępuje „Zysk potencjalny” i „Wynik od zakupu” |
| Zysk zrealizowany | przychód − koszt FIFO (PIT-38) | sprzedaże, podatek | |
| Majątek netto | wartość wszystkich rachunków + oszczędności + nieruchomości − zobowiązania | pulpit | nie wchodzi do wyniku, TWR, XIRR ani podatku |
| Dostępne środki | wolne środki na rachunkach + konta, gotówka i lokaty po terminie | pulpit | lokaty przed terminem osobno |
| Porównanie z [indeks] | TWR portfela − zmiana indeksu, w p.p. | kafelek i wykres | zastępuje „vs” i „pp” |

## Formaty liczb

- **Zero** ma zawsze postać „0,00 zł” i „0,00%”: każda wartość o module poniżej 0,005 jest zerowana przed formatowaniem (`zero`). Nie ma „−0,00 zł” ani „+0,00%”; zero nie ma koloru zysku ani straty (`sign`).
- **Minus** to znak „−” (U+2212). **Plus** tylko przy wyniku i zmianie (`pct`, `pp`, `zlSigned`), nigdy przy wartości i wpłatach (`zl`).
- **Kwoty** w kartach i tabelach z groszami (`zl`). Bez groszy tylko w mapie, na osiach wykresu i w podpisach skróconych (`zl0`).
- Zdania, które mają się sumować (rozkład zmiany wartości), pokazują grosze, żeby suma zgadzała się na ekranie.
- **Punkty procentowe**: „p.p.”, dwa miejsca po przecinku (`pp`).
- **Brak wartości** i wartość nieskończona: „—”.
- **Daty** w tekście: „18.12.2026” (`date`).
- **Okres** zawsze z rzeczywistymi datami: „3M · 18.09–18.12.2026” (`periodLabel`).

## Jak używać

- Nazwy miar: `MEASURES` i funkcje `valueLabel`, `trackedLabel`, `versus`, `periodLabel` z `src/ui/labels.ts`.
- Nie formatuj procentów ani kwot ręcznie (`toFixed`) w widokach – użyj funkcji z `src/fmt.ts`, inaczej reguła zera i znak minus nie zadziałają.
