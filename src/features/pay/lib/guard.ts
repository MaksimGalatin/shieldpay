// Проверка платежа на телефоне покупателя до подписи: что именно и кому вы платите.
import type { PayRequest } from './solana-pay'
import type { Quote } from './prices'

export interface PayCheck {
  level: 'ok' | 'careful' | 'danger'
  fiatTotal?: number
  reasons: string[]
}

export function checkRequest(req: PayRequest, quote: Quote | null, known: string[], maxFiat = 500): PayCheck {
  const reasons: string[] = []
  let level: PayCheck['level'] = 'ok'
  const bump = (l: PayCheck['level']) => { if (l === 'danger' || (l === 'careful' && level === 'ok')) level = l }
  if (req.amount == null) { bump('careful'); reasons.push('no amount in the request: you would type it yourself') }
  if (req.splToken) { bump('careful'); reasons.push('this request asks for a token, not SOL: ShieldPay pays SOL only, check the token in your wallet') }
  let fiatTotal: number | undefined
  if (req.amount != null && quote && !req.splToken) {
    fiatTotal = Math.round(req.amount * quote.sol * 100) / 100
    if (fiatTotal > maxFiat) { bump('careful'); reasons.push(`large payment: ${fiatTotal} ${quote.fiat.toUpperCase()} (your limit ${maxFiat})`) }
  }
  if (!known.includes(req.recipient)) { bump('careful'); reasons.push('first payment to this address: check the shop name and the address') }
  const text = `${req.label ?? ''} ${req.message ?? ''} ${req.memo ?? ''}`.toLowerCase()
  if (/seed|private key|recovery phrase|airdrop|claim|verify your wallet/.test(text)) { bump('danger'); reasons.push('the request text asks for secrets or promises free tokens: a scam pattern') }
  if (!reasons.length) reasons.push('known recipient, plain SOL payment within your limit')
  return { level, fiatTotal, reasons }
}
