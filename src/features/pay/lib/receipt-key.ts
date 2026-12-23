// Ключ подписи квитанций — в защищённом хранилище телефона (Android Keystore / iOS Keychain).
// До 22.12.2026 он лежал в MMKV открытым текстом: при первом обращении переносится, прежняя копия стирается.
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js'
import * as SecureStore from 'expo-secure-store'
import { createMMKV } from 'react-native-mmkv'

const NAME = 'shieldpay-mldsa-seed'
const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
const old = createMMKV({ id: 'shieldpay-keys' })

export function receiptSeed(): Uint8Array {
  let hex = SecureStore.getItem(NAME, options)
  if (!hex) {
    hex = old.getString('mldsa-seed') ?? bytesToHex(randomBytes(32))
    SecureStore.setItem(NAME, hex, options)
    if (SecureStore.getItem(NAME, options) !== hex) throw new Error('secure storage did not keep the receipt key')
  }
  if (old.contains('mldsa-seed')) old.remove('mldsa-seed')
  return Uint8Array.from(hex.match(/.{2}/g)!.map((b) => parseInt(b, 16)))
}
