/** Wstrzymane importy XTB i zgoda na zastąpienie historii. */
import type { Sheet } from '../../core/parsers/xtb'
import type { XtbLayout, XtbNeed, XtbReplaceRisk } from './ledger'

/** Import wstrzymany przed jakąkolwiek zmianą danych – użytkownik decyduje (audyt #8). */
export class ImportNeedsDecision extends Error {
  /**
   * @param consent dokładny zakres, na który użytkownik się godzi (#50): rachunek, identyfikatory usuwanych wpisów, liczba wierszy źródłowych.
   * @param layout pełny układ pliku użyty przy ostrzeżeniu (zamrożony) – ponowienie importu używa tego samego układu, nie zgaduje od nowa i nie czyta ponownie zapamiętanego mapowania.
   */
  constructor(public file: File, public account: string, public label: string, public risk: XtbReplaceRisk,
    public consent: ReplaceConsent = { account, ids: [], raw: 0, sig: '', plan: '' }, public layout?: Partial<XtbLayout>, public remember?: boolean,
    /** Jak plik został odczytany w chwili ostrzeżenia – pokazywane na karcie, objęte zgodą. */
    public read?: ImportRead) {
    super(`import wstrzymany – mógłby usunąć dotychczasową historię rachunku ${label}: ${risk.reasons.join('; ')}`)
  }
}

/** Układ pliku nieznany albo niepewny: nic nie zapisano, użytkownik wskazuje format i kolumny. */
export class ImportNeedsMapping extends Error {
  constructor(public file: File, public sheets: Sheet[], public need: XtbNeed) {
    super(need.recognized ? `nie wszystkie kolumny rozpoznane (${need.reasons.join('; ')})` : 'nie rozpoznano formatu pliku')
  }
}

/** Zgoda na zastąpienie starej historii dotyczy dokładnie tego rachunku i tych wpisów; każda zmiana ją unieważnia. */
/** `sig` – skrót TREŚCI usuwanych wpisów i wierszy źródłowych: zmiana kwoty lub daty pod tym samym identyfikatorem też unieważnia zgodę (#50). */
/** `plan` – skrót tego, co zostanie ZAPISANE w zamian: pełny rozwiązany układ pliku (arkusze, kolumny, numer, waluta) i treść nowej księgi.
 *  Zmiana waluty, mapowania kolumn albo treści pliku między ostrzeżeniem a potwierdzeniem unieważnia zgodę (#50, wariant A). */
export interface ReplaceConsent { account: string; ids: number[]; raw: number; sig: string; plan: string }
export const sameScope = (a: ReplaceConsent, b: ReplaceConsent) => a.account === b.account && a.raw === b.raw && a.sig === b.sig && a.ids.length === b.ids.length && a.ids.every((x, i) => x === b.ids[i])
export const sameConsent = (a: ReplaceConsent, b: ReplaceConsent) => sameScope(a, b) && !!a.plan && a.plan === b.plan
/** To, co widzi użytkownik na karcie ostrzeżenia: jak plik został odczytany. */
export interface ImportRead { number: string; currency: string; count: number; sheet: string }
