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
  at: number
}

export async function fetchQuote(fiat: Fiat, fetchFn: typeof fetch = fetch): Promise<Quote> {
  const r = await fetchFn(`https://api.coingecko.com/api/v3/simple/price?ids=solana,usd-coin&vs_currencies=${fiat}`)
  if (!r.ok) throw new Error(`CoinGecko HTTP ${r.status}`)
  const d = (await r.json()) as Record<string, Record<string, number>>
  const sol = d.solana?.[fiat], usdc = d['usd-coin']?.[fiat]
  if (!sol || !usdc) throw new Error('CoinGecko has no price for this currency')
  return { fiat, sol, usdc, at: Date.now() }
}

/** Сколько токена заплатить за сумму в фиате. Округление вверх до 6 знаков: продавец не недополучает. */
export function tokenAmount(fiatAmount: number, pricePerToken: number, decimals = 6): number {
  const f = 10 ** decimals
  return Math.ceil((fiatAmount / pricePerToken) * f) / f
}
