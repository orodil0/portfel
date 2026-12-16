# Portfel · szczegółowy dziennik zmian

[Przegląd dla właściciela](CHANGELOG.md) · [Zasady audytu](README.md) · [Plan i scenariusze testowe](plan/PLAN-SZCZEGOLOWY.md)

Daty i godziny podano w strefie Europe/Warsaw. Dla zmian w `main` podajemy czas scalenia. Dla otwartych propozycji podajemy sprawdzany commit gałęzi autora. Wpisy zachowują stan z chwili przeglądu.

## 16 grudnia 2026 · 08:26

### Najnowsze zmiany i zakres ponownej kontroli

**Stan [main](https://github.com/orodil0/portfel/commit/35251265fc4ccb9332f7b68c47c707626319acd4)** · [Publikacja zakończona pomyślnie](https://github.com/orodil0/portfel/actions/runs/49710759349). Poniższe kryteria to plan kontroli po scaleniu. Wyniki automatycznych testów PR dotyczą poszczególnych gałęzi.

| PR i wersja | Zakres | Co sprawdzić przed uznaniem za gotowe |
| --- | --- | --- |
| [PR #35](https://github.com/orodil0/portfel/pull/35) · scalony 04:30 · [testy PR](https://github.com/orodil0/portfel/actions/runs/49709641106) ✓ | [#2](https://github.com/orodil0/portfel/issues/2) rozróżnianie identycznych wierszy CSV, [#10](https://github.com/orodil0/portfel/issues/10) zachowanie historii rozbieżności, [#32](https://github.com/orodil0/portfel/issues/32) notowania po pierwszym imporcie, [#33](https://github.com/orodil0/portfel/issues/33) zgodność biblioteki PDF. | Zachować dwa identyczne wpisy po pierwszym i drugim imporcie, ręczne korekty starszych wpisów oraz nierozwiązane rozbieżności. Porównać obie kolejności plików, pierwsze uruchomienie i przeładowanie. Powtórzyć test PDF na Chromium 129 i 151. |
| [PR #34](https://github.com/orodil0/portfel/pull/34) · scalony 04:30 · [testy PR](https://github.com/orodil0/portfel/actions/runs/49708809112) ✓ | [#9](https://github.com/orodil0/portfel/issues/9) osobny stan z datą i źródłem raportu XTB obok bieżącej wyceny. | Starszy raport nie może zastąpić nowszej ceny. Przy jednakowej dacie sprawdzić cenę ręczną. Upewnić się, że pulpit nie dodaje raportu drugi raz. |
| [PR #31](https://github.com/orodil0/portfel/pull/31) · scalony 04:31 · [testy PR](https://github.com/orodil0/portfel/actions/runs/49710686201) ✓ | Etap B2. Ręczny raport stanu, papiery, aktywa podane kwotowo i gotówka w różnych walutach. | Sprawdzić nową instytucję spoza gotowych importerów, brak ceny, zmianę stanu na ten sam dzień, odtworzenie kopii i brak podwójnego bilansu. |

### Kontrola wersji 6265f1b

**Poprzednia wersja, sprzed #34 i #35.** W lokalnej kopii [6265f1b](https://github.com/orodil0/portfel/commit/6265f1b9aa32e86050313ea1dbecade9b7e6de05) przeszło 100 ze 100 testów projektu, kontrola typów i budowanie produkcyjne. W dodatkowych próbach na danych syntetycznych stwierdzono poniższe ograniczenia. Zamknięcie zgłoszenia i wynik konkretnego testu to odrębne informacje.

| Obszar | Obserwacja audytora | Dalsza kontrola |
| --- | --- | --- |
| [#2](https://github.com/orodil0/portfel/issues/2) i [#10](https://github.com/orodil0/portfel/issues/10) | Identyczne wiersze CSV mogą połączyć się w jedną operację. Import finansów może usunąć nierozwiązaną rozbieżność liczby papierów. | Powtórzyć oba scenariusze po zmianie importera. |
| [#32](https://github.com/orodil0/portfel/issues/32) i [#33](https://github.com/orodil0/portfel/issues/33) | W pierwszym widoku brakuje dostępnych notowań. Po przeładowaniu ceny są widoczne. W Brave na Chromium 129 odczyt PDF kończy się błędem `toHex`. | Oceniać osobno przyjęcie pliku i wycenę. Odróżnić brak danych u źródła od braku pobrania dostępnej ceny. |
| [#27](https://github.com/orodil0/portfel/issues/27) | Ostrzeżenie przed archiwizacją może pominąć pozycje z raportu lub uwzględnić nieprawidłową kwotę gotówki z bilansu otwarcia. | Porównać ostrzeżenie ze stanem rachunku dla obu źródeł. |
| [#9](https://github.com/orodil0/portfel/issues/9) | W próbie z ceną w arkuszu XTB aplikacja wyznaczyła dodatnią wartość pozycji. | Oddzielnie sprawdzić prezentację stanu raportowego proponowaną w [#34](https://github.com/orodil0/portfel/pull/34). |

### Zmiany scalone 16 grudnia

| Godzina | PR i commit na `main` | Zmiana i jej wpływ na dane |
| --- | --- | --- |
| 04:31 | [#31](https://github.com/orodil0/portfel/pull/31) · [3525126](https://github.com/orodil0/portfel/commit/35251265fc4ccb9332f7b68c47c707626319acd4) | Ręczny stan rachunku na dzień i aktywa własne. |
| 04:30 | [#34](https://github.com/orodil0/portfel/pull/34) · [4b46dca](https://github.com/orodil0/portfel/commit/4b46dca99f3da9bcc42081624a29ba358ba2f89b) | Dodatkowy widok stanu raportowego i reguły wyboru nowszej ceny. |
| 04:30 | [#35](https://github.com/orodil0/portfel/pull/35) · [ed027ff](https://github.com/orodil0/portfel/commit/ed027ffd0b02e894d29f4a970530bd28bf59480a) | Zmieniono identyfikację operacji, obsługę rozbieżności, kolejność importu, pobieranie cen i obsługę PDF. |
| 04:07 | [#28](https://github.com/orodil0/portfel/pull/28) · [6265f1b](https://github.com/orodil0/portfel/commit/6265f1b9aa32e86050313ea1dbecade9b7e6de05) | [#8](https://github.com/orodil0/portfel/issues/8) Porównanie historii XTB uwzględnia też przepływy pieniężne i wpisy po dacie raportu. Braki wstrzymują automatyczne zastąpienie historii. |
| 04:06 | [#29](https://github.com/orodil0/portfel/pull/29) · [1e7d358](https://github.com/orodil0/portfel/commit/1e7d35806bdcfc7c9f78dc19af8bc7cf3cf577fb) | [#20](https://github.com/orodil0/portfel/issues/20) Przed zapisem kopii do bazy sprawdzane są m.in. powtórzone identyfikatory, odwołania do rachunków, daty i wartości. Błąd ma pozostawić poprzedni stan. |
| 04:06 | [#30](https://github.com/orodil0/portfel/pull/30) · [401fce5](https://github.com/orodil0/portfel/commit/401fce5ef957aa5a3877d616364a7f8b699210b1) | [#3](https://github.com/orodil0/portfel/issues/3) i [#19](https://github.com/orodil0/portfel/issues/19) Poprawki kolejności bilansu przy sprzedaży bez wcześniejszego zakupu, zachowania kosztu sprzedanej pozycji i korekty gotówki przy raporcie bez salda. |
| 03:45 | [#22](https://github.com/orodil0/portfel/pull/22) · [c8362a9](https://github.com/orodil0/portfel/commit/c8362a9d28ff3e39c4559eb99c98fc6c55ae453a) | Bilans powstaje z różnicy między raportem i historią do daty raportu. Obejmuje papiery i gotówkę. Dodano ręczną zmianę wolnych środków. |
| 03:44 | [#23](https://github.com/orodil0/portfel/pull/23) · [a4853ca](https://github.com/orodil0/portfel/commit/a4853ca5bc167f859f743cbba4c0f55dc65ea7f6) | Kopia v2 obejmuje wybrane ustawienia, walidację, podgląd i wspólny zapis danych z ustawieniami. Dla starszej kopii v1 użytkownik wybiera sposób obsługi ustawień. |
| 03:43 | [#24](https://github.com/orodil0/portfel/pull/24) · [0be8341](https://github.com/orodil0/portfel/commit/0be8341d1222512971b4d0dc031938826cad5ce6) | Przy niepewnym pokryciu dotychczasowej historii XTB importer czeka na decyzję użytkownika przed zmianą danych. |
| 03:43 | [#26](https://github.com/orodil0/portfel/pull/26) · [947f985](https://github.com/orodil0/portfel/commit/947f98503362cf4e682cd17b97c3eb5a518c728a) | Etap B1. Ręczne tworzenie rachunków, archiwizacja i przywracanie z zachowaniem historii. Ograniczenie opisano w [#27](https://github.com/orodil0/portfel/issues/27). |
| 03:42 | [#25](https://github.com/orodil0/portfel/pull/25) · [0944334](https://github.com/orodil0/portfel/commit/09443341a19ce9f46343d4b482dad8719478f685) | Etap A3. Dodano automatyczną kontrolę typów, testy i budowanie przy PR. |

**Testy powiązane z poprawkami** · [Historia XTB](../../test/xtbReplace.test.ts) · [Bilans otwarcia](../../test/opening.test.ts) · [Kopie](../../test/backup.test.ts) · [Rachunki](../../test/accounts.test.ts)

## 15 grudnia 2026 · wybrane zmiany

| Godzina | PR i commit na `main` | Skutek |
| --- | --- | --- |
| 23:31 | [#18](https://github.com/orodil0/portfel/pull/18) · [952c95b](https://github.com/orodil0/portfel/commit/952c95b76725b146a306f828b78eaac1b38cf8d7) | Ceny z otwartych pozycji XTB, gotówka i wartość rachunków znanych z raportu. Rachunki bez historii wpłat pozostają poza obliczeniem wyniku i XIRR. |
| 23:31 | [#21](https://github.com/orodil0/portfel/pull/21) · [20fd13e](https://github.com/orodil0/portfel/commit/20fd13ecb897f1c7ee025230055aba6bbe8cea3a) | Osobne zestawienia pozycji otwartych i zamkniętych, układ pulpitu na urządzeniu, udział rynków i walut. |
| 18:33 | [#17](https://github.com/orodil0/portfel/pull/17) · [92d4ff9](https://github.com/orodil0/portfel/commit/92d4ff9b662cfec9f2ab90cc819ef722adaabb49) | Rozpoznanie plików przed importem, przycisk potwierdzenia i propozycje uzupełnienia błędnych wierszy. |
