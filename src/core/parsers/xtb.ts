/** Wspólne dla eksportów XTB (xlsx). Parser: ./xtbLedger.ts */
export type Sheet = { sheet: string; data: unknown[][] }
const NEED = ['Closed Positions', 'Cash Operations', 'Open Positions']
export const detectXtb = (sheets: Sheet[]) => NEED.every(n => sheets.some(s => s.sheet === n))
