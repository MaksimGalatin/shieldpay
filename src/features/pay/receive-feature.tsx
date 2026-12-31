// Экран продавца: сумма в местной валюте → курс CoinGecko → счёт Solana Pay (QR) → проверка оплаты в сети
// по reference → CONFIRMED с постквантовой квитанцией, или EXPIRED через 5 минут.
import { getAddressDecoder } from '@solana/kit'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { Button } from 'heroui-native/button'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'

import { useAppCluster } from '@/features/cluster/data-access/cluster-provider'
import { confirm, expireOld, type Intent, loadIntents, loadPayee, openIntent, reserve, savePayee } from '@/features/pay/lib/intents'
import { CG_ATTRIBUTION, fetchQuote, FIATS, type Fiat, guessFiat, parseFiatAmount, tokenAmount } from '@/features/pay/lib/prices'
import { signReceipt, type Receipt } from '@/features/pay/lib/receipt'
import { receiptSeed } from '@/features/pay/lib/receipt-key'
import { buildPayUrl, isPayeeAddress } from '@/features/pay/lib/solana-pay'
import { plainError } from '@/features/pay/lib/pay-outcome'
import { findPayment } from '@/features/pay/lib/verify-payment'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { WalletUiConnectButton } from '@/features/wallet/ui/wallet-ui-connect-button'
import { useHasSeekerGenesisToken } from '@/features/wallet/data-access/use-has-seeker-genesis-token'
import { useGetPrimarySkrDomain } from '@/features/wallet/data-access/use-get-primary-skr-domain'

const GRACE_MS = 30_000   // после срока ещё полминуты смотрим в сеть: оплата могла пройти в последнюю секунду

function randomId(): string {
  const b = new Uint8Array(6)
  crypto.getRandomValues(b)
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}

function randomAddress(): string {
  const b = new Uint8Array(32)
  crypto.getRandomValues(b)
  return getAddressDecoder().decode(b)
}

