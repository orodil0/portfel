# src/ext – interfejs dla modułu dodatkowego

Aplikacja może współpracować z modułem dodatkowym, którego kod nie należy do tego repozytorium. Ten katalog to cały styk:
aplikacja wystawia modułowi dane tylko do odczytu i dwa miejsca na ekranie, a sama nigdy nie importuje kodu modułu.
Bez modułu aplikacja działa i wygląda dokładnie tak samo – nic nie pobiera, nie tworzy dodatkowej bazy i nie pokazuje żadnych wzmianek.

## Pliki

| Plik | Rola |
|---|---|
| `api-v1.d.ts` | Kontrakt: typy `HostApi` (to, co dostaje moduł) i `ExtModule` (to, co moduł eksportuje). Samowystarczalny, bez importów. |
| `version.ts` | Lista wersji interfejsu ze skrótem pliku typów. |
| `host.ts` | Cienka warstwa: buduje `HostApi` z modelu aplikacji. Jedyny plik, który sięga do `src/core`. |
| `runtime.ts` | Ładowanie modułu, kontrola wersji, stan (wyłączony / działa / niezgodny / błąd). |
| `storage.ts` | Dane modułu w osobnej bazie IndexedDB `portfel-premium`. |
| `react.tsx`, `index.ts` | Haczyk `useExtHost` (w `App`) i slot `ExtSlot` (pulpit, „Dane i ustawienia”) – jedyne wejście dla aplikacji. |

## Zasady kontraktu

- Moduł dostaje wyłącznie `HostApi`. Nie ma dostępu do bazy aplikacji ani do jej komponentów.
- Liczby pochodzą z obliczeń aplikacji (`TaxEngine`, `performance`, `contributions`). Moduł nie liczy własnego PIT-38,
  więc poprawka w rdzeniu działa w module bez zmian po jego stronie.
- Dane są zamrożone (tylko do odczytu) i liczone raz na przeliczenie aplikacji.
- Moduł rysuje się sam w elemencie, który dostaje (`SlotMount`), własnymi środkami – wersja Reacta aplikacji go nie dotyczy.
- Wyjątek w module (uruchomienie, montowanie, sprzątanie, nasłuch zmian) wyłącza moduł z komunikatem; aplikacja działa dalej.
- Moduł deklaruje `requires` (np. `^1.0`). Niezgodna wersja główna = moduł nie jest uruchamiany, w „Dane i ustawienia” prośba o aktualizację.

## Zmiana interfejsu

1. Zmień `api-v1.d.ts` i `host.ts`.
2. Dopisz NOWY wpis na końcu `API_RELEASES` w `version.ts`: dodanie pola lub metody = wersja podrzędna (1.1.0),
   usunięcie albo zmiana znaczenia = wersja główna (nowy plik `api-v2.d.ts`, poprzednia wersja wspierana jeszcze 6 miesięcy).
   Test poda właściwy skrót.
3. Zmiana obliczeń, które `host.ts` wystawia, bez zmiany ich znaczenia nie wymaga nowej wersji; zmiana znaczenia liczby – wymaga.

## Wersje

- **1.0** – stan portfela, podatek, limity wpłat, historia notowań, kursy, dane modułu, zdarzenia interfejsu.
- **1.1** (zgodna wstecz, same dodatki):
  - `wealth.summary()` – oszczędności, zobowiązania (z najbliższymi 12 ratami), nieruchomości i majątek netto, tylko do odczytu.
    Liczone tymi samymi funkcjami co karty aplikacji (`savingsSummary`, `loansSummary`, `propertiesSummary`, `netWorth`), na dzień lokalny użytkownika,
    zawsze dla wszystkich rachunków. Wynik inwestycji, stopy zwrotu i podatek nie zależą od tych danych.
  - `prices.quote(symbol)` – ostatnia cena, waluta i klasyfikacja waloru, także takiego, którego nie ma na żadnym rachunku
    (najpierw cena zapisana w aplikacji, potem ostatni punkt ze źródła notowań).
  - `wrappers.oki(year?)` – wartości części OKI i wolne limity zwolnienia, według reguł karty „OKI: co się kwalifikuje”.
  - `ui.onChange` zgłasza też zmianę wpisów majątku (nie przebudowuje ona modelu aplikacji).
- **1.2** (zgodna wstecz, sam dodatek):
  - `wrappers.contributions('IKE' | 'IKZE')` – operacje stojące za wykorzystaniem limitu (data, rachunek, kwota, rodzaj) ze wszystkich lat,
    sumy roczne wpisane przez użytkownika oraz wykryte braki historii każdego rachunku. Reguły te same co w `limits`
    (`contributionFlows` obok `paidDetail`); pusta lista braków nie gwarantuje, że historia sięga założenia rachunku.

Moduł z `requires: '^1.0'` działa w aplikacji 1.0 i każdej późniejszej 1.x; z dodatków korzysta po sprawdzeniu, że istnieją
(`host.wealth`, `host.wrappers.contributions`), albo po `host.version`.
Moduł z `requires: '^1.1'` nie uruchomi się w aplikacji 1.0.

## Testy zgodności

- `test/ext/contract.test.ts` – `HostApi` zbudowany z danych testowych ma dokładnie pola z pliku typów i liczby z silnika; strażnik wersji.
- `test/ext/api11.test.ts` – części dodane w 1.1 (majątek poza rachunkami, notowanie dowolnego waloru, wolny limit OKI): kształt i liczby z funkcji rdzenia.
- `test/ext/api12.test.ts` – wpłaty na IKE/IKZE (1.2): zgodność z limitami rok po roku, decyzje przy przelewach, braki historii.
- `test/ext/runtime.test.ts`, `storage.test.ts` – ładowanie, wersje, błędy, osobna baza.
- `test/ext/boundary.test.ts` – aplikacja nie importuje kodu modułu, a z `src/ext` korzysta tylko przez `index.ts`.
- `e2e/ext.e2e.ts` – zbudowana aplikacja bez modułu (zero śladów i zapytań) oraz z atrapą `test/ext/stub-module`
  (montowanie, zakres pulpitu, własna baza, błąd w module, niezgodna wersja).

## Dane modułu w kopii zapasowej

Kopia zapasowa aplikacji zawiera dane modułu w sekcji `ext` (moduł → klucz → wartość), o ile jakieś są. Aplikacja ich nie interpretuje.
Zmiana danych modułu czyni kopię nieaktualną tak samo jak zmiana danych aplikacji. Przywrócenie kopii z sekcją zastępuje dane modułu;
kopia bez sekcji (sprzed modułu) zostawia je na urządzeniu. „Usuń wszystkie dane” kasuje także bazę modułu.
`src/db.ts` korzysta w tym celu wprost z `storage.ts` – to jedyny wyjątek od zasady wejścia przez `index.ts`.

## Uruchomienie modułu lokalnie (przełącznik deweloperski)

Plik modułu musi leżeć w tej samej domenie co aplikacja (polityka CSP aplikacji dopuszcza skrypty tylko z własnej domeny):

1. zbudowany plik modułu skopiuj do `public/ext/` (katalog pominięty w repozytorium),
2. w konsoli przeglądarki: `localStorage.setItem('portfel:ext:dev', './ext/nazwa-pliku.js')` i odśwież stronę,
3. wyłączenie: `localStorage.removeItem('portfel:ext:dev')`.

## Poza tym etapem

- licencja i pobieranie modułu po zakupie (plik modułu musi być wtedy serwowany z domeny aplikacji, np. z pamięci service workera – CSP bez zmian),
- kolejne pola `HostApi` (wersje 1.x).
