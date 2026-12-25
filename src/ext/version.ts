/**
 * Wersje interfejsu aplikacja–moduł. Każda zmiana pliku api-v1.d.ts wymaga NOWEGO wpisu na końcu listy (nie poprawiania
 * istniejącego): dodanie pola lub metody = wersja podrzędna, usunięcie albo zmiana znaczenia = wersja główna (i nowy plik typów).
 * Skrót to SHA-256 treści pliku typów (końce wierszy LF); test test/ext/contract.test.ts podaje właściwą wartość, gdy się nie zgadza.
 */
export const API_RELEASES: readonly { version: string; types: string; sha256: string }[] = [
  { version: '1.0.0', types: 'api-v1.d.ts', sha256: '4c0375743454e770db7346a4b7776b050af2d0d9bf1c9c6e2c2c47a414d2c00b' },
  // 1.1: majątek poza rachunkami (wealth), notowanie dowolnego waloru (prices.quote), wolny limit OKI (wrappers.oki)
  { version: '1.1.0', types: 'api-v1.d.ts', sha256: '3c3e1381cfa4b5f66a8ea7ba86ee0cb9994da4dffaad90d8f4275b8a2810ce2c' },
  // 1.2: wpłaty na IKE i IKZE z datami, rachunkami i znanymi brakami historii (wrappers.contributions)
  { version: '1.2.0', types: 'api-v1.d.ts', sha256: '49665b93b0b1c9dc5dd00f474584fa122ef79258cac4799f35201087dd2ed482' },
]
/** Bieżąca wersja interfejsu. */
export const API_VERSION = API_RELEASES[API_RELEASES.length - 1].version
/** Wersje, których wymaganie moduł może zadeklarować: bieżąca oraz (po zmianie wersji głównej, przez 6 miesięcy) ostatnia z poprzedniej. */
export const SUPPORTED_VERSIONS: readonly string[] = [API_VERSION]
