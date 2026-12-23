// Тесты чистой логики ShieldPay без телефона: node --test (Node 24 исполняет TypeScript без сборки).
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildPayUrl, isPayeeAddress, parsePayUrl } from '../src/features/pay/lib/solana-pay.ts'
import { checkRequest } from '../src/features/pay/lib/guard.ts'
import { tokenAmount, fetchQuote } from '../src/features/pay/lib/prices.ts'
import { checkTx, findPayment } from '../src/features/pay/lib/verify-payment.ts'
import { signReceipt, verifyReceipt } from '../src/features/pay/lib/receipt.ts'

const A = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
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
  const q = { fiat: 'usd' as const, sol: 150, usdc: 1, at: 0 }
  const ok = checkRequest({ recipient: A, amount: 0.1 }, q, [A])
  assert.equal(ok.level, 'ok'); assert.equal(ok.fiatTotal, 15)
  assert.equal(checkRequest({ recipient: A, amount: 0.1 }, q, []).level, 'careful')
  assert.equal(checkRequest({ recipient: A, amount: 0.1, message: 'Claim your airdrop' }, q, [A]).level, 'danger')
  assert.equal(checkRequest({ recipient: A, amount: 10 }, q, [A], 500).level, 'careful')
})

test('fiat to token rounds up, quote parsing', async () => {
  assert.equal(tokenAmount(10, 150), 0.066667)
  const fake = (async () => ({ ok: true, json: async () => ({ solana: { eur: 140 }, 'usd-coin': { eur: 0.93 } }) })) as unknown as typeof fetch
  const q = await fetchQuote('eur', fake)
  assert.equal(q.sol, 140); assert.equal(q.usdc, 0.93)
})

test('merchant check: payee swap, underpay, memo, failed tx', () => {
  const tx = (keys: string[], pre: number[], post: number[], logs: string[], err: unknown = null) => ({
    meta: { err, preBalances: pre, postBalances: post, logMessages: logs },
    transaction: { message: { accountKeys: keys.map((k) => ({ pubkey: k })) } } })
  const memo = 'ShieldPay ab12'
  assert.equal(checkTx(tx(['P', A], [5e9, 0], [4.8e9, 0.2e9], [memo]), A, 0.2, memo).ok, true)
  assert.match(checkTx(tx(['P', R], [5e9, 0], [4.8e9, 0.2e9], [memo]), A, 0.2, memo).reasons[0], /payee swap/)
  assert.match(checkTx(tx(['P', A], [5e9, 0], [4.9e9, 0.1e9], [memo]), A, 0.2, memo).reasons[0], /underpaid/)
  assert.match(checkTx(tx(['P', A], [5e9, 0], [4.8e9, 0.2e9], []), A, 0.2, memo).reasons.join(), /memo/)
  assert.equal(checkTx(tx(['P', A], [5e9, 0], [4.8e9, 0.2e9], [memo], { InstructionError: 1 }), A, 0.2, memo).ok, false)
})

test('a token request or a request without an amount is never payable in SOL', () => {
  const q = { fiat: 'usd' as const, sol: 150, usdc: 1, at: 0 }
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
    transaction: { message: { accountKeys: [{ pubkey: 'P' }, { pubkey: to }] } } })
  const chain: Record<string, unknown> = { junk1: tx(R, 1, 'x'), junk2: tx(A, 1, 'x'), real: tx(A, 0.2e9, `Program log: Memo (len 14): "${memo}"`) }
  const rpc = (order: string[]) => (async (_u: unknown, o: { body: string }) => {
    const { method, params } = JSON.parse(o.body)
    return { json: async () => ({ result: method === 'getSignaturesForAddress' ? order.map((s) => ({ signature: s, err: s === 'failed' ? {} : null })) : chain[params[0]] }) }
  }) as unknown as typeof fetch
  for (const order of [['junk1', 'junk2', 'real'], ['real', 'junk2', 'failed', 'junk1']]) {
    const r = await findPayment('http://x', 'ref', A, 0.2, memo, rpc(order))
    assert.equal(r.ok, true); assert.equal(r.signature, 'real'); assert.equal(r.paidAt, 1_800_000_000_000)
  }
  assert.equal((await findPayment('http://x', 'ref', A, 0.2, memo, rpc(['junk1', 'junk2']))).ok, false)
  assert.equal(checkTx(tx(A, 0.2e9, `"${memo}"`) as never, A, 0.2, 'ShieldPay ab1').ok, false)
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
