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
import { useRef, useState } from 'react'
import { Text, TextInput, View } from 'react-native'
import { createMMKV } from 'react-native-mmkv'

import { useAppCluster } from '@/features/cluster/data-access/cluster-provider'
import { paymentInstructions } from '@/features/pay/lib/build-payment'
import { checkRequest, type PayCheck } from '@/features/pay/lib/guard'
import { CG_ATTRIBUTION, fetchQuote, guessFiat, type Quote } from '@/features/pay/lib/prices'
import { parsePayUrl, type PayRequest } from '@/features/pay/lib/solana-pay'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { WalletUiConnectButton } from '@/features/wallet/ui/wallet-ui-connect-button'

const book = createMMKV({ id: 'shieldpay-known-payees' })
const known = (): string[] => JSON.parse(book.getString('known') ?? '[]') as string[]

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

  const inspect = async (raw: string) => {
    // The previous request leaves the screen at once, and a slow answer for an older link never replaces a newer one.
    const turn = ++lastInspect.current
    setScanning(false); setReq(null); setCheck(null); setPaid(false); setMsg('Checking the link…')
    try {
      const r = parsePayUrl(raw)
      const q = await fetchQuote(guessFiat()).catch(() => null)
      if (turn !== lastInspect.current) return
      setReq(r); setQuote(q); setCheck(checkRequest(r, q, known())); setMsg('')
    } catch (e) {
      setReq(null); setCheck(null); setMsg('Not a safe payment link: ' + (e as Error).message)
    }
  }

  const pay = async () => {
    // One tap, one signature request: a second tap while the wallet opens must not ask to pay twice.
    if (!wallet.account || !req || req.amount == null || payingNow.current || paid) return
    // Ещё раз перед подписью: запрос токена или опасный запрос не превращается в перевод SOL.
    if (!checkRequest(req, quote, known()).payable) { setMsg('Payment not sent: this request cannot be paid here.'); return }
    payingNow.current = true
    setPaying(true)
    try {
      const { context: { slot }, value: bh } = await client.rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
      const signer = wallet.getTransactionSigner(wallet.account.address, slot)
      const message = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(signer, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
        (m) => appendTransactionMessageInstructions(paymentInstructions(signer, req.recipient, req.amount!, req.reference?.[0], req.memo), m),
      )
      assertIsTransactionMessageWithSingleSendingSigner(message)
      const sig = getBase58Decoder().decode(await signAndSendTransactionMessageWithSigners(message))
      book.set('known', JSON.stringify([req.recipient, ...known().filter((k) => k !== req.recipient)].slice(0, 100)))
      setPaid(true)
      setMsg('Paid. Signature ' + sig.slice(0, 16) + '…')
    } catch (e) {
      setMsg('Payment not sent: ' + (e as Error).message)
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
          {quote ? <Text className="text-xs text-muted">{CG_ATTRIBUTION}</Text> : null}
          {wallet.account ? (
            check.payable && !paid ? <Button isDisabled={paying} onPress={pay}><Button.Label>{paying ? 'Waiting for the wallet…' : 'Pay with my wallet'}</Button.Label></Button> : null
          ) : (
            <WalletUiConnectButton connect={wallet.connect} size="lg">Connect Wallet to pay</WalletUiConnectButton>
          )}
        </View>
      ) : null}
      {msg ? <Text className="text-sm text-muted">{msg}</Text> : null}
    </ShellUiPage>
  )
}
