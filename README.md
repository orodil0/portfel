# Portfel – agregator portfeli i szacunek PIT-38 (PWA, local-first)

Łączy rachunki maklerskie (XTB, PKO BP Supermakler, mBank eMakler, dowolny broker przez CSV)
i liczy podatek Belki: FIFO, kursy NBP D-1, dywidendy zagraniczne, straty z lat ubiegłych,
symulacja „co jeśli sprzedam”. Działa w przeglądarce, instaluje się na telefonie i komputerze.

**Prywatność:** brak serwera i kont. Dane leżą w IndexedDB przeglądarki użytkownika.
Jedyne zapytania sieciowe idą do publicznego API NBP (sprawdzone: działa z przeglądarki, CORS OK).
Raporty PDF zawierają PESEL – parsery go nie czytają.

## Rozwój
```bash
npm install
npm run dev        # http://localhost:5173
npm test           # testy (zgodność z wersją Python na prywatnych plikach w test/data – nie commitować!)
npm run build && npm run test:e2e   # testy produkcyjnego buildu w Chromium (e2e/, dane fikcyjne, sieć zablokowana); jednorazowo: npx playwright install chromium
npm run build      # statyczne pliki w dist/
```

## Publikacja (darmowo)
- **GitHub Pages:** repo → Settings → Pages → GitHub Actions; publikacja w `.github/workflows/deploy.yml`, notowania osobno w `.github/workflows/feed.yml`.
- **Cloudflare Pages:** podłącz repo, build `npm run build`, katalog `dist`.



## Struktura
- `src/core/` – czysta logika (parsery, FIFO, NBP, PIT-38), testowalna w Node
- `src/importer.ts`, `src/db.ts` – import plików i baza IndexedDB (Dexie)
- `src/App.tsx` – interfejs (mobile-first)

Szacunek, nie doradztwo podatkowe. Stan prawny: 2026.
