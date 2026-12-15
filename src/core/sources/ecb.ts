import { getJson, today, type Fetcher, type Series, type SeriesSource } from './types'

/** Kursy referencyjne EBC (waluta za 1 EUR). Zapas, gdy NBP nie odpowiada; do podatku zawsze NBP. */
export const ecbFx: SeriesSource = {
  id: 'ecb-fx', label: 'Kursy EBC',
  async series(ccy: string, from: string, f: Fetcher): Promise<Series> {
    const j = await getJson(f, `https://data-api.ecb.europa.eu/service/data/EXR/D.${ccy.toUpperCase()}.EUR.SP00.A?startPeriod=${from}&format=jsondata`)
    const obs = j?.dataSets?.[0]?.series?.['0:0:0:0:0']?.observations ?? {}
    const dates: string[] = (j?.structure?.dimensions?.observation?.[0]?.values ?? []).map((v: any) => v.id)
    const points = Object.entries(obs).map(([i, v]: [string, any]) => ({ date: dates[Number(i)], value: v[0] })).filter(p => p.date && p.value != null)
    return { id: `ECB:${ccy}`, label: `${ccy} za 1 EUR (EBC)`, unit: 'price', points, source: 'EBC EXR', fetchedAt: today() }
  },
}

/** Kurs krzyżowy X/PLN z kursów EBC: PLN/EUR ÷ X/EUR. */
export function crossToPln(plnPerEur: number, ccyPerEur: number) { return plnPerEur / ccyPerEur }
