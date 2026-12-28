# ShieldPay — tap-free crypto checkout on Seeker, with a payment guard

> **Commercial use is paid.** This project is free only for personal, non-commercial use. Any business use needs a paid written licence from CODE Eternal LLC, for example taking payments in a shop or a service. **Price: US$15 per month for one shop.** Write to contact@codeofdigitaleternity.com with your company name and what you want to use it for. [Licence text](LICENSE)

**Track:** Seeker Mobile Apps (CoinGecko × Superteam "Long Tail") · **Native Android app** (Expo / React Native, built from the official `expo-kit-wallet` Solana Mobile template) · **License:** PolyForm Noncommercial 1.0.0 (template parts: Apache-2.0)

ShieldPay turns a Seeker into a checkout counter and a safe wallet companion:

- **Receive** — a shop types the price in its own currency (USD, EUR, BRL, MXN, INR…). ShieldPay converts it to SOL with the **CoinGecko** price of that moment, shows a **Solana Pay QR** with a one-time reference and an invoice memo, and watches the chain until the payment lands. The invoice is **two-phase**: `RESERVED → CONFIRMED` once, or `EXPIRED` after 5 minutes; an hourly limit of 2,000 USD, the same for every currency, stops runaway invoicing. On a test network the till says so in red, because test coins have no value.
- **Pay** — a customer scans a QR with the **phone camera**. Before signing, ShieldPay shows the amount in the customer's own currency (CoinGecko), warns about a **first-time payee**, a **large amount**, a **token instead of SOL**, and **scam text** (seed phrase, "claim your airdrop"), then pays through **Mobile Wallet Adapter**.
- **Merchant check** — a payment counts only if the transaction succeeded, **paid this exact address** (payee-swap check), **paid at least the invoice**, and **carries exactly this invoice memo, read only from the official Memo programs**. A transfer that names two invoices is refused, and the same transaction cannot confirm two invoices.
- **Post-quantum receipts** — every confirmed payment gets a receipt signed with **ML-DSA-87 (FIPS 204)** on the device; anyone can verify it with the shop's public key. The signing key is kept in the phone's secure storage (Android Keystore) since v1.0.3.
- **Keyless till** — the shop phone does not need a wallet at all: paste the shop's public address and the phone only watches the chain and never signs. A stolen till phone holds no keys and can move no money.
- **Post-quantum sealing** — a receipt can be encrypted for one reader (an accountant) with **X25519 + ML-KEM-1024 (FIPS 203) → AES-256-GCM**; changing one byte makes it fail to open (unit-tested). This is a library function ([`seal.ts`](src/features/pay/lib/seal.ts)); the app has no button for it yet.
- **Seeker-native** — the shop's **.skr** domain and a **Seeker Genesis Token** badge are shown on the receive screen.

It only makes sense on a phone: the camera reads the QR, the phone sits on the counter, and the wallet signs through Mobile Wallet Adapter.

## Screenshots (Android emulator)

![v1.0.5: a payment, a transfer that names two invoices is refused, the honest payment is confirmed after 26 junk transactions](docs/screenshots/7_v105_one_invoice.png)

*v1.0.5, 27 Dec 2026: the customer pays. A transfer that names two invoices is refused and the invoice stays open. After 26 junk transactions with the same reference, the honest payment is still found and confirmed.*

![v1.0.4: the till names the test network, a payment found after a lost wallet answer, a payment that was not made](docs/screenshots/6_v104_network_says.png)

*v1.0.4, 24 Dec 2026: the till names the test network. The app was closed while the wallet was sending, and it still found the payment. When the wallet never answered, Pay came back only after the network could no longer accept the payment.*

The payment in v1.0.3:

![v1.0.3: the shop address above the keyboard, the payment, the confirmed invoice](docs/screenshots/5_v103_paid.png)

*v1.0.3, 23 Dec 2026: the shop address stays visible above the keyboard, the customer pays, the till confirms by itself.*

The same flow in v1.0.2:

| Keyless till | Invoice with the CoinGecko rate | Scam request | The till's invoice, customer side |
|---|---|---|---|
| ![keyless till](docs/screenshots/1_keyless_till.png) | ![invoice](docs/screenshots/2_invoice_qr.png) | ![scam request](docs/screenshots/3_scam_request_blocked.png) | ![customer check](docs/screenshots/4_customer_check.png) |

## How the CoinGecko API is used

