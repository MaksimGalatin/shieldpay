// Тесты чистой логики ShieldPay без телефона: node --test (Node 24 исполняет TypeScript без сборки).
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildPayUrl, isPayeeAddress, parsePayUrl } from '../src/features/pay/lib/solana-pay.ts'
import { checkRequest } from '../src/features/pay/lib/guard.ts'
import { tokenAmount, fetchQuote, parseFiatAmount } from '../src/features/pay/lib/prices.ts'
import { overHourlyLimit } from '../src/features/pay/lib/hourly-limit.ts'
import { checkTx, findPayment, MEMO_PROGRAMS, settlePending } from '../src/features/pay/lib/verify-payment.ts'
import { plainError, walletRefused } from '../src/features/pay/lib/pay-outcome.ts'
import { signReceipt, verifyReceipt } from '../src/features/pay/lib/receipt.ts'

const A = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const memoIx = (...m: string[]) => m.map((parsed) => ({ programId: 'Memo4c2pN8afCj432Lb7RMVKi9PbQnnW7ewFFaV3oAH', parsed }))
const R = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'

test('pay link round trip and strict parsing', () => {
  const u = buildPayUrl({ recipient: A, amount: 0.125, reference: [R], label: 'Café', memo: 'ShieldPay ab12' })
  const p = parsePayUrl(u)
  assert.equal(p.recipient, A); assert.equal(p.amount, 0.125); assert.deepEqual(p.reference, [R]); assert.equal(p.label, 'Café')
  assert.throws(() => parsePayUrl('solana:notanaddress'))
  assert.throws(() => parsePayUrl(`solana:${A}?amount=1e9`))
  assert.throws(() => parsePayUrl(`solana:${A}?amount=-1`))
  assert.throws(() => parsePayUrl('https://evil.example'))
})

test('buyer check: scam text, new payee, large amount', () => {
  const q = { fiat: 'usd' as const, sol: 150, usdc: 1, solUsd: 150, at: 0 }
  const ok = checkRequest({ recipient: A, amount: 0.1 }, q, [A])
  assert.equal(ok.level, 'ok'); assert.equal(ok.fiatTotal, 15)
  assert.equal(checkRequest({ recipient: A, amount: 0.1 }, q, []).level, 'careful')
  assert.equal(checkRequest({ recipient: A, amount: 0.1, message: 'Claim your airdrop' }, q, [A]).level, 'danger')
  assert.equal(checkRequest({ recipient: A, amount: 10 }, q, [A], 500).level, 'careful')
})

test('fiat to token rounds up, quote parsing', async () => {
  assert.equal(tokenAmount(10, 150), 0.066667)
  const fake = (async () => ({ ok: true, json: async () => ({ solana: { eur: 140, usd: 150 }, 'usd-coin': { eur: 0.93, usd: 1 } }) })) as unknown as typeof fetch
  const q = await fetchQuote('eur', fake)
  assert.equal(q.sol, 140); assert.equal(q.usdc, 0.93); assert.equal(q.solUsd, 150)
})

test('the amount is read the way people type it, and never guessed', () => {
  assert.equal(parseFiatAmount('10'), 10); assert.equal(parseFiatAmount(' 10.50 '), 10.5); assert.equal(parseFiatAmount('10,50'), 10.5)
  for (const bad of ['1,000', '1.000', '1 000', '1,000.50', '', '0', '0,00', '-5', '1e3', 'abc']) assert.throws(() => parseFiatAmount(bad), undefined, bad)
})

