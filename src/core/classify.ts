import { brokerInfo } from '../brokers/info'
import { isAssetId } from './assetId'
import { fileSymbol } from './paperId'
/** Klasyfikacja walorów: klasa, region, waluta ekspozycji, rynek/indeks i branża. Wszystko można nadpisać w ustawieniach. */
export interface Cls { assetClass: string; region: string; exposure: string; market?: string; sector?: string }
const BOND = /^(EDO|TOS|COI|ROS|ROD|OTS|DOS|DOR|ROR)\d{4}$/

/** Data, na którą sprawdzono wbudowane listy (skład WIG20, branże). Skład indeksów zmienia się co kwartał – użytkownik może poprawić. */
export const CLS_VERIFIED = '2026-06'

/** Skład WIG20 (ticker i nazwa skrócona GPW) według wbudowanej listy – do weryfikacji. */
const WIG20 = new Set(['ALE', 'ALLEGRO', 'ALR', 'ALIOR', 'BDX', 'BUDIMEX', 'CCC', 'CDR', 'CDPROJEKT', 'DNP', 'DINOPL', 'KGH', 'KGHM', 'KRU', 'KRUK',
  'KTY', 'KETY', 'LPP', 'MBK', 'MBANK', 'OPL', 'ORANGEPL', 'PCO', 'PEPCO', 'PEO', 'PEKAO', 'PGE', 'PKN', 'PKNORLEN', 'PKO', 'PKOBP', 'PZU', 'SPL', 'SANPL', 'ZAB', 'ZABKA'])

/** Branże znanych spółek (ticker lub nazwa GPW bez sufiksu). */
const SECTOR: Record<string, string> = {
  PKN: 'Paliwa i energia', PKNORLEN: 'Paliwa i energia', PGE: 'Energetyka', ENEA: 'Energetyka', TPE: 'Energetyka',
  PKO: 'Banki', PKOBP: 'Banki', PEO: 'Banki', PEKAO: 'Banki', MBK: 'Banki', MBANK: 'Banki', ALR: 'Banki', ALIOR: 'Banki', SPL: 'Banki', SANPL: 'Banki', ING: 'Banki', INGBSK: 'Banki', MILLENNIUM: 'Banki', HANDLOWY: 'Banki',
  PZU: 'Ubezpieczenia', XTB: 'Finanse – brokerzy', GPW: 'Finanse – brokerzy', KRU: 'Finanse – windykacja', KRUK: 'Finanse – windykacja',
  DIAG: 'Ochrona zdrowia', SYNEKTIK: 'Ochrona zdrowia', SNT: 'Ochrona zdrowia', NEUCA: 'Ochrona zdrowia',
  LPP: 'Handel – odzież i obuwie', CCC: 'Handel – odzież i obuwie', ESOTIQ: 'Handel – odzież i obuwie', WITTCHEN: 'Handel – odzież i obuwie', PCO: 'Handel – odzież i obuwie', PEPCO: 'Handel – odzież i obuwie', MODIVO: 'Handel – odzież i obuwie',
  DNP: 'Handel – spożywczy', DINOPL: 'Handel – spożywczy', ZAB: 'Handel – spożywczy', ZABKA: 'Handel – spożywczy', EUROCASH: 'Handel – spożywczy',
  ALE: 'E-commerce', ALLEGRO: 'E-commerce', CDR: 'Gry', CDPROJEKT: 'Gry', '11BIT': 'Gry', PLAYWAY: 'Gry', TEN: 'Gry',
  SCW: 'Kosmos i obronność', SPCX: 'Kosmos i obronność', CREOTECH: 'Kosmos i obronność',
  KGH: 'Surowce', KGHM: 'Surowce', JSW: 'Surowce', KTY: 'Przemysł', KETY: 'Przemysł', BDX: 'Budownictwo', BUDIMEX: 'Budownictwo',
  OPL: 'Telekomunikacja', ORANGEPL: 'Telekomunikacja', CPS: 'Telekomunikacja', ANT: 'Technologia – AI', MSFT: 'Technologia', AAPL: 'Technologia', NVDA: 'Technologia',
}

