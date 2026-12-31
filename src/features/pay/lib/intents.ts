// Двухфазные намерения платежа на телефоне продавца: RESERVED → CONFIRMED / EXPIRED, лимит суммы за час.
// Счёт нельзя «оплатить» дважды, просроченный счёт не принимается, подмена получателя видна при сверке.
import { createMMKV } from 'react-native-mmkv'

import { overHourlyLimit } from './hourly-limit'

export type IntentState = 'RESERVED' | 'CONFIRMED' | 'EXPIRED'
export interface Intent {
  id: string
  payee: string
  token: 'SOL' | 'USDC'
  amount: number
  fiat: string
  fiatAmount: number
  reference: string
  /** Сеть, в которой выставлен счёт: оплата в другой сети его не закрывает. У старых записей поля нет. */
  cluster?: string
  created: number
  expires: number
  state: IntentState
  signature?: string
}

const storage = createMMKV({ id: 'shieldpay-intents' })
const KEY = 'intents'

export function loadIntents(): Intent[] {
  try {
    return JSON.parse(storage.getString(KEY) ?? '[]') as Intent[]
  } catch {
    return []
  }
}

// Касса без ключей: адрес получателя можно ввести вручную — телефон продавца тогда только смотрит в сеть и ничего не подписывает.
export function loadPayee(): string {
  return storage.getString('payee') ?? ''
}
export function savePayee(address: string) {
  storage.set('payee', address)
}

function save(list: Intent[]) {
  storage.set(KEY, JSON.stringify(list.slice(0, 200)))
}

/** Последний незакрытый счёт. Телефон мог закрыть приложение, пока покупатель платил: касса сверит такой счёт с сетью. */
export function openIntent(): Intent | null {
  return loadIntents().find((i) => i.state === 'RESERVED') ?? null
}

export function expireOld(now = Date.now()): Intent[] {
  const list = loadIntents().map((i) => (i.state === 'RESERVED' && i.expires < now ? { ...i, state: 'EXPIRED' as const } : i))
  save(list)
  return list
}

export function reserve(i: Omit<Intent, 'state' | 'created' | 'expires'>, solUsd: number, ttlMs = 5 * 60_000, maxUsdPerHour = 2000, now = Date.now()): Intent {
  const list = expireOld(now)
  // Лимит общий для всех валют и считается в долларах через SOL: 2000 песо — это чуть больше доллара.
  const overUsd = overHourlyLimit(list, i.amount, solUsd, maxUsdPerHour, now)
  if (overUsd) throw new Error(`hourly limit: invoices for ${overUsd} USD in one hour are above ${maxUsdPerHour} USD`)
  const it: Intent = { ...i, state: 'RESERVED', created: now, expires: now + ttlMs }
  save([it, ...list])
  return it
}

/** `paidAt` — время блока. Оплата, прошедшая до срока, засчитывается, даже если телефон увидел её позже. */
export function confirm(id: string, signature: string, cluster: string, paidAt = Date.now()): Intent {
  const list = expireOld()
  const it = list.find((x) => x.id === id)
  if (!it) throw new Error('unknown intent')
  // Счёт без сети (старая запись) не закрывается: иначе его закрыли бы тестовые монеты.
  if (it.cluster !== cluster) throw new Error(`this invoice belongs to ${it.cluster ?? 'an unknown network'}, not ${cluster}`)
  if (it.state === 'CONFIRMED') throw new Error('intent is CONFIRMED: cannot be paid again')
  if (paidAt > it.expires) throw new Error('paid after the invoice expired: check it with the customer')
  if (list.some((x) => x.signature === signature)) throw new Error('this transaction already paid another intent')
  const done = { ...it, state: 'CONFIRMED' as const, signature }
  save(list.map((x) => (x.id === id ? done : x)))
  return done
}