test('limits are in dollars for every currency: 2000 pesos is not 2000 dollars', () => {
  const now = 10_000_000
  const old = [{ state: 'CONFIRMED', created: now - 1000, amount: 10 }, { state: 'EXPIRED', created: now - 1000, amount: 500 }, { state: 'CONFIRMED', created: now - 4_000_000, amount: 500 }]
  assert.equal(overHourlyLimit([], 0.03, 60, 2000, now), 0)          // 3000 ARS, about 1.8 USD
  assert.equal(overHourlyLimit(old, 23, 60, 2000, now), 0)           // 33 SOL = 1980 USD
  assert.equal(overHourlyLimit(old, 24, 60, 2000, now), 2040)        // 34 SOL = 2040 USD
  const ars = { fiat: 'ars' as const, sol: 98_648, usdc: 1629, solUsd: 60, at: 0 }
  assert.equal(checkRequest({ recipient: A, amount: 0.03 }, ars, [A]).level, 'ok')
  assert.equal(checkRequest({ recipient: A, amount: 9 }, ars, [A]).level, 'careful')
})

test('the till says so when the network is a test one', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../src/features/pay/receive-feature.tsx', import.meta.url), 'utf8')
  assert.match(src, /testNetwork \? \([\s\S]{0,300}TEST NETWORK/)
  assert.match(src, /test coins, not real money/)
})

test('merchant check: payee swap, underpay, memo, failed tx', () => {
  const tx = (keys: string[], pre: number[], post: number[], logs: string[], err: unknown = null) => ({
    meta: { err, preBalances: pre, postBalances: post },
    transaction: { message: { accountKeys: keys.map((k) => ({ pubkey: k })), instructions: memoIx(...logs) } } })
  const memo = 'ShieldPay ab12'
  assert.equal(checkTx(tx(['P', A], [5e9, 0], [4.8e9, 0.2e9], [memo]), A, 0.2, memo).ok, true)
  assert.match(checkTx(tx(['P', R], [5e9, 0], [4.8e9, 0.2e9], [memo]), A, 0.2, memo).reasons[0], /payee swap/)
  assert.match(checkTx(tx(['P', A], [5e9, 0], [4.9e9, 0.1e9], [memo]), A, 0.2, memo).reasons[0], /underpaid/)
  assert.match(checkTx(tx(['P', A], [5e9, 0], [4.8e9, 0.2e9], []), A, 0.2, memo).reasons.join(), /memo/)
  assert.equal(checkTx(tx(['P', A], [5e9, 0], [4.8e9, 0.2e9], [memo], { InstructionError: 1 }), A, 0.2, memo).ok, false)
})

test('a token request or a request without an amount is never payable in SOL', () => {
  const q = { fiat: 'usd' as const, sol: 150, usdc: 1, solUsd: 150, at: 0 }
  const token = checkRequest({ recipient: A, amount: 100, splToken: R }, q, [A])
  assert.equal(token.payable, false); assert.equal(token.level, 'danger'); assert.equal(token.fiatTotal, undefined)
  assert.equal(checkRequest({ recipient: A }, q, [A]).payable, false)
  assert.equal(checkRequest({ recipient: A, amount: 0 }, q, [A]).payable, false)
  assert.equal(checkRequest({ recipient: A, amount: 0.1 }, q, []).payable, true)
  assert.throws(() => parsePayUrl(`solana:${A}?amount=1&amount=9`), /twice/)
})

test('junk transactions with the same reference do not hide the real payment', async () => {
  const memo = 'ShieldPay ab12'
  const tx = (to: string, lamports: number, log: string) => ({ blockTime: 1_800_000_000, meta: { err: null, preBalances: [5e9, 0], postBalances: [5e9 - lamports, lamports], logMessages: [log] },
    transaction: { message: { accountKeys: [{ pubkey: 'P' }, { pubkey: to }], instructions: memoIx(log) } } })
  const chain: Record<string, unknown> = { junk1: tx(R, 1, 'x'), junk2: tx(A, 1, 'x'), real: tx(A, 0.2e9, memo) }
  const rpc = (order: string[]) => (async (_u: unknown, o: { body: string }) => {
    const { method, params } = JSON.parse(o.body)
    return { json: async () => ({ result: method === 'getSignaturesForAddress' ? order.map((s) => ({ signature: s, err: s === 'failed' ? {} : null })) : chain[params[0]] }) }
  }) as unknown as typeof fetch
  for (const order of [['junk1', 'junk2', 'real'], ['real', 'junk2', 'failed', 'junk1']]) {
    const r = await findPayment('http://x', 'ref', A, 0.2, memo, rpc(order))
    assert.equal(r.ok, true); assert.equal(r.signature, 'real'); assert.equal(r.paidAt, 1_800_000_000_000)
  }
  assert.equal((await findPayment('http://x', 'ref', A, 0.2, memo, rpc(['junk1', 'junk2']))).ok, false)
  assert.equal(checkTx(tx(A, 0.2e9, memo) as never, A, 0.2, 'ShieldPay ab1').ok, false)
})

