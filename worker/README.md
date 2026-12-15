# Serwer pośredniczący notowań (opcjonalny)

Przeglądarka nie może pobrać notowań z Yahoo bezpośrednio (brak CORS). Ten Worker przekazuje wyłącznie zapytania `/chart/<symbol>`.

1. Konto na cloudflare.com (darmowe) → Workers → Create → wklej `quotes.js`.
2. W `ALLOWED_ORIGINS` dopisz adres aplikacji.
3. W aplikacji: Więcej → Źródła danych → adres Workera.

Źródło jest nieoficjalne: do wersji w sklepie trzeba licencjonowanego dostawcy (interfejs `SeriesSource` pozwala go podmienić).
