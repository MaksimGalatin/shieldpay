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
  transaction: { message: { accountKeys: ({ pubkey: string } | string)[] } }
}

export async function findPayment(rpcUrl: string, reference: string, payee: string, amountSol: number, memo: string, fetchFn: typeof fetch = fetch, since = 0): Promise<Check> {
  const sigs = await rpc<{ signature: string; err: unknown }[]>(rpcUrl, 'getSignaturesForAddress', [reference, { limit: 100, commitment: 'confirmed' }], fetchFn)
  if (!sigs.length) return { ok: false, reasons: ['not paid yet'] }
  // Ключ reference виден всем в QR: чужая или неудачная транзакция с ним не должна заслонять настоящую оплату,
  // поэтому просматриваются все, а не первая. Старые — первыми: оплата обычно раньше мусора.
  let last: Check = { ok: false, reasons: ['transaction not readable yet'] }
  for (const s of sigs.filter((x) => !x.err).reverse().slice(0, 25)) {
    const tx = await rpc<ParsedTx | null>(rpcUrl, 'getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }], fetchFn)
    if (!tx || !tx.meta) continue
    // Поиск по кошельку покупателя видит и прежние такие же оплаты: они новый счёт не закрывают.
    if (since && tx.blockTime && tx.blockTime * 1000 < since) continue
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

/** Платёж, на просьбу о котором кошелёк не ответил. */
export interface Pending {
  key: string
  cluster: string
  /** Адрес, по которому платёж ищется в сети: ключ reference из счёта, а если его нет — кошелёк покупателя. */
  search: string
  recipient: string
  amount: number
  memo: string
  since: number
  /** После этой высоты сеть уже не примет подписанный платёж. */
  lastValid: number
}

/** Исход потерянного платежа по данным сети. Сначала высота, потом поиск: иначе платёж из последнего блока проскочил бы между ними. */
export async function settlePending(rpcUrl: string, p: Pending, fetchFn: typeof fetch = fetch): Promise<{ state: 'paid' | 'free' | 'waiting'; signature?: string }> {
  const height = await rpc<number>(rpcUrl, 'getBlockHeight', [{ commitment: 'finalized' }], fetchFn)
  const found = await findPayment(rpcUrl, p.search, p.recipient, p.amount, p.memo, fetchFn, p.since)
  if (found.ok) return { state: 'paid', signature: found.signature }
  return { state: height > p.lastValid + 20 ? 'free' : 'waiting' }
}
