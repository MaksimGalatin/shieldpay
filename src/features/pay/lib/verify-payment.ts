// Сверка оплаты на стороне продавца: ищем транзакцию по reference (ключ из QR), читаем её и проверяем,
// что ИМЕННО этот получатель получил НЕ МЕНЬШЕ суммы счёта, транзакция успешна и в memo стоит номер счёта.
export interface Check {
  ok: boolean
  signature?: string
  reasons: string[]
  received?: number
}

async function rpc<T>(url: string, method: string, params: unknown[], fetchFn: typeof fetch = fetch): Promise<T> {
  const r = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  const d = (await r.json()) as { result?: T; error?: { message: string } }
  if (d.error) throw new Error(d.error.message)
  return d.result as T
}

interface ParsedTx {
  meta: { err: unknown; preBalances: number[]; postBalances: number[]; logMessages?: string[] } | null
  transaction: { message: { accountKeys: ({ pubkey: string } | string)[] } }
}

export async function findPayment(rpcUrl: string, reference: string, payee: string, amountSol: number, memo: string, fetchFn: typeof fetch = fetch): Promise<Check> {
  const sigs = await rpc<{ signature: string; err: unknown }[]>(rpcUrl, 'getSignaturesForAddress', [reference, { limit: 5 }], fetchFn)
  if (!sigs.length) return { ok: false, reasons: ['not paid yet'] }
  for (const s of sigs) {
    const tx = await rpc<ParsedTx | null>(rpcUrl, 'getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }], fetchFn)
    if (!tx || !tx.meta) continue
    const res = checkTx(tx, payee, amountSol, memo)
    if (res.ok) return { ...res, signature: s.signature }
    return { ...res, signature: s.signature }
  }
  return { ok: false, reasons: ['transaction not readable yet'] }
}

export function checkTx(tx: ParsedTx, payee: string, amountSol: number, memo: string): Check {
  const reasons: string[] = []
  if (!tx.meta || tx.meta.err) return { ok: false, reasons: ['the transaction failed on chain'] }
  const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey))
  const i = keys.indexOf(payee)
  if (i < 0) return { ok: false, reasons: ['payee swap: this transaction does not pay your address'] }
  const received = (tx.meta.postBalances[i] - tx.meta.preBalances[i]) / 1e9
  if (received + 1e-9 < amountSol) reasons.push(`underpaid: received ${received} SOL, invoice ${amountSol} SOL`)
  const logs = (tx.meta.logMessages ?? []).join('\n')
  if (memo && !logs.includes(memo)) reasons.push('memo with the invoice number is missing')
  return { ok: reasons.length === 0, reasons: reasons.length ? reasons : ['paid in full to your address'], received }
}
