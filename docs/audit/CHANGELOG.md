# Portfel · dziennik zmian

[Historia szczegółowa](CHANGELOG-SZCZEGOLOWY.md) · [Otwarte zgłoszenia](https://github.com/orodil0/portfel/issues?q=is%3Aissue+is%3Aopen) · [Plan rozwoju](plan/README.md)

## 16 grudnia 2026 · 08:26 · czas polski

**Poprawki importu i wyceny trafiły do [main](https://github.com/orodil0/portfel/commit/35251265fc4ccb9332f7b68c47c707626319acd4).** [Publikacja zakończona pomyślnie](https://github.com/orodil0/portfel/actions/runs/49710759349). Pozostaje sprawdzić w aplikacji, czy po świeżym imporcie wszystkie obsługiwane pliki są odczytane, a dostępne notowania widać od razu.

### Co się zmieniło

- **[Import #35](https://github.com/orodil0/portfel/pull/35)** — poprawiono rozróżnianie identycznych operacji CSV, obsługę rozbieżności mBanku, pobieranie notowań po pierwszym imporcie i odczyt PDF w starszych przeglądarkach.
- **[Wycena #34](https://github.com/orodil0/portfel/pull/34)** — w szczegółach widać stan z ostatniego raportu obok bieżącej wyceny. Użytkownik może porównać obie kwoty bez doliczania raportu drugi raz.
- **[Własne dane #31](https://github.com/orodil0/portfel/pull/31)** — można ręcznie wprowadzić stan rachunku na wybrany dzień, także dla lokaty lub nieruchomości.
- **Historia XTB** — gdy nowy plik może zastąpić pełniejszą historię, aplikacja ostrzega i pozostawia wybór użytkownikowi. Sprawdza też brakujące przepływy i operacje późniejsze niż raport.
- **Rachunki** — można ręcznie dodać rachunek, zarchiwizować go i przywrócić. Przed archiwizacją warto samodzielnie sprawdzić saldo i papiery ze względu na [błąd ostrzeżenia #27](https://github.com/orodil0/portfel/issues/27).
- **Bilans otwarcia** — aplikacja uwzględnia gotówkę i papiery na dzień raportu. Poprawiono rozliczanie sprzedaży przed raportem i po nim.
- **Kopia zapasowa** — wersja 2 obejmuje ustawienia wpływające na obliczenia. Przed przywróceniem aplikacja sprawdza poprawność danych i pokazuje podgląd.

**Następna kontrola** — sprawdzić świeży import, ponowienie tych samych plików i zgodność kwot przed odświeżeniem oraz po nim. [Wyniki wcześniejszych testów](CHANGELOG-SZCZEGOLOWY.md#kontrola-wersji-6265f1b)

## 15 grudnia 2026 · wcześniejsze zmiany

- Po wyborze plików można sprawdzić rozpoznane formaty przed rozpoczęciem importu. Dla części błędnych wierszy aplikacja proponuje operacje do poprawienia.
- Pulpit rozdziela otwarte i zamknięte pozycje, pokazuje wolne środki oraz udział rynków i walut. Użytkownik może zmieniać układ sekcji.

---

Dziennik obejmuje wybrane zmiany od 15 grudnia 2026 r. Wpisy opisują stan w chwili przeglądu. Scalenie do `main` potwierdza obecność kodu w repozytorium. Publikację aplikacji odnotowujemy osobno po jej potwierdzeniu.
