// Сверка оплаты на стороне продавца: ищем транзакцию по reference (ключ из QR), читаем её и проверяем,
// что ИМЕННО этот получатель получил НЕ МЕНЬШЕ суммы счёта, транзакция успешна и в memo стоит номер счёта.
export interface Check {
  ok: boolean
  signature?: string
  reasons: string[]
  received?: number
  /** Время блока, мс: по нему видно, успел ли покупатель до срока счёта. */
  paidAt?: number
}

async function rpc<T>(url: string, method: string, params: unknown[], fetchFn: typeof fetch = fetch): Promise<T> {
  const r = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  const d = (await r.json()) as { result?: T; error?: { message: string } }
  if (d.error) throw new Error(d.error.message)
  return d.result as T
}

interface ParsedTx {
  blockTime?: number | null
  meta: { err: unknown; preBalances: number[]; postBalances: number[]; logMessages?: string[] } | null
  transaction: { message: { accountKeys: ({ pubkey: string; signer?: boolean } | string)[] } }
}

export async function findPayment(rpcUrl: string, reference: string, payee: string, amountSol: number, memo: string, fetchFn: typeof fetch = fetch): Promise<Check> {
  const sigs = await rpc<{ signature: string; err: unknown }[]>(rpcUrl, 'getSignaturesForAddress', [reference, { limit: 100, commitment: 'confirmed' }], fetchFn)
  if (!sigs.length) return { ok: false, reasons: ['not paid yet'] }
  // Ключ reference виден всем в QR: чужая или неудачная транзакция с ним не должна заслонять настоящую оплату,
  // поэтому просматриваются все, а не первая. Старые — первыми: оплата обычно раньше мусора.
  let last: Check = { ok: false, reasons: ['transaction not readable yet'] }
  for (const s of sigs.filter((x) => !x.err).reverse().slice(0, 25)) {
    const tx = await rpc<ParsedTx | null>(rpcUrl, 'getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }], fetchFn)
    if (!tx || !tx.meta) continue
    const res = checkTx(tx, payee, amountSol, memo)
    last = { ...res, signature: s.signature, paidAt: tx.blockTime ? tx.blockTime * 1000 : undefined }
    if (res.ok) return last
  }
  return last
}

export function checkTx(tx: ParsedTx, payee: string, amountSol: number, memo: string): Check {
  const reasons: string[] = []
  if (!tx.meta || tx.meta.err) return { ok: false, reasons: ['the transaction failed on chain'] }
  const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey))
  const i = keys.indexOf(payee)
  if (i < 0) return { ok: false, reasons: ['payee swap: this transaction does not pay your address'] }
  const received = (tx.meta.postBalances[i] - tx.meta.preBalances[i]) / 1e9
  if (received + 1e-9 < amountSol) reasons.push(`underpaid: received ${received} SOL, invoice ${amountSol} SOL`)
  // Номер счёта целиком: «ShieldPay ab1» не засчитывается по memo «ShieldPay ab12».
  const whole = (line: string) => line.split(memo).slice(1).some((rest) => !/^[A-Za-z0-9]/.test(rest))
  if (memo && !(tx.meta.logMessages ?? []).some(whole)) reasons.push('memo with the invoice number is missing')
  return { ok: reasons.length === 0, reasons: reasons.length ? reasons : ['paid in full to your address'], received }
}

/** Платёж, о котором приложение ещё не знает, прошёл ли он. */
export interface Pending {
  key: string
  cluster: string
  /** Кошелёк покупателя: своим считается только платёж, который подписал он. */
  payer: string
  /** Ключ reference из счёта. Без него платёж ищется среди сделок кошелька. */
  reference?: string
  recipient: string
  amount: number
  memo: string
  /** Слот сети в момент просьбы. Не время телефона: спешащие часы спрятали бы настоящую оплату. */
  sinceSlot: number
  /** После этой высоты сеть уже не примет подписанный платёж. */
  lastValid: number
}

/** Тот ли это платёж. По reference хватает подписи нашего кошелька: его сумму и адрес составили мы сами. */
function isOwn(tx: ParsedTx, p: Pending): boolean {
  const signed = tx.transaction.message.accountKeys.some((k) => typeof k !== 'string' && k.signer === true && k.pubkey === p.payer)
  return signed && (!!p.reference || checkTx(tx, p.recipient, p.amount, p.memo).ok)
}

/**
 * Исход платежа по данным сети. «free» («можно платить снова») говорится, только когда сеть уже не примет подписанное
 * и узел, который отвечает о сделках, сам дошёл до этого места (minContextSlot): отставший узел не знал бы о платеже.
 */
export async function settlePending(rpcUrl: string, p: Pending, fetchFn: typeof fetch = fetch): Promise<{ state: 'paid' | 'free' | 'waiting'; signature?: string }> {
  const now = await rpc<{ absoluteSlot: number; blockHeight: number }>(rpcUrl, 'getEpochInfo', [{ commitment: 'finalized' }], fetchFn)
  const sigs = await rpc<{ signature: string; err: unknown; slot: number }[]>(rpcUrl, 'getSignaturesForAddress', [p.reference ?? p.payer, { limit: 100, commitment: 'confirmed', minContextSlot: now.absoluteSlot }], fetchFn)
  for (const s of sigs.filter((x) => !x.err && x.slot >= p.sinceSlot).slice(0, 25)) {
    const tx = await rpc<ParsedTx | null>(rpcUrl, 'getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }], fetchFn)
    // Сделка видна, но ещё не читается: решать рано.
    if (!tx?.meta) return { state: 'waiting' }
    if (isOwn(tx, p)) return { state: 'paid', signature: s.signature }
  }
  return { state: now.blockHeight > p.lastValid + 32 ? 'free' : 'waiting' }
}
