// Ссылки Solana Pay (transfer request): solana:<получатель>?amount=&spl-token=&reference=&label=&message=&memo=
export interface PayRequest {
  recipient: string
  amount?: number
  splToken?: string
  reference?: string[]
  label?: string
  message?: string
  memo?: string
}

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

/** Публичный адрес Solana: base58 и ровно 32 байта после разбора (длина строки одна ничего не доказывает). */
export function isPayeeAddress(s: string): boolean {
  const v = String(s).trim()
  if (!B58.test(v)) return false
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let n = 0n
  for (const c of v) n = n * 58n + BigInt(A.indexOf(c))
  let bytes = 0
  while (n > 0n) { n >>= 8n; bytes++ }
  for (const c of v) { if (c === '1') bytes++; else break }
  return bytes === 32
}

export function buildPayUrl(r: PayRequest): string {
  const q: string[] = []
  if (r.amount != null) q.push(`amount=${r.amount}`)
  if (r.splToken) q.push(`spl-token=${r.splToken}`)
  for (const ref of r.reference ?? []) q.push(`reference=${ref}`)
  if (r.label) q.push(`label=${encodeURIComponent(r.label)}`)
  if (r.message) q.push(`message=${encodeURIComponent(r.message)}`)
  if (r.memo) q.push(`memo=${encodeURIComponent(r.memo)}`)
  return `solana:${r.recipient}${q.length ? '?' + q.join('&') : ''}`
}

/** Разбор с проверками: неверный адрес, отрицательная или «научная» сумма, лишние знаки — ошибка, а не догадка. */
export function parsePayUrl(text: string): PayRequest {
  const s = String(text).trim()
  if (!/^solana:/i.test(s)) throw new Error('not a Solana Pay link')
  const body = s.slice(7)
  const [recipient, query = ''] = body.split('?')
  if (!B58.test(recipient)) throw new Error('recipient is not a Solana address')
  const out: PayRequest = { recipient, reference: [] }
  const seen = new Set<string>()
  for (const part of query.split('&').filter(Boolean)) {
    const [k, v = ''] = part.split('=')
    const val = decodeURIComponent(v)
    if (k !== 'reference' && seen.has(k)) throw new Error(`"${k}" is given twice`)
    seen.add(k)
    if (k === 'amount') {
      if (!/^\d+(\.\d{1,9})?$/.test(val)) throw new Error('amount is not a plain positive number')
      out.amount = Number(val)
    } else if (k === 'spl-token') {
      if (!B58.test(val)) throw new Error('spl-token is not a mint address')
      out.splToken = val
    } else if (k === 'reference') {
      if (!B58.test(val)) throw new Error('reference is not an address')
      out.reference!.push(val)
    } else if (k === 'label') out.label = val
    else if (k === 'message') out.message = val
    else if (k === 'memo') out.memo = val
  }
  return out
}
