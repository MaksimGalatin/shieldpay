import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js'
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { gcm } from '@noble/ciphers/aes.js'
import { hkdf } from '@noble/hashes/hkdf.js'

// Постквантовое шифрование квитанции для одного получателя (бухгалтер, налоговый консультант):
// X25519 + ML-KEM-1024 (FIPS 203) → HKDF-SHA256 → AES-256-GCM. Подмена любого байта — расшифровка невозможна.

const hex2 = (h: string) => Uint8Array.from(h.match(/.{2}/g)!.map((b) => parseInt(b, 16)))

export interface SealKeys { x25519Secret: Uint8Array; x25519Public: Uint8Array; kemSecret: Uint8Array; kemPublic: Uint8Array }

export function sealKeygen(): SealKeys {
  const xs = x25519.utils.randomSecretKey()
  const k = ml_kem1024.keygen()
  return { x25519Secret: xs, x25519Public: x25519.getPublicKey(xs), kemSecret: k.secretKey, kemPublic: k.publicKey }
}

export function sealReceipt(r: unknown, to: { x25519Public: Uint8Array; kemPublic: Uint8Array }) {
  const eph = x25519.utils.randomSecretKey()
  const ssX = x25519.getSharedSecret(eph, to.x25519Public)
  const { cipherText, sharedSecret } = ml_kem1024.encapsulate(to.kemPublic)
  const ephPub = x25519.getPublicKey(eph)
  const key = hkdf(sha256, new Uint8Array([...ssX, ...sharedSecret]), undefined, new Uint8Array([...ephPub, ...cipherText]), 32)
  const nonce = randomBytes(12)
  const ct = gcm(key, nonce).encrypt(new TextEncoder().encode(JSON.stringify(r)))
  return { v: 'x25519+ML-KEM-1024/HKDF-SHA256/AES-256-GCM v1', eph: bytesToHex(ephPub), kem_ct: bytesToHex(cipherText), nonce: bytesToHex(nonce), ct: bytesToHex(ct) }
}

export function openReceipt(env: ReturnType<typeof sealReceipt>, keys: SealKeys): unknown {
  const ephPub = hex2(env.eph), kemCt = hex2(env.kem_ct)
  const ssX = x25519.getSharedSecret(keys.x25519Secret, ephPub)
  const ssK = ml_kem1024.decapsulate(kemCt, keys.kemSecret)
  const key = hkdf(sha256, new Uint8Array([...ssX, ...ssK]), undefined, new Uint8Array([...ephPub, ...kemCt]), 32)
  return JSON.parse(new TextDecoder().decode(gcm(key, hex2(env.nonce)).decrypt(hex2(env.ct))))
}
