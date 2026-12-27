// Экран покупателя: сканер QR камерой → разбор Solana Pay → проверка (сумма в местной валюте по CoinGecko, новый
// получатель, текст-приманка, лимит) → оплата через Mobile Wallet Adapter. Подпись — только после того, как человек увидел проверку.
import {
  appendTransactionMessageInstructions,
  assertIsTransactionMessageWithSingleSendingSigner,
  createTransactionMessage,
  getBase58Decoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signAndSendTransactionMessageWithSigners,
} from '@solana/kit'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { Button } from 'heroui-native/button'
import { useEffect, useRef, useState } from 'react'
import { Text, TextInput, View } from 'react-native'
import { createMMKV } from 'react-native-mmkv'

import { useAppCluster } from '@/features/cluster/data-access/cluster-provider'
import { paymentInstructions } from '@/features/pay/lib/build-payment'
import { checkRequest, type PayCheck } from '@/features/pay/lib/guard'
import { CG_ATTRIBUTION, fetchQuote, guessFiat, type Quote } from '@/features/pay/lib/prices'
import { plainError, walletRefused } from '@/features/pay/lib/pay-outcome'
import { parsePayUrl, type PayRequest } from '@/features/pay/lib/solana-pay'
import { findPayment, type Pending, settlePending } from '@/features/pay/lib/verify-payment'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { WalletUiConnectButton } from '@/features/wallet/ui/wallet-ui-connect-button'

const book = createMMKV({ id: 'shieldpay-known-payees' })
const known = (): string[] => JSON.parse(book.getString('known') ?? '[]') as string[]
const remember = (payee: string) => book.set('known', JSON.stringify([payee, ...known().filter((k) => k !== payee)].slice(0, 100)))
// Платежи с неизвестным исходом. Записаны ДО запроса подписи: пока открыт кошелёк, Android может закрыть приложение.
const loadPending = (): Pending[] => JSON.parse(book.getString('pending') ?? '[]') as Pending[]
const keyOf = (r: PayRequest) => r.reference?.[0] ?? `${r.recipient}|${r.amount}|${r.memo ?? ''}`

// Одна и та же ссылка в тестовой и в настоящей сети — разные платежи.
const paidKey = (cluster: string, key: string) => `${cluster}|${key}`

