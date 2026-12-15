# Bilans otwarcia i dane ze stanu rachunku – do sprawdzenia w praktyce

Status: **przyjęte na próbę** (właściciel, 15.12.2026), wdrożone w PR #22 (#19 A, #3 A).
Do ponownej oceny po pierwszych tygodniach używania na prawdziwych danych.

## Zasada

1. **Rachunek tylko z raportami** (bez zaimportowanej historii transakcji, np. PKO z „Raportu wyceny”):
   aplikacja sama tworzy bilans otwarcia na dzień raportu (papiery + gotówka, `source: 'opening'`).
   Ręczne operacje dodane później liczą się od tego bilansu – bez „skoku” wartości.
2. **Rachunek z historią transakcji**: dane ze stanu (raportu) **nie** są pobierane automatycznie.
   Raport służy tylko do uzgodnienia z historią na dzień raportu (baner z różnicami).
   Różnicę uzupełnia bilans otwarcia wyłącznie po kliknięciu „Utwórz bilans otwarcia”.
3. **Brak twardej blokady.** Przycisk zostaje, bo braki w historii (np. wydzielenie SYN2BIO w mBanku)
   bez niego dałyby zaniżoną wartość bez możliwości poprawy.
4. Bilans otwarcia jest liczony od nowa przy każdej zmianie danych: gdy historia pokryje raport,
   maleje do zera i znika (bez podwojenia gotówki ani papierów).
5. Bilans to przepływ „w naturze”: nie jest wpłatą ani zyskiem, nie wchodzi do wyniku ani XIRR jako wpłata.
6. Wolne środki można poprawić ręcznie (wiersz gotówki w tabeli pozycji) – zapisuje się jako
   ręczna wpłata/wypłata z notatką „korekta wolnych środków (ręcznie)”.

## Co sprawdzić w praktyce

- [ ] Po imporcie historii PKO/mBanku: czy bilans otwarcia znika i wartość rachunku się nie podwaja.
- [ ] Czy baner różnic na dzień raportu pokazuje tylko realne braki (bez fałszywych alarmów).
- [ ] Czy ktoś klika „Utwórz bilans otwarcia” pochopnie, zamiast uzupełnić historię
      (jeśli tak – rozważyć twardą blokadę dla rachunków z historią).
- [ ] Czy ręczne korekty wolnych środków nie zniekształcają wyniku (wpłata/wypłata, nie zysk).
- [ ] Czy auto-bilans na rachunku tylko z raportami jest zrozumiały dla użytkownika.

## Kiedy wrócić do decyzji

Jeśli którykolwiek punkt wyżej nie działa, otworzyć zgłoszenie „[Audyt] …” zgodnie z `docs/audit/README.md`
i odwołać się do tego pliku. Alternatywa do rozważenia: twarda blokada (brak przycisku) na rachunkach z historią.
