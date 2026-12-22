# Ręczne mapowanie pliku (`src/mapping`)

Osobny moduł: gdy aplikacja nie rozpozna pliku, użytkownik sam wskazuje, w których kolumnach są dane.
Moduł nie jest jeszcze podpięty do ekranu importu – poniżej opis, jak to zrobić.

## Przebieg

1. Import pliku kończy się błędem → aplikacja proponuje ręczne mapowanie.
2. Użytkownik wskazuje plik i wiersz z nazwami kolumn (nie zawsze pierwszy), moduł czyta plik ponownie i pobiera nazwy kolumn.
3. Tabela „dane aplikacji → kolumna w pliku” z podziałem na wymagane i opcjonalne. Bez wszystkich wymaganych nie da się przejść dalej.
4. Walidacja: czy daty, liczby i waluty dają się odczytać; lista błędnych wierszy z numerem wiersza w pliku.
5. Trzy losowe wiersze po mapowaniu do akceptacji.
6. Zapis przez importer aplikacji, potem pytanie o przekazanie schematu mapowania autorowi.

## Granice modułu

- Jedyne wejście do reszty aplikacji: `importFile(file)`. Moduł zapisuje poprawne wiersze w układzie szablonu CSV
  (`TEMPLATE_COLS`) i przekazuje je jako plik istniejącej funkcji importu. `importer.ts` nie wymagał żadnej zmiany,
  a wszystkie jego zabezpieczenia działają dalej (powtórzenia, wybór rachunku, archiwum, zapis w jednej transakcji).
- Z rdzenia moduł tylko czyta: typy operacji, `txProblems`, `signedAmount`, czas polski (`bookDay`), `norm`.
- Baza: jeden klucz w tabeli `meta` (`manualMappings`) – zapamiętane mapowania dla plików o tych samych kolumnach.
  Klucz nie należy do ustawień kopii zapasowej i nie wpływa na jej odcisk.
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
| `demo.html`, `demo.tsx` | podgląd przed podpięciem: `npm run dev`, adres `/src/mapping/demo.html` (nie wchodzi do wersji produkcyjnej) |

## Podpięcie do ekranu importu

W miejscu, gdzie ekran importu łapie błąd `importFile` (dziś `src/views/Start.tsx`):

```tsx
import readXlsx from 'read-excel-file/universal-single-thread'
import { ManualMapping, canOfferMapping } from '../mapping'

// w catch po nieudanym imporcie, zamiast samego komunikatu błędu:
if (canOfferMapping(file.name)) setManual({ file, reason: message })

// w widoku:
{manual && <ManualMapping file={manual.file} reason={manual.reason} importFile={imp.importFile} readXlsx={readXlsx}
  onHeld={(e, f) => przejmijWstrzymanyImport(e, f)}   // np. ImportNeedsAccount – istniejące karty decyzji
  onClose={msg => { setManual(null); if (msg) dopiszDoDziennika(msg) }} />}
```

`onHeld` zwraca `true`, gdy aplikacja przejęła plik (pytanie o rachunek) – kreator przechodzi wtedy do ostatniego kroku.
Dla plików XLSX o nieznanym układzie propozycję można dodać na istniejącej karcie „Inny broker albo inny plik”.

## Schemat dla autora

Aplikacja niczego nie wysyła. Buduje adres nowego zgłoszenia na GitHubie z tytułem i treścią; użytkownik widzi całą
treść i wysyła ją ze swojego konta. Adres repozytorium wynika z adresu, pod którym działa aplikacja
(`<konto>.github.io/<repo>/`); pod innym adresem zostaje samo kopiowanie treści (albo właściwość `issuesUrl`).

W treści są: rodzaj pliku, separator, kodowanie, numer wiersza nagłówków, nazwy kolumn, rodzaj zawartości kolumn
(liczby / daty / tekst), przypisania, układ daty, separator dziesiętny. Nie ma: wartości z wierszy, nazwy pliku,
numeru rachunku ani innych wpisanych stałych. Nazwy kolumn są czyszczone z ciągów cyfr i adresów e-mail.
Słownik zapisów typu operacji (np. „Kupno” → BUY) trafia do treści tylko po zaznaczeniu osobnej zgody.