test('a receipt is accepted only with the key the shop gave separately', () => {
  const shop = signReceipt({ invoice: 'ab12', sol: 0.2 }, new Uint8Array(32).fill(1))
  const forged = signReceipt({ invoice: 'ab12', sol: 0.2 }, new Uint8Array(32).fill(2))
  assert.equal(verifyReceipt(shop, shop.public_key_hex), true)
  assert.equal(verifyReceipt(forged, shop.public_key_hex), false)
  assert.equal(verifyReceipt({ ...shop, body: { invoice: 'ab12', sol: 2 } }, shop.public_key_hex), false)
})

import { sealKeygen, sealReceipt, openReceipt } from '../src/features/pay/lib/seal.ts'

test('post-quantum receipt sealing: round trip, tamper, wrong key', () => {
  const k = sealKeygen()
  const env = sealReceipt({ invoice: 'ab12', sol: 0.2 }, k)
  assert.deepEqual(openReceipt(env, k), { invoice: 'ab12', sol: 0.2 })
  assert.equal(env.kem_ct.length / 2, 1568)
  const bad = { ...env, ct: env.ct.slice(0, -2) + (env.ct.endsWith('00') ? '01' : '00') }
  assert.throws(() => openReceipt(bad, k))
  assert.throws(() => openReceipt(env, sealKeygen()))
})

test('keyless till accepts only a real 32-byte public address', () => {
  assert.equal(isPayeeAddress('So11111111111111111111111111111111111111112'), true)
  assert.equal(isPayeeAddress('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'), true)
  assert.equal(isPayeeAddress('11111111111111111111111111111111'), true)
  assert.equal(isPayeeAddress('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1'), false)
  assert.equal(isPayeeAddress('z'.repeat(44)), false)
  assert.equal(isPayeeAddress('0OIl' + 'a'.repeat(40)), false)
  assert.equal(isPayeeAddress(''), false)
})

test('a typed prefix can itself be a valid address, so the till must wait for an explicit confirm', () => {
  const full = 'ChU4RC9TLpUEGLE7v4X1eMSDa4coso93VDZcrqTSdYZu'
  assert.equal(isPayeeAddress(full), true)
  assert.equal(isPayeeAddress(full.slice(0, -1)), true) // именно поэтому автопереключение по мере ввода запрещено
})

test('the address field never closes the keyboard on its own: the last character of an address would be lost', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../src/features/pay/receive-feature.tsx', import.meta.url), 'utf8')
  assert.equal(isPayeeAddress('JCYfDrXsYD12JBvzfxGpT3GqKrFRzJc2rrUwS62kYEQ'), true)   // 43 characters, someone else's address
  assert.equal(isPayeeAddress('JCYfDrXsYD12JBvzfxGpT3GqKrFRzJc2rrUwS62kYEQS'), true)  // 44 characters, the real one
  assert.doesNotMatch(src, /Keyboard\.dismiss/)
})

