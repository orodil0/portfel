# Ręczne mapowanie pliku (`src/mapping`)

Osobny moduł: gdy aplikacja nie rozpozna pliku, użytkownik sam wskazuje, w których kolumnach są dane.

## Przebieg

1. Import pliku kończy się błędem → aplikacja proponuje ręczne mapowanie.
2. Użytkownik wskazuje plik i wiersz z nazwami kolumn (nie zawsze pierwszy), moduł czyta plik ponownie i pobiera nazwy kolumn.
3. Tabela „dane aplikacji → kolumna w pliku” z podziałem na wymagane i opcjonalne. Bez wszystkich wymaganych nie da się przejść dalej.
4. Oznaczenia operacji (gdy typ jest w kolumnie pliku): aplikacja analizuje kolumnę, sama rozpoznaje znane oznaczenia
   („Buy”, „Kupno”, „Dividend”…), a użytkownik wskazuje tylko nierozpoznane – przy każdym jest przykładowy wiersz z pliku.
5. Walidacja: czy daty, liczby i waluty dają się odczytać; lista błędnych wierszy z numerem wiersza w pliku.
6. Trzy losowe wiersze po mapowaniu do akceptacji.
7. Zapis przez importer aplikacji, potem pytanie o przekazanie schematu mapowania autorowi.

## Granice modułu

- Jedyne wejście do reszty aplikacji: `importFile(file)`. Moduł zapisuje poprawne wiersze w układzie szablonu CSV
  (`TEMPLATE_COLS`) i przekazuje je jako plik istniejącej funkcji importu. `importer.ts` nie wymagał żadnej zmiany,
  a wszystkie jego zabezpieczenia działają dalej (powtórzenia, wybór rachunku, archiwum, zapis w jednej transakcji).
- Z rdzenia moduł tylko czyta: typy operacji, `txProblems`, `signedAmount`, czas polski (`bookDay`), `norm`.
- Baza: jeden klucz w tabeli `meta` (`manualMappings`) – zapamiętane mapowania dla plików o tych samych kolumnach.
  Klucz należy do ustawień kopii zapasowej: schematy wracają po przywróceniu, a kopia bez nich nie kasuje tych z urządzenia.
  Schemat może zawierać wpisaną stałą (np. numer rachunku); w treści zgłoszenia dla autora nadal jej nie ma.
- Pliki: CSV, TXT, TSV (separator i kodowanie wykrywane) oraz XLSX (czytnik przekazuje aplikacja). PDF nie jest obsługiwany.

## Pliki

| Plik | Zawartość |
|---|---|
| `read.ts` | odczyt pliku do surowych wierszy, propozycja wiersza nagłówków, lista kolumn |
| `parse.ts` | liczby, daty, waluty według formatu kolumny |
| `convert.ts` | pola aplikacji, mapowanie, kompletność, walidacja, próbka, zapis w układzie szablonu |
| `share.ts` | schemat do zgłoszenia i adres nowego zgłoszenia |
| `store.ts` | zapamiętane mapowania |
| `ManualMapping.tsx`, `mapping.css` | kreator |
| `demo.html`, `demo.tsx` | podgląd samego kreatora: `npm run dev`, adres `/src/mapping/demo.html` (nie wchodzi do wersji produkcyjnej) |

## Podpięcie do ekranu importu

Kreator jest podpięty w `src/views/Start.tsx` (`ManualImport`) i ładowany dopiero przy pierwszej propozycji:

- plik tekstowy bez kolumn szablonu (`UnknownCsvLayout` z `core/parsers/csv.ts`) albo plik `.tsv` → wstrzymany import z kreatorem;
- plik XLSX o nieznanym układzie → na karcie wyboru formatu, po wskazaniu „Inny broker albo inny plik”, przycisk „Zmapuj ręcznie”;
- pytanie o rachunek po mapowaniu obsługują istniejące karty decyzji (`onHeld`);
- pominięcie kreatora zostawia wpis w Transakcje › Do poprawy.

Testy w przeglądarce: `e2e/manualMapping.e2e.ts`.

## Schemat dla autora

Aplikacja niczego nie wysyła. Buduje adres nowego zgłoszenia na GitHubie z tytułem i treścią; użytkownik widzi całą
treść i wysyła ją ze swojego konta. Adres repozytorium wynika z adresu, pod którym działa aplikacja
(`<konto>.github.io/<repo>/`); pod innym adresem zostaje samo kopiowanie treści (albo właściwość `issuesUrl`).

W treści są: rodzaj pliku, separator, kodowanie, numer wiersza nagłówków, nazwy kolumn, rodzaj zawartości kolumn
(liczby / daty / tekst), przypisania, układ daty, separator dziesiętny. Nie ma: kwot, dat, papierów, nazwy pliku,
numeru rachunku ani innych wpisanych stałych. Nazwy kolumn są czyszczone z ciągów cyfr i adresów e-mail.
Oznaczenia operacji z pliku i ich znaczenie (np. „Cash In” → DEPOSIT) są dołączane domyślnie (decyzja właściciela 22.12.2026):
bez nich nie da się dodać automatycznej obsługi pliku. Użytkownik może je odznaczyć; oznaczenia z cyframi albo dłuższe niż
40 znaków są zawsze wycinane.
