// Квитанция об оплате с постквантовой подписью ML-DSA-87 (FIPS 204). Ключ — семя устройства в MMKV.
// Любой может проверить квитанцию по открытому ключу продавца; подделанная сумма или адрес — подпись не сходится.
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js'
import { createMMKV } from 'react-native-mmkv'

const storage = createMMKV({ id: 'shieldpay-keys' })

function seed(): Uint8Array {
  let hex = storage.getString('mldsa-seed')
  if (!hex) {
    hex = bytesToHex(randomBytes(32))
    storage.set('mldsa-seed', hex)
  }
  return Uint8Array.from(hex.match(/.{2}/g)!.map((b) => parseInt(b, 16)))
}

export interface Receipt {
  body: Record<string, unknown>
  sha256: string
  pq_alg: 'ML-DSA-87'
  public_key_hex: string
  signature_hex: string
}

const enc = (o: Record<string, unknown>) => new TextEncoder().encode(JSON.stringify(o, Object.keys(o).sort()))

export function signReceipt(body: Record<string, unknown>): Receipt {
  const keys = ml_dsa87.keygen(seed())
  const data = enc(body)
  const sig = ml_dsa87.sign(data, keys.secretKey)
  return { body, sha256: bytesToHex(sha256(data)), pq_alg: 'ML-DSA-87', public_key_hex: bytesToHex(keys.publicKey), signature_hex: bytesToHex(sig) }
}

const hex2 = (h: string) => Uint8Array.from(h.match(/.{2}/g)!.map((b) => parseInt(b, 16)))

export function verifyReceipt(r: Receipt): boolean {
  try {
    const data = enc(r.body)
    return bytesToHex(sha256(data)) === r.sha256 && ml_dsa87.verify(hex2(r.signature_hex), data, hex2(r.public_key_hex))
  } catch {
    return false
  }
}