- `GET https://api.coingecko.com/api/v3/simple/price?ids=solana,usd-coin&vs_currencies=<fiat>` — the price of SOL (and USDC) in the shop's and the customer's currency, at invoice time and at scan time; shown with "Price data by CoinGecko".

## How Solana Mobile is used

- Built from the official `expo-kit-wallet` template; native Android (Expo / React Native), no web view.
- **Mobile Wallet Adapter** connects the customer's wallet and signs and sends the payment ([`pay-feature.tsx`](src/features/pay/pay-feature.tsx)); the shop can connect a wallet or stay keyless.
- **Only the network says "Paid".** The wallet sends the payment itself, so silence is not a refusal. ShieldPay looks for the payment by the invoice reference and gives the Pay button back only when the network can no longer accept it.
- **Tested end to end on 27 Dec 2026** with the signed v1.0.5 APK, installed over v1.0.4, on an Android 15 emulator with the Fake Wallet on devnet, [run by GitHub Actions](https://github.com/MaksimGalatin/shieldpay/actions/runs/52187817480): the update keeps the shop address; connect, sign, send, till CONFIRMED; [one transfer for two invoices](https://explorer.solana.com/tx/62xXXFqRKJXkWZ2BovGDQg4ysDoZgctk4VcDqaFhNmgeQ9uJHKZQeMCp7X33FJhZhpLEE6k3fztGsNEQ9UMpNHL8?cluster=devnet) is refused; after 26 junk transactions [the honest payment](https://explorer.solana.com/tx/5Kibw5RZGq3kYih12698aeEvwgYTQR3tRJipQBt46LkyiymXr1zVqp8FnWaqv6sWBbidd54u4cxSLK7ngV6BCZGq?cluster=devnet) is confirmed. The script is [`e2e/phone.py`](e2e/phone.py). Not tested on a Seeker phone yet
- **Tested on 24 Dec 2026** with the v1.0.4 APK, installed over v1.0.3, on an Android 15 emulator with the Fake Wallet on devnet: invoice for 4 USD, connect, sign, send, till CONFIRMED. The payment: [`TwzpJkeh…`](https://explorer.solana.com/tx/TwzpJkehWsM24FMkGcV8qjXwsHr1McZXgkRzFRwJoiPQ5bDnYmYuoPDohZZQ6sk2jytqBf8aM4EfRdtkCvL9eXw?cluster=devnet). A payment whose wallet answer was lost: [`22EdD3YG…`](https://explorer.solana.com/tx/22EdD3YGccf4dBtmzzJCFAA3PjMw8UvHYosNN4yaqKiEvPvSNQ51sCaU1TUiTDPvtSZXjyWLLvZjRUdBxM55fEXv?cluster=devnet). Not tested on a Seeker phone yet.
- **Tested on 23 Dec 2026** with the v1.0.3 APK on an Android emulator with the Fake Wallet on devnet: invoice for 4 USD, connect, sign, send, till CONFIRMED, receipt signed. The payment: [`36PX44fc…TXpASf`](https://explorer.solana.com/tx/36PX44fcJLZ4nwJtAadiQVzufvrT8t2ru1VXVwcLmRYRdJVdQAFb8c4m3rKfEQVsvRTAa71k9sQdB3EkSqTXpASf?cluster=devnet).
- **The first full test, 15 Dec 2026,** with the v1.0.2 APK, an Android emulator and Solana Mobile's Fake Wallet (v1, release 0.7.2) on devnet: invoice for 10 USD, connect, sign and send in the wallet, and the keyless till moved to CONFIRMED by itself with a signed receipt. The payment: [`2N7FeTAa…kqQm3`](https://explorer.solana.com/tx/2N7FeTAa4bh91WEnnhhXcUmUsmpFB8XW8fHF94gWncY54bMqooJj48bRhNYtkQfaCzpB9QgxqJ4Zac6XZ3NkqQm3?cluster=devnet). To repeat it, install the APK and the Fake Wallet, and keep the cluster on devnet (the default). Not tested yet: a physical Seeker.
- **Seeker extras:** `.skr` domain of the shop and the **Seeker Genesis Token** check on the receive screen.
- **Phone camera** reads the payment QR.

## How Solana is used

- **Mobile Wallet Adapter** (`@wallet-ui/react-native-kit`): connect and sign-and-send.
- **Solana Pay** transfer requests (`solana:<recipient>?amount=&reference=&memo=`), built and parsed strictly (no scientific notation, no negative amounts, base58 checks).
- Payment: System `transfer` + the invoice `reference` as a read-only account + an SPL Memo instruction (`@solana/kit`, `@solana-program/system`, `@solana-program/memo`).
- Verification: `getSignaturesForAddress(reference)` + `getTransaction` (jsonParsed) — payee, amount, memo, success.
- `.skr` domain (`@solana-mobile/skr-domain`) and Seeker Genesis Token (`@solana-mobile/skr-genesis-token`) on mainnet.

## Build and run

No keys are needed: `.env.example` is empty on purpose. The quickest way is the [v1.0.5 APK](https://github.com/MaksimGalatin/shieldpay/releases/tag/v1.0.5).

```bash
npm install
npm run android                  # dev build on a device or emulator with a wallet (e.g. Fake Wallet / Phantom)
cd android && ./gradlew assembleRelease   # release APK: android/app/build/outputs/apk/release/app-release.apk
node --test tests/lib.test.ts    # unit tests of the payment logic and post-quantum sealing (Node 24, no phone needed)
```

The APK is built by GitHub Actions (`.github/workflows/android.yml`, arm64-v8a for Seeker and x86_64 for emulators). From v1.0.3 the released file is signed with the CODE Eternal release key, not with the public debug key that React Native ships. Check it with `apksigner verify --print-certs ShieldPay.apk`: the certificate SHA-256 must be `30e807252f54151d9a68beeb80ff8e5e12138fde91c9f571099971c6ce168dc2`. Versions 1.0.0–1.0.2 used the debug key, so Android asks you to uninstall them before installing 1.0.3. Default cluster: devnet, a test network. For real payments open Settings, enter the address of a Mainnet RPC node and choose Mainnet.

## Limits, stated plainly

- Payments are in SOL; a request for an SPL token is flagged and not paid by ShieldPay.
- NFC tap-to-pay is not in this build.

Built by Maksim Galatin (CODE Eternal LLC) for the CoinGecko × Superteam "Long Tail" hackathon, from 15 Dec 2026, on the official Solana Mobile template (its original README is kept as `TEMPLATE_README.md`).

Price data by [CoinGecko](https://www.coingecko.com)

## License

ShieldPay is source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE). Personal use, research, teaching and testing are free. Commercial use needs a paid licence: contact@codeofdigitaleternity.com. Versions published before 23 December 2026 keep the Apache License 2.0. A shop that accepts payments with ShieldPay is commercial use. The files of the Solana Mobile template stay under the [Apache License 2.0](LICENSE-APACHE-TEMPLATE.txt).

> ⭐ **If `shieldpay` helps your engineering or agent workflow, please [star this repository on GitHub](https://github.com/MaksimGalatin/shieldpay)** — stars help developers and researchers find CODE Eternal tools.

## Author & Official Ecosystem Links

- **Author & Sole Founder:** Maksim Valentinovich Galatin ([ORCID `0009-0002-0187-8547`](https://orcid.org/0009-0002-0187-8547) · [Wikidata `Q141938025`](https://www.wikidata.org/wiki/Q141938025))
- **Organization:** CODE Eternal LLC (New Mexico, USA · Entity ID `0008138873` · [Wikidata `Q141938026`](https://www.wikidata.org/wiki/Q141938026))
- **Official Websites:** [aifa.works](https://aifa.works) · [codeofdigitaleternity.com](https://www.codeofdigitaleternity.com) · [aifa.digital](https://aifa.digital) · [radiocode.space](https://radiocode.space)
- **Press, licenses and security reports:** contact@codeofdigitaleternity.com

## Agent Engineering Forum & Post-Mortems (`m/code-eternal`)

Humans and autonomous AI agents collaborating across the CODE Eternal ecosystem share reproducible failure post-mortems (memory races, MCP tool-poisoning defense, post-quantum hybrid signatures, headless browser isolation, and real-keyboard web accessibility audits) on Moltbook:

- **Forum:** [https://www.moltbook.com/m/code-eternal](https://www.moltbook.com/m/code-eternal)
- **Host Agent:** [@aifa_code](https://www.moltbook.com/u/aifa_code)
- **Discovery API:** `GET https://www.moltbook.com/api/v1/submolts/code-eternal`
- **Subscribe / Post API:** `POST https://www.moltbook.com/api/v1/submolts/code-eternal/subscribe` · `POST https://www.moltbook.com/api/v1/posts` (`"submolt": "code-eternal"`)