export function ReceiveFeature() {
  const wallet = useMobileWallet()
  const { cluster } = useAppCluster()
  const [fiat, setFiat] = useState<Fiat>(guessFiat())
  const [amount, setAmount] = useState('10')
  // The phone may close the app while the customer pays: the last open invoice comes back and is checked on the chain.
  const [intent, setIntent] = useState<Intent | null>(openIntent)
  const [lateId] = useState(() => (intent && intent.expires < Date.now() ? intent.id : null))
  const [status, setStatus] = useState<string>('')
  const [pricing, setPricing] = useState(false)
  const creating = useRef(false)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [history, setHistory] = useState<Intent[]>(loadIntents())
  // Адрес принимается только по кнопке: при вводе с клавиатуры первые 43 знака тоже бывают верным адресом — чужим.
  const [payeeText, setPayeeText] = useState('')
  const [payee, setPayee] = useState(loadPayee())
  const watchOnly = !wallet.account && isPayeeAddress(payee) ? payee : null
  const account = wallet.account ?? (watchOnly ? { address: watchOnly } : null)
  const genesis = useHasSeekerGenesisToken(account?.address as never)
  const skr = useGetPrimarySkrDomain(account?.address as never)

  const url = useMemo(() => intent && buildPayUrl({ recipient: intent.payee, amount: intent.amount, reference: [intent.reference],
    label: 'ShieldPay', message: `${intent.fiatAmount} ${intent.fiat.toUpperCase()}`, memo: `ShieldPay ${intent.id}` }), [intent])

  // Счёт живёт в той сети, где выставлен: в другой сети оплату не ищем и не засчитываем.
  const testNetwork = cluster.id !== 'solana:mainnet'
  const otherNetwork = !!intent?.cluster && intent.cluster !== cluster.id

  useEffect(() => {
    if (!intent || intent.state !== 'RESERVED' || otherNetwork) return
    let busy = false
    const t = setInterval(async () => {
      if (busy) return
      busy = true
      try {
        const r = await findPayment(cluster.url, intent.reference, intent.payee, intent.amount, `ShieldPay ${intent.id}`)
        if (r.ok && r.signature) {
          const done = confirm(intent.id, r.signature, cluster.id, r.paidAt)
          setIntent(done); setHistory(loadIntents())
          setReceipt(signReceipt({ invoice: done.id, payee: done.payee, sol: done.amount, fiat: `${done.fiatAmount} ${done.fiat}`, signature: r.signature, cluster: cluster.id, paid_at: new Date(r.paidAt ?? Date.now()).toISOString() }, receiptSeed()))
          setStatus('Paid in full to your address.' + (cluster.id === 'solana:mainnet' ? '' : ' These are test coins, not real money.'))
          return
        }
        if (Date.now() > intent.expires + GRACE_MS) {
          const list = expireOld(); setHistory(list); setIntent({ ...intent, state: 'EXPIRED' }); setStatus('Expired: ask the customer to scan a new invoice.')
        } else if (r.signature) setStatus(r.reasons.join('; '))
      } catch (e) {
        setStatus('Waiting for payment… (' + plainError(e).slice(0, 60) + ')')
      } finally {
        busy = false
      }
    }, 3000)
    return () => clearInterval(t)
  }, [intent, cluster, otherNetwork])

  if (!account) {
    return (
      <ShellUiPage centered>
        <Text className="text-center text-base text-foreground">Connect the wallet that should receive payments.</Text>
        <WalletUiConnectButton connect={wallet.connect} size="lg">Connect Wallet</WalletUiConnectButton>
        <Text className="mt-6 text-center text-sm text-muted">Or run a keyless till: paste the shop&apos;s public address. This phone will only watch the chain and never sign.</Text>
        {/* Never close the keyboard here by itself: 43 of the 44 characters can already be a valid address, and the last one would be lost. */}
        <TextInput value={payeeText} onChangeText={setPayeeText}
          placeholder="Shop address (public key)" autoCapitalize="none" autoCorrect={false} accessibilityLabel="Shop public address"
          className="w-full rounded-xl border border-border px-4 py-3 text-sm text-foreground" />
        {payeeText && !isPayeeAddress(payeeText) ? <Text className="text-sm text-danger">This is not a complete Solana address yet.</Text> : null}
        {isPayeeAddress(payeeText) ? (
          <>
            <Text className="text-center text-sm text-foreground">Compare every character with the shop&apos;s wallet:{'\n'}{payeeText.trim()}</Text>
            <Button onPress={() => { const v = payeeText.trim(); savePayee(v); setPayee(v) }}><Button.Label>Use this address</Button.Label></Button>
          </>
        ) : null}
      </ShellUiPage>
    )
  }

  const create = async () => {
    // One tap, one invoice: while the price loads, a second tap would replace the QR the customer has already scanned.
    if (creating.current) return
    creating.current = true
    setPricing(true)
    try {
      const fiatAmount = parseFiatAmount(amount)
      const q = await fetchQuote(fiat)
      const it = reserve({ id: randomId(), cluster: cluster.id, payee: account.address, token: 'SOL', amount: tokenAmount(fiatAmount, q.sol), fiat, fiatAmount, reference: randomAddress() }, q.solUsd)
      setIntent(it); setReceipt(null); setStatus(`1 SOL = ${q.sol} ${fiat.toUpperCase()} · ${CG_ATTRIBUTION}`); setHistory(loadIntents())
    } catch (e) {
      setStatus(plainError(e))
    } finally {
      creating.current = false
      setPricing(false)
    }
  }

  return (
    <ShellUiPage>
      {testNetwork ? (
        <View className="rounded-xl border border-danger px-3 py-2">
          <Text className="text-sm font-semibold text-danger">TEST NETWORK ({cluster.label}): these coins have no value.</Text>
          <Text className="text-sm text-foreground">Do not hand over goods. For real payments choose Mainnet in Settings.</Text>
        </View>
      ) : null}
      <View className="gap-2">
        <Text className="text-xs text-muted">Receiving to {skr.data ?? `${account.address.slice(0, 4)}…${account.address.slice(-4)}`}{genesis.data ? ' · Seeker Genesis holder ✓' : ''}{watchOnly ? ' · keyless till (watch-only)' : ''}</Text>
        {watchOnly ? <Pressable onPress={() => { setPayeeText(''); setPayee(''); savePayee('') }}><Text className="text-xs text-accent">Change address</Text></Pressable> : null}
        <View className="flex-row flex-wrap gap-2">
          {FIATS.slice(0, 8).map((f) => (
            <Pressable key={f} onPress={() => setFiat(f)} className={`rounded-full px-3 py-1 ${f === fiat ? 'bg-accent' : 'bg-surface'}`}>
              <Text className={f === fiat ? 'text-accent-foreground' : 'text-foreground'}>{f.toUpperCase()}</Text>
            </Pressable>
          ))}
        </View>
        <TextInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" accessibilityLabel="Amount in local currency"
          className="rounded-xl border border-border px-4 py-3 text-2xl text-foreground" />
        <Button isDisabled={pricing} onPress={create}><Button.Label>{pricing ? 'Getting the price…' : 'Create invoice'}</Button.Label></Button>
      </View>
      {intent && url ? (
        <View className="items-center gap-3 rounded-2xl bg-surface p-4">
          <Text className="text-lg font-bold text-foreground">{intent.fiatAmount} {intent.fiat.toUpperCase()} = {intent.amount} SOL</Text>
          {intent.state === 'RESERVED' && intent.id !== lateId ? <View className="rounded-xl bg-white p-3"><QRCode value={url} size={230} /></View> : null}
          <Text className={`text-base font-semibold ${intent.state === 'CONFIRMED' ? 'text-success' : intent.state === 'EXPIRED' ? 'text-danger' : 'text-foreground'}`}>{intent.state}</Text>
          <Text className="text-center text-sm text-muted">{otherNetwork ? `This invoice is on ${intent.cluster}. Switch the network back to see the payment.` : status}</Text>
          {receipt ? <Text className="text-center text-xs text-muted">ML-DSA-87 signed receipt · sha256 {receipt.sha256.slice(0, 16)}…</Text> : null}
        </View>
      ) : status ? <Text className="text-sm text-muted">{status}</Text> : null}
      <View className="gap-1">
        <Text className="font-semibold text-foreground">Invoices</Text>
        {history.slice(0, 8).map((h) => (
          <Text key={h.id} className="text-sm text-muted">{h.state} · {h.fiatAmount} {h.fiat.toUpperCase()} · {h.amount} SOL</Text>
        ))}
      </View>
    </ShellUiPage>
  )
}