test('a lost wallet answer is not a refusal: the network decides, and Pay returns only when a late payment is impossible', async () => {
  const memo = 'ShieldPay ab12'
  const W = 'Payer1111111111111111111111111111111111111'
  const p = { key: 'ref', cluster: 'solana:devnet', payer: W, reference: 'ref', recipient: A, amount: 0.2, memo, sinceSlot: 500, lastValid: 1000 }
  const tx = (slot: number, signer = W, got = 0.2e9, err: unknown = null) => ({ slot, err, meta: { err, preBalances: [5e9, 0], postBalances: [5e9 - got, got] },
    transaction: { message: { accountKeys: [{ pubkey: signer, signer: true }, { pubkey: A, signer: false }], instructions: memoIx(memo) } } })
  const asked: { method: string; params: { minContextSlot?: number }[] }[] = []
  const net = (height: number, txs: (ReturnType<typeof tx> | null)[]) => (async (_u: unknown, o: { body: string }) => {
    const q = JSON.parse(o.body); asked.push(q)
    return { json: async () => ({ result: q.method === 'getEpochInfo' ? { absoluteSlot: height + 7, blockHeight: height }
      : q.method === 'getSignaturesForAddress' ? txs.map((x, i) => ({ signature: 's' + i, err: x?.err ?? null, slot: x?.slot ?? 600 })) : txs[Number(q.params[0].slice(1))] }) }
  }) as unknown as typeof fetch
  // Свой адрес узла у каждого случая: в сети одна подпись — это всегда одна и та же сделка.
  let node = 0
  const settle = (height: number, txs: (ReturnType<typeof tx> | null)[], q = p) => settlePending('http://x' + node++, q, net(height, txs))
  assert.deepEqual(await settle(900, []), { state: 'waiting' })
  assert.deepEqual(await settle(1032, []), { state: 'waiting' })                                   // запас 32 блока
  assert.deepEqual(await settle(1033, []), { state: 'free' })
  assert.equal(asked[0].method, 'getEpochInfo'); assert.equal(asked[1].params[1].minContextSlot, 907)  // отставший узел не отвечает
  assert.deepEqual(await settle(5000, [tx(600)]), { state: 'paid', signature: 's0' })
  // 24.12.2026, проверка на телефоне: платёж прошёл, магазин получил «не то», а экран писал «не был сделан, платите снова».
  // И «оплачено» тоже неправда: магазин ничего не получил. Поэтому отдельный ответ — «ушло не так».
  assert.deepEqual(await settle(5000, [tx(600, W, 0)]), { state: 'mismatch', signature: 's0' })
  assert.deepEqual(await settle(5000, [tx(600, 'Stranger')]), { state: 'free' })                    // чужая сделка с тем же reference
  assert.deepEqual(await settle(5000, [tx(600, W, 0.2e9, { InstructionError: 1 })]), { state: 'free' }) // сделка не прошла
  assert.deepEqual(await settle(5000, [null]), { state: 'waiting' })                                // видна, но ещё не читается
  const plain = { ...p, reference: undefined }
  assert.deepEqual(await settle(5000, [tx(499)], plain), { state: 'free' })                         // прежняя такая же оплата не в счёт
  assert.deepEqual(await settle(5000, [tx(600)], plain), { state: 'paid', signature: 's0' })
  assert.deepEqual(await settle(5000, [tx(600, W, 0.1e9)], plain), { state: 'free' })               // другой перевод тому же магазину
  for (const e of [{ code: -3, message: 'x' }, { code: -1 }, { code: 'ERROR_WALLET_NOT_FOUND' }, { message: 'Local association cancelled by user' }]) assert.equal(walletRefused(e), true)
  for (const e of [new Error('java.util.concurrent.TimeoutException: Timed out waiting for response with id=2'), { code: -4 }, { code: 'ERROR_SESSION_CLOSED' }, null, 'x']) assert.equal(walletRefused(e), false)
})