/** Znane instrumenty – rozszerzalne przez użytkownika w ustawieniach. */
export const KNOWN: Record<string, Partial<Cls>> = {
  ETFSP500: { assetClass: 'ETF', region: 'USA', exposure: 'USD', market: 'S&P 500', sector: 'ETF – szeroki rynek' },
  ETFBS80TR: { assetClass: 'ETF', region: 'USA', exposure: 'USD', market: 'S&P 500', sector: 'ETF – szeroki rynek' },
  ETCGLDRMAU: { assetClass: 'Złoto', region: 'Świat', exposure: 'USD', market: 'Złoto', sector: 'Złoto' },
  ETFBDIVPL: { assetClass: 'ETF', region: 'Polska', exposure: 'PLN', market: 'WIG – spółki dywidendowe', sector: 'ETF – szeroki rynek' },
  ETFBM40TR: { assetClass: 'ETF', region: 'Polska', exposure: 'PLN', market: 'mWIG40', sector: 'ETF – szeroki rynek' },
  ETFBW20TR: { assetClass: 'ETF', region: 'Polska', exposure: 'PLN', market: 'WIG20', sector: 'ETF – szeroki rynek' },
  IQQH: { assetClass: 'ETF', region: 'Świat', exposure: 'USD', market: 'Świat – czysta energia', sector: 'Energia odnawialna' },
  IUSA: { assetClass: 'ETF', region: 'USA', exposure: 'USD', market: 'S&P 500', sector: 'ETF – szeroki rynek' },
  UDVD: { assetClass: 'ETF', region: 'USA', exposure: 'USD', market: 'USA – spółki dywidendowe', sector: 'ETF – szeroki rynek' },
  'SXR8.DE': { assetClass: 'ETF', region: 'USA', exposure: 'USD', market: 'S&P 500', sector: 'ETF – szeroki rynek' },
  'SXRT.DE': { assetClass: 'ETF', region: 'Europa', exposure: 'EUR', market: 'Euro Stoxx 50', sector: 'ETF – szeroki rynek' },
  'IS3N.DE': { assetClass: 'ETF', region: 'Rynki wschodzące', exposure: 'USD', market: 'MSCI EM IMI', sector: 'ETF – szeroki rynek' },
  'CEMS.DE': { assetClass: 'ETF', region: 'Europa', exposure: 'EUR', market: 'Europa – małe spółki', sector: 'ETF – szeroki rynek' },
  'IQQ6.DE': { assetClass: 'Nieruchomości', region: 'Świat', exposure: 'USD', market: 'Świat – nieruchomości', sector: 'Nieruchomości' },
  'IBCK.DE': { assetClass: 'ETF', region: 'USA', exposure: 'USD', market: 'USA – obligacje', sector: 'ETF – obligacje' },
  'SDGPEX.DE': { assetClass: 'ETF', region: 'Świat', exposure: 'EUR', market: 'Świat – akcje', sector: 'ETF – szeroki rynek' },
  'GLDV.UK': { assetClass: 'ETF', region: 'Świat', exposure: 'USD', market: 'Świat – spółki dywidendowe', sector: 'ETF – szeroki rynek' },
  'EUNL.DE': { assetClass: 'ETF', region: 'Świat', exposure: 'USD', market: 'MSCI World', sector: 'ETF – szeroki rynek' },
  'VWCE.DE': { assetClass: 'ETF', region: 'Świat', exposure: 'USD', market: 'FTSE All-World', sector: 'ETF – szeroki rynek' },
  'IWDA.AS': { assetClass: 'ETF', region: 'Świat', exposure: 'USD', market: 'MSCI World', sector: 'ETF – szeroki rynek' },
}

const root = (s: string) => s.toUpperCase().replace(/\.[A-Z]{2}$/, '')

export function classify(id: string, broker: string, currency: string, overrides: Record<string, Partial<Cls>> = {}): Cls {
  let c: Cls
  // #68 B: wydzielony walor jest rozpoznawany po symbolu z pliku (końcówka giełdy, seria), ale własne ustawienia ma pod swoim identyfikatorem
  const symbol = fileSymbol(id)
  const r = root(symbol)
  // #106 B: aktywo z lokalnym identyfikatorem (lokata, nieruchomość) nie jest klasyfikowane po nazwie ani po brokerze
  if (isAssetId(symbol)) c = { assetClass: 'Inne', region: '?', exposure: currency, market: 'Aktywo wyceniane kwotą', sector: 'Aktywo wyceniane kwotą' }
  else if (BOND.test(symbol)) c = { assetClass: 'Obligacje skarbowe PL', region: 'Polska', exposure: 'PLN', market: 'Obligacje skarbowe PL', sector: 'Obligacje' }
  else if (symbol.endsWith('.PL') || symbol.endsWith('.WA') || (brokerInfo(broker)?.plnIsGpw && currency === 'PLN')) {
    const etf = symbol.startsWith('ETF')
    c = { assetClass: etf ? 'ETF' : 'Akcje', region: 'Polska', exposure: 'PLN', market: etf ? 'GPW – ETF' : WIG20.has(r) ? 'WIG20' : 'GPW – poza WIG20' }
  }
  else if (symbol.endsWith('.US')) c = { assetClass: 'Akcje', region: 'USA', exposure: 'USD', market: 'USA – akcje' }
  else if (symbol.endsWith('.DE')) c = { assetClass: 'Akcje', region: 'Europa', exposure: 'EUR', market: 'Niemcy – akcje' }
  else if (symbol.endsWith('.FR') || symbol.endsWith('.NL')) c = { assetClass: 'Akcje', region: 'Europa', exposure: 'EUR', market: 'Europa – akcje' }
  else if (symbol.endsWith('.UK')) c = { assetClass: 'Akcje', region: 'Wielka Brytania', exposure: 'GBP', market: 'Wielka Brytania – akcje' }
  else c = { assetClass: 'Inne', region: '?', exposure: currency, market: 'Nieznany' }
  c.sector = c.sector ?? SECTOR[r] ?? 'Nieznana (ustaw w Dane i ustawienia)'
  return { ...c, ...(id === symbol ? KNOWN[symbol] : {}), ...overrides[id] }
}