export function PayFeature() {
  const wallet = useMobileWallet()
  const { client, cluster } = useAppCluster()
  const [perm, requestPerm] = useCameraPermissions()
  const [scanning, setScanning] = useState(false)
  const [text, setText] = useState('')
  const [req, setReq] = useState<PayRequest | null>(null)
  const [check, setCheck] = useState<PayCheck | null>(null)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [msg, setMsg] = useState('')
  const [paying, setPaying] = useState(false)
  const [paid, setPaid] = useState(false)
  const payingNow = useRef(false)
  const lastInspect = useRef(0)
  const settled = useRef(new Set<string>())
  const [pending, setPending] = useState<Pending[]>(loadPending)
  const savePending = (list: Pending[]) => { book.set('pending', JSON.stringify(list)); setPending(list) }
  const waiting = !!req && pending.some((p) => p.key === keyOf(req) && p.cluster === cluster.id)
  // Счёт на свой же кошелёк: деньги не переходят, и касса такую оплату не засчитает.
  const toSelf = !!req && !!wallet.account && String(wallet.account.address) === req.recipient
  const current = useRef('')
  useEffect(() => { current.current = req ? keyOf(req) : '' }, [req])

  useEffect(() => {
    if (paying || !pending.some((p) => p.cluster === cluster.id)) return
    let busy = false
    const t = setInterval(async () => {
      if (busy) return
      busy = true
      try {
        for (const p of pending.filter((x) => x.cluster === cluster.id)) {
          const r = await settlePending(cluster.url, p).catch(() => null)
          if (!r || r.state === 'waiting') continue
          savePending(loadPending().filter((x) => x.key !== p.key || x.cluster !== p.cluster))
          if (r.state === 'paid') { settled.current.add(paidKey(p.cluster, p.key)); remember(p.recipient) }
          if (current.current && current.current !== p.key) continue
          if (current.current && r.state === 'paid') setPaid(true)
          if (r.state === 'mismatch') {
            setReq(null); setCheck(null)
            setMsg(`Your wallet sent a payment for this invoice, but the shop did not receive ${p.amount} SOL. Do not pay again yet: open signature ${(r.signature ?? '').slice(0, 16)}… in your wallet history and talk to the shop.`)
            continue
          }
          setMsg(r.state === 'paid' ? `Paid ${p.amount} SOL: the network has confirmed it. Signature ${(r.signature ?? '').slice(0, 16)}…`
            : `The payment of ${p.amount} SOL was not made: the network has no such payment, and the wallet can no longer send it. You can pay again.`)
        }
      } finally {
        busy = false
      }
    }, 4000)
    return () => clearInterval(t)
  }, [pending, paying, cluster])

  const inspect = async (raw: string) => {
    // The previous request leaves the screen at once, and a slow answer for an older link never replaces a newer one.
    const turn = ++lastInspect.current
    setScanning(false); setReq(null); setCheck(null); setPaid(false); setMsg('Checking the link…')
    try {
      const r = parsePayUrl(raw)
      const q = await fetchQuote(guessFiat()).catch(() => null)
      if (turn !== lastInspect.current) return
      setReq(r); setQuote(q); setCheck(checkRequest(r, q, known()))
      if (r.reference?.[0] && settled.current.has(paidKey(cluster.id, r.reference[0]))) { setPaid(true); setMsg('You have already paid this invoice.') } else setMsg('')
    } catch (e) {
      setReq(null); setCheck(null); setMsg('Not a safe payment link: ' + plainError(e))
    }
  }

  const pay = async () => {
    // One tap, one signature request: a second tap while the wallet opens must not ask to pay twice.
    if (!wallet.account || !req || req.amount == null || payingNow.current || paid || waiting || toSelf) return
    // Ещё раз перед подписью: запрос токена или опасный запрос не превращается в перевод SOL.
    if (!checkRequest(req, quote, known()).payable) { setMsg('Payment not sent: this request cannot be paid here.'); return }
    payingNow.current = true
    setPaying(true)
    const key = keyOf(req)
    let asked = false
    try {
      // The same invoice may have been paid before the app was closed: ask the network first.
      if (req.reference?.[0]) {
        const before = await findPayment(cluster.url, req.reference[0], req.recipient, req.amount, req.memo ?? '')
        if (before.ok) { settled.current.add(paidKey(cluster.id, key)); setPaid(true); setMsg('This invoice is already paid. Do not pay again.'); return }
      }
      const { context: { slot }, value: bh } = await client.rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
      const signer = wallet.getTransactionSigner(wallet.account.address, slot)
      const message = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(signer, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
        (m) => appendTransactionMessageInstructions(paymentInstructions(signer, req.recipient, req.amount!, req.reference?.[0], req.memo), m),
      )
      assertIsTransactionMessageWithSingleSendingSigner(message)
      savePending([...loadPending().filter((p) => p.key !== key || p.cluster !== cluster.id), { key, cluster: cluster.id, payer: String(wallet.account.address), reference: req.reference?.[0], recipient: req.recipient, amount: req.amount, memo: req.memo ?? '', sinceSlot: Number(slot), lastValid: Number(bh.lastValidBlockHeight) }])
      asked = true
      const sig = getBase58Decoder().decode(await signAndSendTransactionMessageWithSigners(message))
      // Подпись — ещё не оплата: «Paid» говорит сеть, а не кошелёк. Запись остаётся, исход принесёт опрос выше.
      setMsg('Sent. Waiting for the network to confirm it. Signature ' + sig.slice(0, 16) + '…')
    } catch (e) {
      if (asked && !walletRefused(e)) {
        setMsg('The wallet did not answer, so the payment may still have gone through. Do not pay again yet: ShieldPay is checking the network. It takes a few minutes at most.')
        return
      }
      if (asked) savePending(loadPending().filter((p) => p.key !== key || p.cluster !== cluster.id))
      setMsg('Payment not sent: ' + (walletRefused(e) && !/NOT_FOUND/.test(String((e as { code?: unknown }).code)) ? 'you declined it in the wallet.' : plainError(e)))
    } finally {
      payingNow.current = false
      setPaying(false)
    }
  }

  const color = check?.level === 'danger' ? 'bg-danger' : check?.level === 'careful' ? 'bg-warning' : 'bg-success'
  return (
    <ShellUiPage>
      {scanning && perm?.granted ? (
        <View className="h-80 overflow-hidden rounded-2xl">
          <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => inspect(data)} />
        </View>
      ) : null}
      <Button onPress={async () => { if (!perm?.granted) await requestPerm(); setScanning((s) => !s) }}>
        <Button.Label>{scanning ? 'Stop the camera' : 'Scan a payment QR'}</Button.Label>
      </Button>
      <TextInput value={text} onChangeText={setText} placeholder="or paste a solana: payment link" autoCapitalize="none"
        className="rounded-xl border border-border px-4 py-3 text-foreground" accessibilityLabel="Payment link" />
      <Button variant="outline" onPress={() => inspect(text)}><Button.Label>Check this link</Button.Label></Button>
      {req && check ? (
        <View className="gap-2 rounded-2xl bg-surface p-4">
          <View className={`rounded-xl px-3 py-2 ${color}`}>
            <Text className="text-lg font-bold text-white">{check.level === 'danger' ? 'DANGER — do not pay' : check.level === 'careful' ? 'CAREFUL — read before paying' : 'Looks right'}</Text>
          </View>
          <Text className="text-2xl font-bold text-foreground">{req.amount ?? '?'} {req.splToken ? `token ${req.splToken.slice(0, 4)}…${req.splToken.slice(-4)}` : 'SOL'}{check.fiatTotal != null && quote ? ` ≈ ${check.fiatTotal} ${quote.fiat.toUpperCase()}` : ''}</Text>
          <Text className="text-sm text-muted">to {req.recipient.slice(0, 6)}…{req.recipient.slice(-6)}{req.label ? ` · ${req.label}` : ''}</Text>
          <Text className="text-xs text-muted">Network: {cluster.label}{cluster.id === 'solana:mainnet' ? '' : ' (test coins, no real value)'}</Text>
          {check.reasons.map((r) => <Text key={r} className="text-sm text-foreground">• {r}</Text>)}
          {toSelf ? <Text className="text-sm text-foreground">• this invoice pays the wallet connected here, so there is nothing to send. Open it on the customer’s phone.</Text> : null}
          {quote ? <Text className="text-xs text-muted">{CG_ATTRIBUTION}</Text> : null}
          {wallet.account ? (
            check.payable && !paid && !waiting && !toSelf ? <Button isDisabled={paying} onPress={pay}><Button.Label>{paying ? 'Waiting for the wallet…' : 'Pay with my wallet'}</Button.Label></Button> : null
          ) : (
            <WalletUiConnectButton connect={wallet.connect} size="lg">Connect Wallet to pay</WalletUiConnectButton>
          )}
        </View>
      ) : null}
      {msg ? <Text className="text-sm text-muted">{msg}</Text> : null}
    </ShellUiPage>
  )
}
