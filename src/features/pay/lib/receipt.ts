// Квитанция об оплате с постквантовой подписью ML-DSA-87 (FIPS 204). Ключ хранит receipt-key.ts.
// Ключ внутри самой квитанции говорит только о целостности: кто её подписал, видно лишь при сверке с ключом,
// который продавец дал отдельно. Поэтому проверка требует этот ключ.
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

export interface Receipt {
  body: Record<string, unknown>
  sha256: string
  pq_alg: 'ML-DSA-87'
  public_key_hex: string
  signature_hex: string
}

const enc = (o: Record<string, unknown>) => new TextEncoder().encode(JSON.stringify(o, Object.keys(o).sort()))

export function signReceipt(body: Record<string, unknown>, seed: Uint8Array): Receipt {
  const keys = ml_dsa87.keygen(seed)
  const data = enc(body)
  const sig = ml_dsa87.sign(data, keys.secretKey)
  return { body, sha256: bytesToHex(sha256(data)), pq_alg: 'ML-DSA-87', public_key_hex: bytesToHex(keys.publicKey), signature_hex: bytesToHex(sig) }
}

const hex2 = (h: string) => Uint8Array.from(h.match(/.{2}/g)!.map((b) => parseInt(b, 16)))

export function verifyReceipt(r: Receipt, sellerPublicKeyHex: string): boolean {
  try {
    if (r.pq_alg !== 'ML-DSA-87' || r.public_key_hex.toLowerCase() !== sellerPublicKeyHex.trim().toLowerCase()) return false
    const data = enc(r.body)
    return bytesToHex(sha256(data)) === r.sha256 && ml_dsa87.verify(hex2(r.signature_hex), data, hex2(r.public_key_hex))
  } catch {
    return false
  }
}
