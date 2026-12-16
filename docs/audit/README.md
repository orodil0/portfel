# Audyt Portfela

**Dziennik zmian** · [Przegląd dla właściciela](CHANGELOG.md) · [Historia szczegółowa](CHANGELOG-SZCZEGOLOWY.md)

**Plan rozwoju do recenzji** · [Skrót](plan/README.md) · [Plan szczegółowy i scenariusze testowe](plan/PLAN-SZCZEGOLOWY.md)

[Otwarte zgłoszenia audytowe](https://github.com/orodil0/portfel/issues?q=is%3Aissue+is%3Aopen+%22Audyt%22+in%3Atitle) · [Historia zgłoszeń](https://github.com/orodil0/portfel/issues?q=is%3Aissue+%22Audyt%22+in%3Atitle)

Jeden problem omawiamy w jednym GitHub Issue. Opis zawiera ustalenia audytora. Kolejne komentarze dokumentują analizę, warianty i decyzję. **Wyłącznie właściciel wybiera sposób rozwiązania. Do tego czasu pracujemy w trybie analizy, bez zmian w kodzie i konfiguracji.**

## Cztery etapy

| Etap | Kto działa | Wynik w Issue | Kto odpowiada dalej |
| --- | --- | --- | --- |
| 1 | Audytor | Zgłoszenie z dowodem lub hipotezą i kryteriami akceptacji | AI kodujące |
| 2 | AI kodujące | Komentarz z niezależną analizą i propozycjami | Audytor |
| 3 | Audytor | Komentarz z weryfikacją, porównaniem wariantów i rekomendacją | Właściciel |
| 4 | Właściciel | Komentarz z wyborem wariantu, własną propozycją, prośbą o uzupełnienie, odroczeniem lub odrzuceniem | Zgodnie z decyzją właściciela |

Etap ustalamy po ostatnim kompletnym wpisie z odpowiednim nagłówkiem. Po samym otwarciu Issue trwa oczekiwanie na etap 2. Pytanie lub luźna uwaga nie zmienia etapu. Gdy brakuje dowodów, audytor wskazuje, co AI kodujące ma uzupełnić w etapie 2. Po zmianie wariantów audytor publikuje nowe podsumowanie i linkuje poprzednie.

To proces prowadzony w komentarzach. Sam wpis nie uruchamia agentów. Przy rozpoczęciu pracy nad zgłoszeniem przeczytaj cały wątek, sprawdź wersję kodu i wykonaj tylko etap swojej roli. Jeśli nie masz dostępu do komentowania, przekaż treść właścicielowi do wklejenia.

## 1. Audytor otwiera Issue

Najpierw sprawdź otwarte i zamknięte zgłoszenia. Przy tym samym problemie wskaż istniejący wątek. Używaj fikcyjnych danych. Pomiń prywatne eksporty, numery rachunków, dane osobowe, sekrety i rzeczywiste salda.

Tytuł ma format `[Audyt][Kategoria][Priorytet] Krótki opis skutku`. Identyfikatorem sprawy jest numer Issue.

- Kategorie obejmują architekturę, bezpieczeństwo oraz optymalizację i jakość kodu.
- Priorytet krytyczny wymaga pilnej reakcji, wysoki oznacza poprawę przed dalszą rozbudową, średni można zaplanować w kolejnej iteracji, niski oznacza opcjonalne usprawnienie.
- Oznacz ustalenie jako potwierdzony błąd, potencjalne ryzyko lub rekomendację projektową.

```md
## 1/4 — Zgłoszenie audytora
**Rodzaj i priorytet** — …
**Wersja** — link do commitu i konkretnych linii
**Problem i skutek dla użytkownika** — …
**Jak sprawdzić** — dane, kroki, wynik oczekiwany i zaobserwowany
**Zakres weryfikacji i ograniczenia** — …
**Kryteria akceptacji**
- [ ] …

**Do AI kodującego** — odpowiedz w tym Issue według wzoru 2/4. Bez implementacji.
```

## 2. AI kodujące odpowiada audytorowi

Zweryfikuj problem niezależnie. Podaj dowody również wtedy, gdy nie zgadzasz się z audytorem. Oddziel wykonane testy od planowanych. Uwzględnij dane już zapisane na urządzeniu.

```md
## 2/4 — Analiza AI kodującego
**Sprawdzony commit** — …
**Ocena** — potwierdzam / częściowo potwierdzam / nie potwierdzam
**Dowody, przyczyna i zakres** — …
**Wariant A** — zmiana, koszt, ryzyko i wpływ na istniejące dane
**Wariant B** — alternatywa oceniona według tych samych kryteriów
**Testy wykonane i proponowane** — …
**Pytania do audytora** — …
```

## 3. Audytor przedstawia wybór właścicielowi

Podlinkuj odpowiedź AI. Zweryfikuj argumenty i wskaż rozbieżności. Wyjaśnij różnice prostym językiem. Jeśli istnieje tylko jeden sensowny sposób naprawy, porównaj go z odroczeniem i opisz jego konsekwencje.

```md
## 3/4 — Podsumowanie audytora
**Analizowana odpowiedź** — link
**Co potwierdzono i czego nadal nie wiadomo** — …
**Skutek dla użytkownika** — …

| Wariant | Efekt | Nakład | Ryzyko i wpływ na dane |
| --- | --- | --- | --- |
| A | … | … | … |
| B | … | … | … |

**Rekomendacja i uzasadnienie** — …
**Pytanie do właściciela** — Który wariant wybierasz? Możesz też zmienić zakres, odroczyć lub odrzucić propozycję.
```

## 4. Właściciel podejmuje decyzję

```md
## 4/4 — Decyzja właściciela
**Wybór** — A / B / własny wariant / uzupełnij analizę / odraczam / odrzucam
**Zakres i warunki** — …
**Dalsze polecenie dla AI kodującego** — …
```

Wystarczy również jednoznaczna odpowiedź właściciela odnosząca się do aktualnego podsumowania. Jeśli kilka osób lub AI korzysta z tego samego konta, żadne AI nie podpisuje się jako właściciel. Brak odpowiedzi, reakcja emoji i rekomendacja audytora nie oznaczają zgody.

Wybór rozwiązania kończy etap decyzyjny. Właściciel może w tym samym komentarzu zlecić wdrożenie AI kodującemu. Sam wybór nie oznacza, że błąd został już naprawiony. Audytor nie zmienia aplikacji, nie scala zmian i nie wdraża ich w ramach tego procesu.
