# Portfel · plan skrócony

**Propozycja do oceny · 15 grudnia 2026 · wersja 1**  
[Plan szczegółowy i testy](PLAN-SZCZEGOLOWY.md) · [Zasady audytu](../README.md) · [Punkt odniesienia w kodzie](https://github.com/orodil0/portfel/tree/92d4ff9b662cfec9f2ab90cc819ef722adaabb49)

## Co powinien móc zrobić użytkownik

**Zacząć od tego, co wie dzisiaj.** Może wpisać jedno saldo, dodać aktywo własnego rodzaju albo zaimportować historię. Później może uzupełnić dane bez zakładania portfela od nowa. XTB, mBank i PKO to pierwsze przykłady źródeł. Żadna instytucja, integracja ani historia transakcji nie powinna być warunkiem rozpoczęcia pracy.

**Przykład odbioru.** Użytkownik wpisuje 8 000 zł oszczędności, 1 500 zł w aktywie „Kolekcja” i 5 jednostek funduszu po 100 zł. Razem widzi 10 000 zł. Później wczytuje z nowej instytucji historię tych samych 5 jednostek. Po uzgodnieniu nadal widzi 10 000 zł. Zna źródło każdej kwoty i może cofnąć import. Aplikacja nie wylicza zysku z okresu, dla którego zna tylko saldo końcowe.

## W jakiej kolejności pracować

| Etap | Priorytet | Co musi działać po zakończeniu |
| --- | --- | --- |
| A. Ochrona danych | Pilny | Pusty plik nie usuwa historii. Kopię można odtworzyć. Niezgodności pozostają widoczne do wyjaśnienia. |
| B. Samodzielny start | Wysoki | Od pustej bazy do własnego portfela bez pliku, numeru rachunku i kodu giełdowego. Własne kategorie, pola, kwoty i daty. |
| C. Łączenie źródeł | Wysoki | Import z dowolnej instytucji przez mapowanie CSV, podgląd zmian, rozstrzyganie konfliktów i cofnięcie importu. |
| D. Wspólna wycena | Wysoki | Gotówka i aktywa są liczone raz. Każda wycena ma datę i źródło. Użytkownik widzi, czego brakuje do pełnej sumy. |
| E. Wynik i historia | Następny | Wpłaty, wypłaty, przelewy i zysk są rozdzielone. Istniejące XIRR, TWR i porównania wskazują zakres wiarygodnych danych i wpływ braków. |
| F. Moduły dodatkowe | Według potrzeb | Kalkulatory, szczegółowe klasy aktywów i nowe integracje korzystają z tych samych danych. Każdy moduł można ocenić osobno. |

**Pierwsze wydanie do sprawdzenia przez właściciela** obejmuje A, B i prostą wycenę ręczną z D. Można je ocenić bez czekania na kolejny importer. Na początku warto sprawdzić [#8](https://github.com/orodil0/portfel/issues/8) i [#10](https://github.com/orodil0/portfel/issues/10) oraz podjąć decyzje w [#2](https://github.com/orodil0/portfel/issues/2) i [#3](https://github.com/orodil0/portfel/issues/3). [#9](https://github.com/orodil0/portfel/issues/9) wymaga ponownego testu wyceny po dodaniu notowań i nowego pulpitu.

## Trzy decyzje do dyskusji

| Pytanie | Rekomendacja | Alternatywa i koszt |
| --- | --- | --- |
| Od jakich danych zaczynamy? | Użytkownik wybiera saldo, pozycje lub historię osobno dla każdego rachunku. | Tylko pełna historia upraszcza obliczenia, ale wyklucza część oszczędności. |
| Jak rozstrzygać sprzeczne informacje? | Zachować obie wersje, pokazać wpływ i poprosić o wybór tylko przy rzeczywistym konflikcie. | Zawsze najnowsza wartość wymaga mniej kliknięć, lecz może ukryć korektę. |
| Ile swobody dać na początku? | Własne rodzaje, pola i jednostki. Wycena kwotowa, jednostkowa lub późniejsze uzupełnienie ceny. | Edytor własnych wzorów daje więcej możliwości, lecz wymaga kontroli jednostek i dodatkowych testów. |

**Na tym etapie prosimy o recenzję.** Wybór zakresu i zlecenie wdrożenia pozostają po stronie właściciela. W planie szczegółowym znajduje się gotowe polecenie dla recenzenta.
