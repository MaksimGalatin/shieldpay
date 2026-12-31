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

interface ParsedIx {
  programId?: string
  parsed?: unknown
}
interface ParsedTx {
  blockTime?: number | null
  meta: { err: unknown; preBalances: number[]; postBalances: number[]; innerInstructions?: { instructions: ParsedIx[] }[] | null } | null
  transaction: { message: { accountKeys: ({ pubkey: string; signer?: boolean } | string)[]; instructions?: ParsedIx[] } }
}
interface SigInfo {
  signature: string
  err: unknown
  slot: number
  memo?: string | null
}

/** Официальные программы Memo: новую вызывает наша библиотека, прежние — кошельки, которые сами собирают платёж по QR. */
export const MEMO_PROGRAMS = ['Memo4c2pN8afCj432Lb7RMVKi9PbQnnW7ewFFaV3oAH', 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo']
/** Начало memo любого счёта ShieldPay: по нему видно сделку, которая хочет закрыть сразу несколько счетов. */
const INVOICE = 'ShieldPay '
const PAGE = 1000
const MAX_PAGES = 10
/** Столько сделок читается за один опрос. Уже отвергнутые не читаются снова, поэтому мусор только задерживает, но не прячет оплату. */
const READS = 25

/** Тексты настоящих memo: только инструкции программы Memo. Журнал сделки может написать что угодно любая программа. */
function memosOf(tx: ParsedTx): string[] {
  const all = [...(tx.transaction.message.instructions ?? []), ...(tx.meta?.innerInstructions ?? []).flatMap((x) => x.instructions)]
  return all.filter((x) => !!x.programId && MEMO_PROGRAMS.includes(x.programId) && typeof x.parsed === 'string').map((x) => x.parsed as string)
}

/** Все сделки адреса от новых к старым, страницами, до слота `since`. `whole` — дошли ли до конца. */
async function signatures(rpcUrl: string, address: string, since: number, fetchFn: typeof fetch, minContextSlot?: number): Promise<{ list: SigInfo[]; whole: boolean }> {
  const list: SigInfo[] = []
  let before: string | undefined
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await rpc<SigInfo[]>(rpcUrl, 'getSignaturesForAddress', [address, { limit: PAGE, commitment: 'confirmed', ...(before ? { before } : {}), ...(minContextSlot ? { minContextSlot } : {}) }], fetchFn)
    list.push(...page.filter((x) => !x.err && (x.slot ?? since) >= since))
    if (page.length < PAGE || page[page.length - 1].slot < since) return { list, whole: true }
    before = page[page.length - 1].signature
  }
  return { list, whole: false }
}

const rejected = new Set<string>()
const reject = (id: string) => { if (rejected.size > 20_000) rejected.clear(); rejected.add(id) }
/** Сделки с номером счёта в memo — первыми, затем старые раньше новых: оплата обычно раньше мусора. */
const order = (list: SigInfo[], memo: string) => [...list].reverse().sort((a, b) => Number(!!memo && !!b.memo?.includes(memo)) - Number(!!memo && !!a.memo?.includes(memo)))

const readTx = (rpcUrl: string, signature: string, fetchFn: typeof fetch) =>
  rpc<ParsedTx | null>(rpcUrl, 'getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }], fetchFn)

export async function findPayment(rpcUrl: string, reference: string, payee: string, amountSol: number, memo: string, fetchFn: typeof fetch = fetch): Promise<Check> {
  const { list } = await signatures(rpcUrl, reference, 0, fetchFn)
  if (!list.length) return { ok: false, reasons: ['not paid yet'] }
  // Ключ reference виден всем в QR: чужая сделка с ним не должна заслонять настоящую оплату.
  let last: Check = { ok: false, reasons: ['transaction not readable yet'] }
  const idOf = (s: SigInfo) => [rpcUrl, reference, payee, amountSol, memo, s.signature].join('|')
  const fresh = order(list, memo).filter((s) => !rejected.has(idOf(s)))
  if (!fresh.length) return { ok: false, reasons: ['no payment for this invoice yet'] }
  for (const s of fresh.slice(0, READS)) {
    const tx = await readTx(rpcUrl, s.signature, fetchFn)
    if (!tx || !tx.meta) continue
    const res = checkTx(tx, payee, amountSol, memo)
    last = { ...res, signature: s.signature, paidAt: tx.blockTime ? tx.blockTime * 1000 : undefined }
    if (res.ok) return last
    reject(idOf(s))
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
  const memos = memosOf(tx)
  if (memo && !memos.includes(memo)) reasons.push('memo with the invoice number is missing')
  // Одна сделка — один счёт. Иначе один перевод закрыл бы счета на двух кассах с общим адресом.
  if (memos.filter((m) => m.trim().startsWith(INVOICE)).length > 1) reasons.push('this transaction names more than one invoice')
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

/** Подписал ли эту сделку кошелёк покупателя. */
const signedBy = (tx: ParsedTx, payer: string) => tx.transaction.message.accountKeys.some((k) => typeof k !== 'string' && k.signer === true && k.pubkey === payer)

/**
 * Исход платежа по данным сети. «free» («можно платить снова») говорится, только когда сеть уже не примет подписанное
 * и узел, который отвечает о сделках, сам дошёл до этого места (minContextSlot): отставший узел не знал бы о платеже.
 * «paid» — только если магазин получил сумму счёта. «mismatch» — наш кошелёк подписал сделку с этим счётом, но деньги
 * пришли не туда или не столько: это и не «оплачено», и не «платите снова».
 */
export async function settlePending(rpcUrl: string, p: Pending, fetchFn: typeof fetch = fetch): Promise<{ state: 'paid' | 'free' | 'waiting' | 'mismatch'; signature?: string }> {
  const now = await rpc<{ absoluteSlot: number; blockHeight: number }>(rpcUrl, 'getEpochInfo', [{ commitment: 'finalized' }], fetchFn)
  const { list, whole } = await signatures(rpcUrl, p.reference ?? p.payer, p.sinceSlot, fetchFn, now.absoluteSlot)
  const idOf = (s: SigInfo) => ['settle', rpcUrl, p.key, p.payer, p.recipient, p.amount, p.sinceSlot, s.signature].join('|')
  const fresh = order(list, p.memo).filter((s) => !rejected.has(idOf(s)))
  let unsure = !whole || fresh.length > READS
  let wrong: string | undefined
  for (const s of fresh.slice(0, READS)) {
    const tx = await readTx(rpcUrl, s.signature, fetchFn)
    // Сделка видна, но ещё не читается: решать рано, но остальные всё равно проверяются.
    if (!tx?.meta) { unsure = true; continue }
    if (!signedBy(tx, p.payer)) { reject(idOf(s)); continue }
    if (checkTx(tx, p.recipient, p.amount, p.memo).ok) return { state: 'paid', signature: s.signature }
    if (p.reference) wrong = s.signature
    else reject(idOf(s))
  }
  if (unsure) return { state: 'waiting' }
  if (wrong) return { state: 'mismatch', signature: wrong }
  return { state: now.blockHeight > p.lastValid + 32 ? 'free' : 'waiting' }
}
