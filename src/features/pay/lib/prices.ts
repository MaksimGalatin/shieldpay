// Цены CoinGecko в местной валюте: SOL и USDC → фиат. Атрибуция показывается рядом с каждой ценой.
export const FIATS = ['usd', 'eur', 'gbp', 'brl', 'mxn', 'ars', 'inr', 'ngn', 'php', 'try', 'rub', 'jpy'] as const
export type Fiat = (typeof FIATS)[number]
export const CG_ATTRIBUTION = 'Price data by CoinGecko'
export const USDC_MAINNET = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

export function guessFiat(): Fiat {
  try {
    const loc = Intl.NumberFormat().resolvedOptions().locale.toLowerCase()
    const map: Record<string, Fiat> = { 'en-gb': 'gbp', 'pt-br': 'brl', 'es-mx': 'mxn', 'es-ar': 'ars', 'hi': 'inr', 'en-in': 'inr', 'en-ng': 'ngn', 'fil': 'php', 'tr': 'try', 'ru': 'rub', 'ja': 'jpy', 'de': 'eur', 'fr': 'eur', 'es-es': 'eur', 'it': 'eur' }
    return map[loc] ?? map[loc.split('-')[0]] ?? 'usd'
  } catch {
    return 'usd'
  }
}

export interface Quote {
  fiat: Fiat
  sol: number
  usdc: number
  /** Цена SOL в долларах из того же ответа: лимиты считаются в долларах, а не в «2000 чего угодно». */
  solUsd: number
  at: number
}

/** Сумма, как её печатают в стране магазина: «10.50» и «10,50». Запись «1,000» неоднозначна (тысяча или один), поэтому это ошибка, а не догадка. */
export function parseFiatAmount(text: string): number {
  const s = text.trim()
  if (!/^\d{1,12}([.,]\d{1,2})?$/.test(s)) throw new Error('type the amount as 1000 or 10.50, without thousands separators')
  const n = Number(s.replace(',', '.'))
  if (!(n > 0)) throw new Error('enter an amount above zero')
  return n
}

export async function fetchQuote(fiat: Fiat, fetchFn: typeof fetch = fetch): Promise<Quote> {
  const r = await fetchFn(`https://api.coingecko.com/api/v3/simple/price?ids=solana,usd-coin&vs_currencies=${[...new Set([fiat, 'usd'])].join(',')}`)
  if (!r.ok) throw new Error(`CoinGecko HTTP ${r.status}`)
  const d = (await r.json()) as Record<string, Record<string, number>>
  const sol = d.solana?.[fiat], usdc = d['usd-coin']?.[fiat], solUsd = d.solana?.usd
  if (!sol || !usdc || !solUsd) throw new Error('CoinGecko has no price for this currency')
  return { fiat, sol, usdc, solUsd, at: Date.now() }
}

/** Сколько токена заплатить за сумму в фиате. Округление вверх до 6 знаков: продавец не недополучает. */
export function tokenAmount(fiatAmount: number, pricePerToken: number, decimals = 6): number {
  const f = 10 ** decimals
  return Math.ceil((fiatAmount / pricePerToken) * f) / f
}
