export interface Cls { assetClass: string; region: string; exposure: string }
const BOND = /^(EDO|TOS|COI|ROS|ROD|OTS|DOS|DOR)\d{4}$/

/** Znane instrumenty – rozszerzalne przez użytkownika w ustawieniach. */
export const KNOWN: Record<string, Partial<Cls>> = {
  ETFSP500: { assetClass: 'ETF', region: 'USA', exposure: 'USD' }, ETCGLDRMAU: { assetClass: 'Złoto', region: 'Świat', exposure: 'USD' },
  ETFBDIVPL: { assetClass: 'ETF', region: 'Polska', exposure: 'PLN' }, ETFBM40TR: { assetClass: 'ETF', region: 'Polska', exposure: 'PLN' },
  ETFBW20TR: { assetClass: 'ETF', region: 'Polska', exposure: 'PLN' }, IQQH: { assetClass: 'ETF', region: 'Świat', exposure: 'USD' },
  IUSA: { assetClass: 'ETF', region: 'USA', exposure: 'USD' }, UDVD: { assetClass: 'ETF', region: 'USA', exposure: 'USD' },
  'SXR8.DE': { assetClass: 'ETF', region: 'USA', exposure: 'USD' }, 'SXRT.DE': { assetClass: 'ETF', region: 'Europa', exposure: 'EUR' },
  'IS3N.DE': { assetClass: 'ETF', region: 'Rynki wschodzące', exposure: 'USD' }, 'CEMS.DE': { assetClass: 'ETF', region: 'Europa', exposure: 'EUR' },
  'IQQ6.DE': { assetClass: 'Nieruchomości', region: 'Świat', exposure: 'USD' }, 'IBCK.DE': { assetClass: 'ETF', region: 'USA', exposure: 'USD' },
  'SDGPEX.DE': { assetClass: 'ETF', region: 'Świat', exposure: 'EUR' }, 'GLDV.UK': { assetClass: 'ETF', region: 'Świat', exposure: 'USD' },
  'EUNL.DE': { assetClass: 'ETF', region: 'Świat', exposure: 'USD' }, 'VWCE.DE': { assetClass: 'ETF', region: 'Świat', exposure: 'USD' },
}

export function classify(symbol: string, broker: string, currency: string, overrides: Record<string, Partial<Cls>> = {}): Cls {
  let c: Cls
  if (BOND.test(symbol)) c = { assetClass: 'Obligacje skarbowe PL', region: 'Polska', exposure: 'PLN' }
  else if (symbol.endsWith('.PL') || ((broker === 'PKO' || broker === 'mBank') && currency === 'PLN'))
    c = { assetClass: symbol.startsWith('ETF') ? 'ETF' : 'Akcje', region: 'Polska', exposure: 'PLN' }
  else if (symbol.endsWith('.US')) c = { assetClass: 'Akcje', region: 'USA', exposure: 'USD' }
  else if (symbol.endsWith('.DE') || symbol.endsWith('.FR') || symbol.endsWith('.NL')) c = { assetClass: 'Akcje', region: 'Europa', exposure: 'EUR' }
  else if (symbol.endsWith('.UK')) c = { assetClass: 'Akcje', region: 'Wielka Brytania', exposure: 'GBP' }
  else c = { assetClass: 'Inne', region: '?', exposure: currency }
  return { ...c, ...KNOWN[symbol], ...overrides[symbol] }
}
