import { defineConfig } from '@playwright/test'

/**
 * Testy w przeglądarce (audyt #74 pkt 1): produkcyjny build serwowany przez `vite preview`,
 * Chromium z prawdziwą IndexedDB, dane fikcyjne, sieć pod kontrolą testu (e2e/helpers.ts).
 * Uruchomienie: `npm run build && npm run test:e2e`.
 */
const PORT = 4173
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: process.env.CI ? 2 : undefined,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}/`,
    browserName: 'chromium',
    viewport: { width: 390, height: 844 },
    locale: 'pl-PL',
    timezoneId: 'Europe/Warsaw',
    // Service worker ma własną pamięć plików i żądania poza kontrolą testu; jego działanie sprawdza osobny pomiar PWA (#74 pkt 2).
    serviceWorkers: 'block',
    trace: 'off',
    ...(process.env.PW_CHROMIUM ? { launchOptions: { executablePath: process.env.PW_CHROMIUM } } : {}),
  },
  webServer: {
    command: `npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
