// Проверка платежа на телефоне покупателя до подписи: что именно и кому вы платите.
import type { PayRequest } from './solana-pay'
import type { Quote } from './prices'

export interface PayCheck {
  level: 'ok' | 'careful' | 'danger'
  /** false: ShieldPay cannot carry out this request at all, so there is no pay button. */
  payable: boolean
  fiatTotal?: number
  reasons: string[]
}

export function checkRequest(req: PayRequest, quote: Quote | null, known: string[], maxUsd = 500): PayCheck {
  const reasons: string[] = []
  let level = 'ok' as PayCheck['level']
  const bump = (l: PayCheck['level']) => { if (l === 'danger' || (l === 'careful' && level === 'ok')) level = l }
  if (req.amount == null) { bump('careful'); reasons.push('no amount in the request: ask the shop for an invoice with an amount') }
  if (req.splToken) { bump('danger'); reasons.push('this request asks for a token, not SOL: ShieldPay pays SOL only and will not pay it') }
  let fiatTotal: number | undefined
  if (req.amount != null && quote && !req.splToken) {
    fiatTotal = Math.round(req.amount * quote.sol * 100) / 100
    // Порог в долларах: 500 песо или 500 найр — это меньше доллара, а не «крупный платёж».
    if (req.amount * quote.solUsd > maxUsd) { bump('careful'); reasons.push(`large payment: ${fiatTotal} ${quote.fiat.toUpperCase()} (more than ${maxUsd} USD)`) }
  }
  if (!known.includes(req.recipient)) { bump('careful'); reasons.push('first payment to this address: check the shop name and the address') }
  // Невидимые знаки внутри слова («Cl·aim») прятали бы мошеннический текст от проверки.
  const text = `${req.label ?? ''} ${req.message ?? ''} ${req.memo ?? ''}`.normalize('NFKC').replace(/[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '').toLowerCase()
  if (/seed|private key|recovery phrase|airdrop|claim|verify your wallet/.test(text)) { bump('danger'); reasons.push('the request text asks for secrets or promises free tokens: a scam pattern') }
  if (!reasons.length) reasons.push('known recipient, plain SOL payment within your limit')
  return { level, payable: level !== 'danger' && !req.splToken && req.amount != null && req.amount > 0, fiatTotal, reasons }
}