test('errors are shown in plain words', () => {
  assert.match(plainError(new Error('java.util.concurrent.TimeoutException: Timed out waiting for response with id=1')), /^The wallet did not answer in time/)
  assert.match(plainError({ code: 'ERROR_WALLET_NOT_FOUND', message: 'x' }), /^No wallet app/)
  assert.match(plainError(new TypeError('Network request failed')), /^No connection/)
  assert.equal(plainError(new Error('java.lang.IllegalStateException: broken')), 'broken')
  assert.equal(plainError(undefined), 'Something went wrong. Try again.')
})

// 27.12.2026: находки внешнего разбора ShieldPay 1.0.4.
const pageRpc = (sigs: { signature: string; slot: number; err: null; memo?: string }[], chain: Record<string, unknown>, height = 5000) => (async (_u: unknown, o: { body: string }) => {
  const { method, params } = JSON.parse(o.body)
  const from = params[1]?.before ? sigs.findIndex((s) => s.signature === params[1].before) + 1 : 0
  return { json: async () => ({ result: method === 'getEpochInfo' ? { absoluteSlot: height + 7, blockHeight: height } : method === 'getSignaturesForAddress' ? sigs.slice(from, from + params[1].limit) : (chain[params[0]] ?? null) }) }
}) as unknown as typeof fetch
const pay = (to: string, sol: number, memos: string[], logs: string[] = []) => ({ blockTime: 1, meta: { err: null, preBalances: [5e9, 0], postBalances: [5e9 - sol * 1e9, sol * 1e9], logMessages: logs },
  transaction: { message: { accountKeys: [{ pubkey: 'P', signer: true }, { pubkey: to, signer: false }], instructions: memoIx(...memos) } } })

test('one transfer never closes two invoices, and log text is not a memo', () => {
  const two = pay(A, 0.2, ['ShieldPay a1', 'ShieldPay b2'])
  assert.match(checkTx(two, A, 0.2, 'ShieldPay a1').reasons.join(), /more than one invoice/)
  assert.equal(checkTx(two, A, 0.2, 'ShieldPay b2').ok, false)
  assert.equal(checkTx(pay(A, 0.2, ['ShieldPay a1', 'thanks']), A, 0.2, 'ShieldPay a1').ok, true)
  assert.equal(checkTx(pay(A, 0.2, [], ['Program log: REFUND NOT ShieldPay a1!!', 'Program log: Memo (len 12): "ShieldPay a1"']), A, 0.2, 'ShieldPay a1').ok, false)
  assert.equal(checkTx(pay(A, 0.2, ['REFUND ShieldPay a1']), A, 0.2, 'ShieldPay a1').ok, false)
  const inner = { ...pay(A, 0.2, []), meta: { ...pay(A, 0.2, []).meta, innerInstructions: [{ instructions: memoIx('ShieldPay a1') }] } }
  assert.equal(checkTx(inner, A, 0.2, 'ShieldPay a1').ok, true)
})

test('junk only delays the real payment, it never hides it', async () => {
  const chain: Record<string, unknown> = { real: pay(A, 1, ['ShieldPay j1']) }
  const junk = Array.from({ length: 1100 }, (_, i) => { chain['x' + i] = pay(R, 0, []); return { signature: 'x' + i, slot: 700, err: null } })
  const sigs = [...junk.slice(0, 1050), { signature: 'real', slot: 600, err: null, memo: '[12] ShieldPay j1' }, ...junk.slice(1050)]
  assert.equal((await findPayment('http://junk1', 'ref', A, 1, 'ShieldPay j1', pageRpc(sigs, chain))).signature, 'real')
  // Узел не отдал поле memo, а мусор старше оплаты: каждый опрос продвигается дальше.
  const blind = [{ signature: 'real', slot: 900, err: null }, ...junk.slice(0, 60)]
  let polls = 0, ok = false
  while (!ok && polls < 10) { polls++; ok = (await findPayment('http://junk2', 'ref', A, 1, 'ShieldPay j1', pageRpc(blind, chain))).ok }
  assert.equal(ok, true); assert.equal(polls, 3)
})

