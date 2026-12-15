# Portfel · szczegółowy plan rozwoju

**Propozycja do recenzji · 15 grudnia 2026 · wersja 1**  
[Plan skrócony](README.md) · [Zasady audytu](../README.md) · [Analizowany kod 92d4ff9](https://github.com/orodil0/portfel/tree/92d4ff9b662cfec9f2ab90cc819ef722adaabb49)

## 1. Cel i granice pierwszej wersji

Portfel ma odpowiadać na trzy pytania użytkownika.

1. Co posiadam, gdzie to przechowuję i ile jest warte na wybrany dzień?
2. Które liczby pochodzą z moich wpisów, które z raportów, a które są szacunkami?
3. Ile zmieniło się dzięki wpłatom i wypłatom, a ile dzięki wynikowi inwestycji?

Na pierwsze dwa pytania użytkownik powinien dostać użyteczną odpowiedź już po wpisaniu sald. Trzecie wymaga odpowiedniej historii. Wybrany sposób prowadzenia jednego rachunku nie ogranicza pozostałych.

### Stan wyjściowy

| Obszar | Co już jest w kodzie | Konsekwencja dla planu |
| --- | --- | --- |
| Start i edycja | [Ekran startowy](https://github.com/orodil0/portfel/blob/92d4ff9b662cfec9f2ab90cc819ef722adaabb49/src/App.tsx#L197-L199) kieruje do importu. [Dodawanie transakcji](https://github.com/orodil0/portfel/blob/92d4ff9b662cfec9f2ab90cc819ef722adaabb49/src/App.tsx#L625-L629) wymaga rachunku. | Zachować formularze, dodać ręczne utworzenie pierwszego rachunku i ścieżkę prostego salda. |
| Import | [Importer](https://github.com/orodil0/portfel/blob/92d4ff9b662cfec9f2ab90cc819ef722adaabb49/src/importer.ts) obsługuje kilka formatów i rejestr problemów. [PR #17](https://github.com/orodil0/portfel/pull/17) dodał wybór plików z potwierdzeniem. | Objąć wszystkie źródła wspólnymi regułami walidacji, podglądu i uzgadniania. |
| Dane | [Baza lokalna](https://github.com/orodil0/portfel/blob/92d4ff9b662cfec9f2ab90cc819ef722adaabb49/src/db.ts) przechowuje m.in. operacje, ceny, raporty i wyceny dzienne. Główna tabela raportów ma jeden klucz na rachunek, ceny są indeksowane po symbolu. | Wprowadzać historię i trwałe identyfikatory etapami. Sprawdzić również przenoszenie ustawień i korekt. |
| Notowania i porównania | [PR #14](https://github.com/orodil0/portfel/pull/14) i [PR #15](https://github.com/orodil0/portfel/pull/15) dodały notowania, TWR, porównania i pulpit. [Historia](https://github.com/orodil0/portfel/blob/92d4ff9b662cfec9f2ab90cc819ef722adaabb49/src/core/history.ts#L60-L70) przy braku ceny korzysta z kosztu. | Sprawdzić wycenę po aktualizacjach. Przy braku ceny historia i bieżący wynik mogą stosować różne wartości zastępcze. W #9 ponownie sprawdzić instrument z notowaniem i bez niego. |
| Wynik | [PR #11](https://github.com/orodil0/portfel/pull/11) dodał wynik z gotówką i XIRR. [Obliczenie](https://github.com/orodil0/portfel/blob/92d4ff9b662cfec9f2ab90cc819ef722adaabb49/src/core/performance.ts) zlicza brakujące ceny, ale przy sumowaniu podstawia zero. | Ujednolicić zakres liczb na ekranie. Ograniczyć obliczenia zależne od brakujących danych. |
| Podatki i scenariusze | [PR #6](https://github.com/orodil0/portfel/pull/6) wprowadził kalkulacje dla wybranych typów rachunków. [PR #12](https://github.com/orodil0/portfel/pull/12) dodał kolejne symulacje. | Sprawdzić założenia przed uznaniem kalkulacji za zweryfikowane. Oddzielić symulacje od zapisanych zdarzeń. |

Litery A–F porządkują tę propozycję. Przed rozpoczęciem zadania porównaj jego zakres z aktualnym `main` i otwartymi PR, aby nie powielać prac z wcześniejszej mapy rozwoju.

## 2. Jak ma wyglądać korzystanie z aplikacji

### Pierwsze uruchomienie

Trzy równorzędne działania na pustym ekranie i później w menu „Dodaj”.

| Wybór użytkownika | Minimalne informacje | Co użytkownik zobaczy |
| --- | --- | --- |
| Wpisz saldo | Nazwa, kwota, waluta i dzień | Wartość na wskazany dzień, bez fikcyjnej wpłaty i zysku. |
| Dodaj aktywo | Nazwa, własna kategoria lub domyślne „Inne”, data i sposób wyceny | Pozycja z kwotą, liczbą jednostek i ceną albo oznaczeniem „do wyceny”. |
| Wczytaj dane | Plik, wskazanie lub utworzenie rachunku, zatwierdzenie podglądu | Operacje, raport lub wyceny przypisane do właściwego rachunku, z informacją o błędach. |

Rachunek może reprezentować również gotówkę domową lub własny zbiór aktywów. Przy pierwszym wpisie aplikacja może utworzyć domyślną grupę „Moje aktywa”. Nazwa instytucji, numer konta, ticker i ISIN są opcjonalne. Numer rachunku można zastąpić lokalnym aliasem.

### Trzy sposoby prowadzenia rachunku

- **Tylko saldo.** Użytkownik dopisuje kolejne pomiary wartości. Zmiana z 8 000 na 8 500 zł oznacza wzrost salda o 500 zł. Bez informacji o wpłatach przyczyna pozostaje nieznana.
- **Pozycje.** Użytkownik podaje aktywa i gotówkę. Może dodać np. 20 g złota z własną ceną za gram, udział w prywatnej firmie wyceniany kwotowo lub fundusz oczekujący na wycenę.
- **Historia operacji.** Stan wynika z operacji i potwierdzonego stanu początkowego. Raport służy do sprawdzania zgodności. Każda różnica ma datę i uzasadnienie.

**Przejście między sposobami.** Przy przejściu z salda na pozycje użytkownik widzi porównanie na ten sam dzień. Jeżeli saldo 10 000 zł obejmuje 2 000 zł gotówki i 8 000 zł aktywów, suma po potwierdzeniu nadal wynosi 10 000 zł. Poprzedni pomiar pozostaje w historii jako punkt kontrolny. Przy niepełnym rozbiciu pokazujemy różnicę do wyjaśnienia. Jej automatyczne przypisanie do gotówki mogłoby zafałszować stan.

### Własne informacje i korekty

- Kategorie, tagi i notatki pomagają filtrować majątek. Użytkownik może dodać pola typu tekst, liczba z jednostką, data lub wybór z listy, np. „data zapadalności”, „cel oszczędzania”, „miejsce przechowywania”.
- Własne pole wpływa na obliczenia dopiero po jawnym przypisaniu mu obsługiwanej roli. Kwota wpisana w notatce albo dodatkowym polu nie powiększa portfela.
- Aktywo bez notowań może mieć wycenę całkowitą lub cenę za jednostkę. Przy braku ceny zachowujemy pozycję. Wyraźnie wpisana cena zero ma odrębne znaczenie.
- Korekta zawiera poprzednią i nową wartość, datę obowiązywania i opcjonalny powód. Użytkownik może ją wycofać. Ponowny import zachowuje opis, tagi i pola użytkownika.
- Prognoza oprocentowania lokaty, planowana dopłata czy symulacja sprzedaży pozostają scenariuszami do chwili potwierdzenia rzeczywistej operacji.

## 3. Zasady architektury

Proponuję zachować obecną aplikację przeglądarkową i lokalną bazę. Poniższe pojęcia opisują odpowiedzialności. Nie wymagają osobnych usług ani natychmiastowej przebudowy wszystkich tabel.

| Pojęcie | Za co odpowiada | Reguła |
| --- | --- | --- |
| Rachunek | Grupowanie danych i określenie zakresu obliczeń | Stały lokalny identyfikator. Zmiana nazwy lub instytucji nie odłącza historii. |
| Aktywo | Tożsamość instrumentu lub własnego składnika majątku | Oddzielić aktywo od jego notowania na danym rynku. Symbol, ISIN, waluta i aliasy pomagają w dopasowaniu. |
| Operacja | Zmiana liczby jednostek lub gotówki | Identyfikator źródłowy, daty, waluta i wpływ na saldo. Przelew własny może mieć dwie powiązane strony. |
| Stan na dzień | Zadeklarowane saldo lub skład rachunku | Zapisać datę, dokładność czasu oraz zakres, np. czy saldo obejmuje gotówkę. |
| Cena i kurs | Przeliczenie ilości na wartość w walucie widoku | Zachować historię, źródło, datę obowiązywania i jednostkę. Nigdy nie używać przyszłej ceny do wcześniejszego dnia. |
| Źródło i korekta | Odtworzenie pochodzenia i cofnięcie zmian | Powiązać wpis z ręcznym wprowadzeniem, partią importu lub dostawcą. Zachować ślad decyzji przy konflikcie. |
| Wynik obliczenia | Wspólna odpowiedź dla portfela, wykresów i kalkulatorów | Zwracać kwotę, zakres, datę, walutę, kompletność i listę przyczyn ograniczeń. |

**Przepływ danych.** Formularz, import CSV i parser instytucji przygotowują propozycje wpisów. Wspólna warstwa sprawdza poprawność, dopasowuje rachunki i pokazuje różnice. Dopiero po akceptacji następuje spójny zapis. Silnik stanu odtwarza ilości i gotówkę, a silnik wyceny stosuje ceny i kursy. Obliczenia wyniku oraz podatków korzystają z tych danych w odpowiednim zakresie.

**Rozszerzalność.** Obsługa nowej instytucji o znanym formacie powinna wymagać jedynie profilu mapowania. Dla specyficznego pliku można dodać parser z testami. Nowy rodzaj aktywa o prostym sposobie wyceny użytkownik tworzy sam. Specjalistyczny mechanizm naliczania odsetek lub obsługi zdarzeń korporacyjnych wymaga osobnego modułu i testów.

**Konflikty.** Źródła porównujemy tylko wtedy, gdy opisują ten sam obiekt, datę, walutę i zakres. Wpis użytkownika może być przypięty na wybrany okres. Nowe notowanie z innego dnia jest kolejnym pomiarem. Dwie sprzeczne wartości z tego samego dnia wymagają widocznej reguły wyboru lub decyzji użytkownika. Przy braku zgodności pokazujemy skutki obu wariantów.

## 4. Kolejność prac i kryteria odbioru

### A. Ochrona danych i odtwarzanie · pilne

1. **A1. Migracja i kopie.** Przed zastąpieniem zapisów sprawdzić tożsamość rachunku, zakres dat i kompletność pliku. Zablokować zastąpienie historii pustym lub niepełnym eksportem. Zapewnić możliwość powrotu do poprzedniego stanu. [#8](https://github.com/orodil0/portfel/issues/8)
2. **A2. Wiarygodność importu.** Oddzielić powtórzenie pliku od dwóch identycznych operacji. Uzgadniać stan na chwilę raportu. Zamknięcie rozbieżności wymaga kontroli tego samego zakresu lub decyzji użytkownika. [#2](https://github.com/orodil0/portfel/issues/2) · [#3](https://github.com/orodil0/portfel/issues/3) · [#10](https://github.com/orodil0/portfel/issues/10)
3. **A3. Zabezpieczenia przed kolejnymi błędami.** Uruchamiać testy, kontrolę typów i budowanie aplikacji przy PR. Dodać testy zapisu i odtworzenia na bazie testowej oraz próbę w przeglądarce. Oddzielić sprawdzanie zmian od publikacji.
4. **A4. Prywatność.** Spisać, jakie dane trafiają do kopii, rejestru błędów i zapytań sieciowych. Minimalizować treść zapisywanych wierszy. Umożliwić eksport diagnostyki bez danych osobowych. Zweryfikować zależności używane przy imporcie.

**Odbiór.** Przerwana migracja zachowuje wcześniejszy stan. Odtworzenie kopii na czystym urządzeniu daje te same rachunki, pozycje, ustawienia wpływające na wynik, ręczne korekty i otwarte problemy. Testować również kopię starej wersji i nieobsługiwany format. Porównanie po odtworzeniu przeprowadzamy dla tej samej daty, cen i kursów.

### B. Pełny start bez integracji · wysoki priorytet

1. **B1.** Dodać ręczne utworzenie, zmianę nazwy i archiwizację rachunku. Zachować historię rachunku archiwalnego i jasno określić jego udział w bieżącym zestawieniu.
2. **B2.** Udostępnić wpisanie salda na dzień, kwoty całkowitej aktywa i pozycji wycenianej według liczby jednostek. Obsłużyć własne jednostki, waluty i brak ceny.
3. **B3.** Dodać własne kategorie, tagi i notatki. Rozbudować je o pola z typem i walidacją. Usunięcie kategorii powinno pozwolić przenieść powiązane wpisy.
4. **B4.** Udostępnić historię ręcznych aktualizacji, korektę pomyłki, cofnięcie i eksport.

**Odbiór.** Na pustej bazie bez połączenia z usługą zewnętrzną użytkownik wpisuje własny rachunek i aktywo nieznane aplikacji, zmienia wycenę, przywraca poprzednią i zachowuje dane po ponownym uruchomieniu. Pierwsza demonstracja obejmuje B1–B2, podstawowe opisy i D1.

### C. Łączenie danych ręcznych z importem · po ustaleniu modelu B

1. **C1.** Zbudować kreator CSV z podglądem, wyborem kodowania, separatora, formatu liczb i dat oraz przypisaniem kolumn. Oferować typy pliku „operacje”, „salda”, „pozycje” i „wyceny”. Zapisywać profil do ponownego użycia.
2. **C2.** Dopasować plik do istniejącego rachunku lub zaproponować utworzenie nowego. Pokazać liczbę nowych, powtarzających się, sprzecznych i odrzuconych rekordów oraz wpływ na saldo.
3. **C3.** Rozstrzygać kolizje źródeł. Dopuszczać połączenie z wpisem ręcznym, zapis odrębnej operacji lub pominięcie. Zapamiętać dopasowanie i zachować własne opisy.
4. **C4.** Powiązać wpisy z partią importu. Cofnięcie partii powinno pokazać zależne późniejsze zmiany i pozwolić je zachować. Stosować te same zasady dla dotychczasowych parserów.

**Odbiór.** Plik fikcyjnej instytucji „Bank Północ” z kolumnami „Dzień”, „Opis”, „Zmiana” i „Waluta” można wczytać przez mapowanie. Ponowne wczytanie tego samego pliku dodaje zero wpisów. Ręczna notatka przetrwa import i jego cofnięcie.

### D. Jedna wycena dla wszystkich widoków · D1 równolegle z B

1. **D1.** Rozdzielić saldo całego rachunku, wartość papierów i gotówkę. Zsumować rozłączne składniki w walucie widoku. Zachować wartości pierwotne. Rozróżnić pełną wycenę, sumę częściową i brak wyceny.
2. **D2.** Ujednolicić ustalanie stanu na dzień. Dla każdej pozycji pokazać źródło, datę, wersję ręczną i ewentualny konflikt. Ustalić osobne kryteria aktualności dla wycen rynkowych i ręcznych.
3. **D3.** Rozszerzyć istniejącą synchronizację notowań o spójne reguły wyboru między historią cen, wycenami z raportu i wpisami użytkownika. Uwzględnić kursy walut. Niejednoznaczne dopasowanie instrumentu wymaga potwierdzenia. Użytkownik może zachować ręczne źródło lub powrócić do automatycznego.
4. **D4.** Korzystać z jednej wyceny w podsumowaniu, wyniku, wykresach i kalkulatorach. Pokazać, dlaczego dwie kwoty różnią się zakresem. [#9](https://github.com/orodil0/portfel/issues/9)

**Odbiór.** Przy braku jednej ceny użytkownik widzi znaną część sumy i konkretny brak. Jeśli żadnej ceny nie znamy, wyświetlamy „brak wyceny”. Jeśli rachunek jest faktycznie pusty, wyświetlamy zero. Brak kursu jednej waluty nie blokuje podglądu pozostałych rachunków.

### E. Historia i wyniki · po D

1. **E1.** Sprawdzić istniejący wynik i XIRR na pełnych oraz niepełnych danych. Przelew własny ma dwie strony. Przy filtrowaniu liczy się przekroczenie granicy wybranego zbioru rachunków. Wpłata nie jest zyskiem.
2. **E2.** Rozszerzyć obecny pulpit o zestawienie zmian wartości i przepływów z zaznaczeniem luk. Uwzględnić historię ręczną oraz już zapisywane dzienne wyceny PKO. Pozwolić wybrać okres i zakres rachunków.
3. **E3.** Zweryfikować istniejącą stopę zwrotu ważoną czasem (TWR) i porównania z wybranym punktem odniesienia, szczególnie przy rzadkich pomiarach. Pokazać wpływ wyceny po koszcie na wykres. Wskazać daty, walutę i sposób uwzględnienia dochodów.

**Odbiór.** Dla rachunku z samymi saldami aplikacja pokazuje zmianę wartości. Przy brakach historii wskazuje, których informacji potrzeba do wyliczenia wyniku. XIRR, czyli roczna stopa uwzględniająca terminy wpłat i wypłat, nie jest prezentowana jako wiarygodna przy nieznanej wartości końcowej. Reszta nierozpoznana w rozbiciu wyniku pozostaje widoczna.

### F. Moduły dodatkowe · według decyzji właściciela

- **F1.** Zweryfikować parametry podatków, IKE, IKZE i OKI dla właściwego roku ze źródłami urzędowymi. Odróżnić fakty, założenia symulacji i braki. Sprawdzić wpływ przelewów, nieznanych kosztów i niepełnych cen. Samo saldo nie dostarcza historii nabycia.
- **F2.** Dodać szablony według częstotliwości użycia, np. lokatę, obligacje, PPK, środki zagraniczne lub aktywo prywatne. Szablon powinien rozszerzać wcześniej utworzoną pozycję bez konieczności przepisania historii.
- **F3.** Nowe integracje wybierać według liczby ręcznych czynności, które eliminują. Zobowiązania i majątek netto objąć osobną decyzją produktową.

**Odbiór.** Wyłączenie modułu dodatkowego pozostawia działający podstawowy portfel. Zmiana założeń symulacji nie zmienia historii. Dane, których znaczenia podatkowego nie ustalono, są wyraźnie oznaczone.

## 5. Scenariusze do niezależnego sprawdzenia

Wszystkie kwoty są fikcyjne. W każdym teście zapisujemy datę, zakres rachunków, użyte ceny oraz wynik przed operacją i po niej.

| ID | Próba | Oczekiwany rezultat |
| --- | --- | --- |
| T01 | Bez importu dodać 8 000 zł salda, 1 500 zł kolekcji i 5 jednostek funduszu po 100 zł na ten sam dzień. | Razem 10 000 zł. Nie jest wymagany broker ani symbol giełdowy. |
| T02 | Do T01 dodać historię tego samego funduszu i powiązać ją z istniejącą pozycją. Historia zawiera wpłatę 500 zł i zakup za 500 zł. | Po uzgodnieniu 5 jednostek, 0 zł wolnej gotówki na tym rachunku, razem nadal 10 000 zł. Powtórzenie importu i jego cofnięcie zachowują poprawny stan. |
| T03 | Zaktualizować wyłącznie saldo z 8 000 do 8 500 zł, bez szczegółów przepływów. | Zmiana salda +500 zł, przyczyna nieznana. Brak automatycznej dywidendy, wpłaty lub dochodu. |
| T04 | Wpisać 100 EUR przy testowym kursie 4 PLN/EUR i 200 zł na drugim rachunku. Powtórzyć bez dostępnego kursu. | W pierwszej próbie 600 zł. W drugiej 200 zł znanej części oraz 100 EUR bez przeliczenia. |
| T05 | Raport pokazuje 10 sztuk. Następnego dnia sprzedano 4. Powtórzyć uzgodnienie i dwukrotnie potwierdzić tę samą akcję. | Na dzień raportu 10, po sprzedaży 6. Brak dodatkowego zakupu lub powielonego bilansu. |
| T06 | Pusty plik, import częściowy i przerwanie zapisu podczas migracji. | Poprzednia historia pozostaje dostępna. Aplikacja wyjaśnia, czego nie sprawdziła. |
| T07 | W historii jest 6 sztuk, w raporcie 7. Wczytać plik samych finansów. | Różnica jednej sztuki jest nadal widoczna. |
| T08 | Dwa wykonania po 10 sztuk, ponowny import tego samego pliku, a następnie inny plik z częściowym pokryciem. | Po dwóch pierwszych importach 20 sztuk. Niejednoznaczność w trzecim pliku wymaga wyjaśnienia. |
| T09 | Aktywa 3 000 zł i gotówka 391,07 zł. Następnie usunąć dostęp do ceny przy zachowaniu ilości. | Na datę raportu 3 391,07 zł. Przy nieznanej bieżącej cenie widoczna jest gotówka i niepełny stan bieżący. |
| T10 | Przenieść 300 zł pomiędzy rachunkami A i B przy aktywnym trzecim rachunku C. | Dla A+B przepływ netto wynosi 0 zł. Dla A wynosi −300 zł, dla B +300 zł. Przeniesienie nie tworzy zysku. |
| T11 | Dwa aktywa o tym samym skrócie na różnych rynkach, jedno z ręcznie przypiętą ceną. | Dwa niezależne notowania. Odświeżenie cen nie usuwa ręcznej decyzji. |
| T12 | Zapisać własne pole, tag, notatkę, korektę, historię i nierozwiązany konflikt. Odtworzyć kopię w czystej bazie. | Zachowane wartości, powiązania i decyzje. Eksport diagnostyczny pozwala pominąć tekst prywatny. |

## 6. Proponowane wydania i sposób recenzji

| Wydanie do oceny | Zakres | Demonstracja dla właściciela |
| --- | --- | --- |
| 1. Portfel od zera | A, B1–B2, podstawowe opisy i D1 | T01, T03, T06. Użytkownik może rozpocząć pracę i odtworzyć dane bez integracji. |
| 2. Łączenie danych | B3–B4, C, D2–D4 | T02, T04–T09, T11–T12. Ręczne dane i historia zewnętrzna współistnieją. |
| 3. Analiza | E oraz wybrane elementy F po weryfikacji | T10, sprawdzenie pełnej i niepełnej historii oraz przykłady referencyjne dla każdego aktywnego kalkulatora. |

Każde wydanie zachowuje testy poprzedniego. Konkretne terminy i nakład pracy warto ustalić po ocenie migracji, dostępnych formatów i równolegle rozwijanych funkcji. Weryfikacja obecnych wyliczeń i oznaczenie braków mogą zacząć się od razu.

### Pytania do właściciela i recenzentów

1. **Zakres pierwszego wydania.** Czy saldo, kwota aktywa i liczba jednostek z ceną wystarczą? Wskaż przykład własnej pozycji, której nie uda się tak opisać.
2. **Konflikty.** Proponuję automatyczne łączenie tylko jednoznacznych dopasowań. Kiedy warto wymagać potwierdzenia nawet przy zgodnym identyfikatorze?
3. **Elastyczność.** Proponuję pola użytkownika bez uruchamiania własnych formuł. Których obliczeń nie da się zastąpić prostą wyceną albo szablonem?
4. **Zakres sumy.** Proponuję osobne widoki dla oszczędności ogółem i inwestycji z wystarczającą historią do obliczenia zwrotu. Czy domyślny widok powinien obejmować wszystkie aktywa, czy wybraną grupę?
5. **Kolejność.** Jakie dane można bezpiecznie wprowadzić do pierwszej wersji, zanim powstaną pełne mechanizmy dopasowania i cofania importów?

### Polecenie dla AI recenzującego

> Przeczytaj obie wersje planu i sprawdź różnice względem aktualnego main oraz otwartych PR. Przeanalizuj przypadek osoby bez brokera, osoby korzystającej z nieznanej instytucji i osoby łączącej historię z ręcznymi korektami. Wskaż ryzyka utraty i podwójnego liczenia danych. Dla każdej uwagi podaj identyfikator zadania lub testu, dowód, skutek, warianty, względny nakład i rekomendację. Zaproponuj najmniejszy zakres pierwszego wydania i wskaż, co można odłożyć. Odpowiedz w formie recenzji bez modyfikowania kodu. W istniejących zgłoszeniach stosuj procedurę audytu. Decyzję pozostaw właścicielowi.
