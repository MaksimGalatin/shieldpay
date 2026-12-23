// Двухфазные намерения платежа на телефоне продавца: RESERVED → CONFIRMED / EXPIRED, лимит суммы за час.
// Счёт нельзя «оплатить» дважды, просроченный счёт не принимается, подмена получателя видна при сверке.
import { createMMKV } from 'react-native-mmkv'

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

export function expireOld(now = Date.now()): Intent[] {
  const list = loadIntents().map((i) => (i.state === 'RESERVED' && i.expires < now ? { ...i, state: 'EXPIRED' as const } : i))
  save(list)
  return list
}

export function reserve(i: Omit<Intent, 'state' | 'created' | 'expires'>, ttlMs = 5 * 60_000, maxFiatPerHour = 2000, now = Date.now()): Intent {
  const list = expireOld(now)
  // Счета бывают в разных валютах: складывать 2000 иен с 2000 долларов нельзя, другая валюта пересчитывается через SOL.
  const price = i.fiatAmount / i.amount
  const lastHour = list.filter((x) => x.state !== 'EXPIRED' && x.created > now - 3_600_000)
    .reduce((s, x) => s + (x.fiat === i.fiat ? x.fiatAmount : x.amount * price), 0)
  if (lastHour + i.fiatAmount > maxFiatPerHour) throw new Error(`hourly limit: ${lastHour + i.fiatAmount} ${i.fiat} is above ${maxFiatPerHour}`)
  const it: Intent = { ...i, state: 'RESERVED', created: now, expires: now + ttlMs }
  save([it, ...list])
  return it
}

/** `paidAt` — время блока. Оплата, прошедшая до срока, засчитывается, даже если телефон увидел её позже. */
export function confirm(id: string, signature: string, cluster: string, paidAt = Date.now()): Intent {
  const list = expireOld()
  const it = list.find((x) => x.id === id)
  if (!it) throw new Error('unknown intent')
  if (it.cluster && it.cluster !== cluster) throw new Error(`this invoice belongs to ${it.cluster}, not ${cluster}`)
  if (it.state === 'CONFIRMED') throw new Error('intent is CONFIRMED: cannot be paid again')
  if (paidAt > it.expires) throw new Error('paid after the invoice expired: check it with the customer')
  if (list.some((x) => x.signature === signature)) throw new Error('this transaction already paid another intent')
  const done = { ...it, state: 'CONFIRMED' as const, signature }
  save(list.map((x) => (x.id === id ? done : x)))
  return done
}