test('the buyer sees "paid" only when the shop was paid, and one unreadable transaction does not hide it', async () => {
  const p = { key: 'k', cluster: 'solana:mainnet', payer: 'P', reference: 'ref', recipient: A, amount: 1, memo: 'ShieldPay c3', sinceSlot: 500, lastValid: 1000 }
  const s = (...n: string[]) => n.map((signature) => ({ signature, slot: 600, err: null }))
  assert.deepEqual(await settlePending('http://s1', p, pageRpc(s('evil'), { evil: pay(R, 1, []) })), { state: 'mismatch', signature: 'evil' })
  assert.deepEqual(await settlePending('http://s2', p, pageRpc(s('gone', 'real'), { real: pay(A, 1, ['ShieldPay c3']) })), { state: 'paid', signature: 'real' })
  assert.deepEqual(await settlePending('http://s3', p, pageRpc(s('gone'), {})), { state: 'waiting' })
  const busy = Array.from({ length: 150 }, (_, i) => ({ signature: 'b' + i, slot: 600, err: null }))
  const own = { ...p, reference: undefined }, chain: Record<string, unknown> = { real: pay(A, 1, ['ShieldPay c3']) }
  for (const b of busy) chain[b.signature] = pay(R, 0.1, [])
  let r = await settlePending('http://s4', own, pageRpc([...s('real'), ...busy], chain)), n = 1
  while (r.state === 'waiting' && n < 20) { r = await settlePending('http://s4', own, pageRpc([...s('real'), ...busy], chain)); n++ }
  assert.equal(r.state, 'paid')
})

test('tricky links and hidden letters', () => {
  assert.throws(() => parsePayUrl('solana:' + 'z'.repeat(44) + '?amount=1'), /not a Solana address/)
  assert.throws(() => parsePayUrl(`solana:${A}?amount=1?amount=9`), /question marks/)
  assert.equal(parsePayUrl(`solana:${A}?amount=1&spl%2Dtoken=${R}`).splToken, R)
  assert.equal(parsePayUrl(`solana:${A}?amount=1&memo=a=b`).memo, 'a=b')
  const q = { fiat: 'usd' as const, sol: 150, usdc: 1, solUsd: 150, at: 0 }
  for (const m of ['Cl\u200baim your prize', 'air\u2060drop', 'Ｃｌａｉｍ']) assert.equal(checkRequest({ recipient: A, amount: 0.1, message: m }, q, [A]).payable, false)
})

test('the memo of a real ShieldPay payment is accepted, whichever official Memo program wrote it', () => {
  // Настоящая оплата в devnet, 24.12.2026: TwzpJkehWsM24FMkGcV8qjXwsHr1McZXgkRzFRwJoiPQ5bDnYmYuoPDohZZQ6sk2jytqBf8aM4EfRdtkCvL9eXw
  const shop = 'JCYfDrXsYD12JBvzfxGpT3GqKrFRzJc2rrUwS62kYEQS'
  const real = (programId: string) => ({ meta: { err: null, preBalances: [8e7, 0], postBalances: [8e7 - 66248000, 66248000] }, transaction: { message: {
    accountKeys: [{ pubkey: 'C3xwybwgeCzMQsokpEADpLz8YE8WmdCFDE1Bxyzmyqtf', signer: true }, { pubkey: shop, signer: false }], instructions: [{ programId, parsed: 'ShieldPay aee3aeff05ee' }] } } })
  for (const id of MEMO_PROGRAMS) assert.equal(checkTx(real(id), shop, 0.066248, 'ShieldPay aee3aeff05ee').ok, true, id)
  assert.equal(checkTx(real('Evi1111111111111111111111111111111111111111'), shop, 0.066248, 'ShieldPay aee3aeff05ee').ok, false)
})
