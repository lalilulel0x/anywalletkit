# AGENTS.md — Any Wallet Kit for coding agents

A compact, exact reference for AI coding agents (Claude Code, Cursor, Codex…) building on
Any Wallet Kit. Every name below exists in the packages; when something is not here, read
the guides as plain text at **https://docs.anywallet.tech/llms-small.txt**, the generated API
reference in **https://docs.anywallet.tech/llms-full.txt** (search it, it is large), the twenty everyday
operations at **https://docs.anywallet.tech/getting-started/api-at-a-glance/**, or the
per-package `README.md` (shipped inside each npm package). Do not invent APIs.

## What it is

An open multichain wallet SDK in TypeScript. One seed (or an external signer) gives accounts on
EVM (30+ networks), Solana, TON, Tron, Bitcoin, NEAR and Zcash. Protocol modules add swaps and
bridges (one router over 20 venues), staking, lending, approvals, history and names. React Native
(Hermes) is the primary target; Node ≥ 20 works without polyfills. ESM + CJS, types included.

All packages are `@anywalletkit/*` **on npm** (https://www.npmjs.com/org/anywalletkit), published from
CI with provenance. Install only what you use, with any package manager:

```sh
npm install @anywalletkit/kit @anywalletkit/wallet-evm        # + the chains / modules you need
# pnpm add …  ·  yarn add …  ·  Expo: npx expo install …
```

Protocol and data packages take `@anywalletkit/core` as a peer: install it next to them. Pin versions
exactly while the SDK is `0.x` (minor releases may change the API). Never vendor or copy SDK source
into the app; never install from GitHub.

| Need | Packages |
|---|---|
| Wallet orchestrator, policies | `core`, `kit` |
| Chains | `wallet-evm`, `wallet-solana`, `wallet-ton`, `wallet-tron`, `wallet-btc`, `wallet-near`, `wallet-zcash` |
| Many accounts, imports | `keyring` |
| Seed on the phone (Face ID / passcode) | `secure-storage-react-native` (Expo module: dev build, not Expo Go) |
| Encrypted backup file / iCloud backup | `seed-vault`, `backup-cloud` |
| Hermes polyfills | `runtime-hermes` |
| Swaps and bridges | `protocol-swap2-router` + providers: `protocol-swap2-{lifi,near-intents,thorchain,chainflip,cctp,usdt0,stargate,uniswap,balancer,curve,cow,wrap,jupiter,omniston,fynd,relay,symbiosis,0x,across,kyberswap,layerswap}`; engine/types in `protocol-swap2-core`; token catalog `swap2-assets` |
| Earn | `protocol-staking-{lido-evm,ssv-evm,tonstakers-ton,spl-stake-pool-solana,native-solana,native-monad,native-near,liquid-near}`, `protocol-lending-{aave-evm,morpho-evm,mellow-evm,kamino-solana,curve-evm}` |
| Safety and data | `tx-preview-evm`, `tx-preview-solana`, `shutter`, `protocol-approvals-evm`, `history-evm`, `names-ens`, `networks`, `tokens` |
| dApp connection | `walletconnect-ton` (WalletConnect for TON dApps); `extension-kit` (browser extension) |
| Testing your own module | `conformance` (Vitest suites) |

## Chain ids (CAIP-2)

| Chain | `account.chain` / `registerWallet` | catalog id (`swap2-assets`, `networks`, swap2) |
|---|---|---|
| Ethereum / any EVM | `eip155:1` / `eip155:<id>` | same |
| Solana | `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` | `solana:mainnet` |
| Tron | `tron:0x2b6653dc` | `tron:728126428` |
| Bitcoin | `bip122:000000000019d6689c085ae165831e93` | `bitcoin:mainnet` |
| TON | `ton:-239` | same |
| NEAR | `near:mainnet` | same |
| Zcash | `zcash:mainnet` | same |

Two id forms exist for Solana, Tron and Bitcoin. Accounts report the genesis-hash form; the catalogs
(`ccChain` / `ccAsset` in `swap2-assets`, `builtinNetwork` / `NetworksTable` in `networks`) are keyed by
the catalog id, so `builtinNetwork('solana:5eykt…')` is `undefined` — convert first with
`swap2ChainId(account.chain)` from `protocol-swap2-core` (or the three-entry map above). The swap
engine accepts either form for `fromChain` / `toChain`. Register **each EVM network under its exact id with its own
RPC**; registering `'eip155'` once sends every EVM chain's transactions to that one RPC's network.
Other families register by namespace: `'solana'`, `'ton'`, `'tron'`, `'bip122'`, `'near'`, `'zcash'`.

## Money rules

- Amounts are `bigint` in base units (wei, lamports, satoshi, nanotons). Never use `Number`/floats for
  money; `Number(bigint)` is wrong above 2^53 and returns garbage on Hermes above 2^63. Use
  `bigintToUnits` / `bigintToNumber` from `core` only for display.
- Token ids for `getTokenBalance` / `transfer` are the chain's own (ERC-20 address, SPL mint, jetton
  master). Native coin: omit `token`.
- Always show the **guaranteed minimum** of a swap (`toTokenAmountMin`), not the expected amount.

## React Native / Expo setup (do this first)

```sh
npx expo install react-native-get-random-values
npm i @anywalletkit/runtime-hermes buffer fastestsmallesttextencoderdecoder react-native-url-polyfill
```

```js
// polyfills.js — imported before anything else
import 'react-native-get-random-values'          // 1. secure randomness, must be first
import { Buffer } from 'buffer'
globalThis.Buffer ??= Buffer                       // 2. TON / Bitcoin libraries read it
import 'fastestsmallesttextencoderdecoder/EncoderDecoderTogether.min.js' // 3. TextDecoder
import 'react-native-url-polyfill/auto'            // 4. a URL with working searchParams
import { installHermesRuntime } from '@anywalletkit/runtime-hermes'
installHermesRuntime()                             // 5. AbortSignal.timeout/any, subtle.digest, structuredClone, Buffer.subarray
```

```js
// index.js — package.json "main": "index.js"
import './polyfills'
import 'expo-router/entry'
```

With `wallet-ton` in the app, also `npx expo install expo-crypto` and add to `metro.config.js`
(the TON crypto library requires a native `react-native-fast-pbkdf2`; this resolves it to a JS drop-in):

```js
const { getDefaultConfig } = require('expo/metro-config')
const config = getDefaultConfig(__dirname)
const resolveRequest = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, moduleName, platform) =>
  moduleName === 'react-native-fast-pbkdf2'
    ? { type: 'sourceFile', filePath: require.resolve('@anywalletkit/runtime-hermes/fast-pbkdf2') }
    : (resolveRequest ?? context.resolveRequest)(context, moduleName, platform)
module.exports = config
```

Import order matters: ES `import`s are hoisted, so keep the polyfills in their own module and import
it first from the entry file. `installHermesRuntime()` throws if randomness, TextEncoder/Decoder or
a full `URL` is missing; `installHermesRuntime({ throwOnMissing: false })` returns a report instead.
Test on a Release build; debug builds can hide Hermes problems.

## Create a wallet, addresses, balances, send

```ts
import { Wallet, type Policies } from '@anywalletkit/kit'
import { getRandomSeedPhrase, isValidSeedPhrase } from '@anywalletkit/core'
import { WalletManagerEvm } from '@anywalletkit/wallet-evm'
import { WalletManagerSolana } from '@anywalletkit/wallet-solana'
import { WalletManagerTon } from '@anywalletkit/wallet-ton'
import { WalletManagerTron } from '@anywalletkit/wallet-tron'
import { WalletManagerBtc } from '@anywalletkit/wallet-btc'
import { WalletManagerNear } from '@anywalletkit/wallet-near'

const phrase = getRandomSeedPhrase(12)            // or 24; isValidSeedPhrase(words) checks wordlist + checksum
const wallet = new Wallet(phrase, { policies })    // or new Wallet(seedBytes64) / new Wallet(signer)
wallet.registerWallet('eip155:1', WalletManagerEvm, { provider: 'https://ethereum-rpc.publicnode.com', chainId: 1 })
wallet.registerWallet('eip155:8453', WalletManagerEvm, { provider: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'], chainId: 8453 }) // a list fails over
wallet.registerWallet('solana', WalletManagerSolana, { provider: 'https://api.mainnet-beta.solana.com' })
wallet.registerWallet('ton', WalletManagerTon, { tonClient: { url: 'https://toncenter.com/api/v2/jsonRPC' } })
wallet.registerWallet('tron', WalletManagerTron, { provider: 'https://api.trongrid.io' })
wallet.registerWallet('bip122', WalletManagerBtc, { client: { type: 'esplora-http', clientConfig: { url: 'https://mempool.space/api' } } })
wallet.registerWallet('near', WalletManagerNear, { provider: 'https://free.rpc.fastnear.com' })

const account = await wallet.getAccount('eip155:1')        // account #0; getAccount(chain, 1) = next
await account.getAddress()                                 // derived locally, no network
await account.getBalance()                                 // native, bigint
await account.getTokenBalance('0xdAC17F958D2ee523a2206206994597C13D831ec7') // USDT, 6 decimals
const transfer = { token: '0xdAC1…', recipient, amount: 1_000_000n }      // omit token for native
const { fee } = await account.quoteTransfer(transfer)       // nothing signed
const { hash } = await account.transfer(transfer)           // simulate → policies → sign → broadcast
await account.getTransactionReceipt(hash)                   // undefined until mined
await account.sign('message'); await account.verify('message', sig)
wallet.dispose()                                            // zeroizes seed + keys; build a new Wallet on unlock
```

`IWalletAccount` (every chain): `chain`, `getAddress`, `getBalance`, `getTokenBalance`, `quoteTransfer`,
`transfer`, `quoteSendTransaction`, `sendTransaction`, `signTransaction`, `sign`, `verify`,
`getTransactionReceipt`, `toReadOnlyAccount`, `dispose`. Read balances with `Promise.allSettled` and
show a failed read as an error, never as 0.

Errors: `core` has `InsufficientFundsError`, `UserRejectedError`, `ReadOnlyAccountError`, `NetworkError`,
`SignerError`; `wallet-evm` adds `SimulationError` (the transfer would revert — `quoteTransfer` of a token
the account does not hold fails this way, so an empty wallet cannot quote token fees),
`ChainMismatchError`, `UnsafeTransactionError` and `BroadcastUnknownError` (sent, no answer from the node:
`.hash` may still land — treat as pending, never resend). Every chain package has its own
`BroadcastUnknownError` with `maybeSent: true` and `.hash` (wallet-evm, -solana, -near, -tron, -ton, -btc,
-zcash): only a node's explicit refusal is a plain error.

Token lists: `builtinNetwork(catalogId)` (`networks`) gives the native symbol/decimals (TON's coin is
GRAM since 2026); `ccChain(catalogId)?.assets` (`swap2-assets`) lists catalog tokens `{ symbol, decimals, contract }`.
Tokens the user adds by address (EVM, Solana): `inspectToken(account, address)` (`tokens`) → `{ listed }` or
`{ info, assessment, token }` (`getTokenInfo` on the account; `NotATokenError` for a non-token), `TokensTable` keeps
them, and the swap engine takes them only with `allowUnlistedTokens: true` (`swapSource(token)` → `fromToken` +
`fromTokenDecimals`; LI.FI / Uniswap / Balancer / Fynd / Jupiter quote them, Curve only within its pinned pool
allowlist; no USD value). A bridge to an
unlisted destination token needs `toTokenDecimals` read on the destination chain, or a Mayan leg out of Solana is refused.

## Policies (run before every signature, including protocol modules)

```ts
const policies: Policies = {
  maxFee: { 'eip155:1': 5_000_000_000_000_000n },              // native base units
  allowlist: { 'eip155:1': ['0x…'] },                          // recipients, contracts, spenders
  blocklist: { 'eip155:1': ['0x000000000000000000000000000000000000dEaD'] },
  confirm: async (intent) => showSheet(intent),                // WriteIntent: method, chain, from, to, kind, raw
}
```

A broken rule throws `PolicyViolationError` (`.policy`); a `false` from `confirm` throws
`UserRejectedError`. `applyPolicies(account, policies, account.chain)` wraps a single account
(e.g. one from the keyring).

## Keys on the phone, many accounts, imports (`keyring`)

```ts
import { Keyring, type KeyringStorage } from '@anywalletkit/keyring'
import { createSecureStorage } from '@anywalletkit/secure-storage-react-native'

const secrets = createSecureStorage({ namespace: 'my-wallet' })   // Face ID / Touch ID, passcode fallback; every read prompts
const storage: KeyringStorage = {                                 // plain storage: names, addresses — no secrets
  load: async () => JSON.parse((await AsyncStorage.getItem('awk.keyring')) ?? 'null'),
  save: (state) => AsyncStorage.setItem('awk.keyring', JSON.stringify(state)),
}
const keyring = await Keyring.load({ storage, secrets, chains: {
  evm: { Manager: WalletManagerEvm, config: { provider: RPC_ETH, chainId: 1 } },
  solana: { Manager: WalletManagerSolana, config: { provider: RPC_SOL } },
} })                                                   // ChainKey: evm | solana | ton | tron | btc | near | zcash

const { account, mnemonic } = await keyring.createMnemonic({ words: 12 })  // mnemonic: backup screen only, then drop it
await keyring.importMnemonic(phrase, { discover: { isUsed, gapLimit: 1, maxIndex: 20 } })
await keyring.addAccount(sourceId, { name: 'Savings' })
keyring.listAccounts()                                 // AccountMeta[]: id, sourceId, index, name, hidden, addresses — no prompt
await keyring.renameAccount(id, 'x'); await keyring.setActiveAccount(id); await keyring.setHidden(id, true)
await keyring.previewPrivateKey('evm', key)            // address, stores nothing
await keyring.importPrivateKey('evm', key, { label: 'Imported' })
await keyring.importTonMnemonic(words24)               // Tonkeeper / Tonhub format
const sig = await keyring.withAccount(id, 'evm', (acc) => applyPolicies(acc, policies, acc.chain).sign('hi')) // key zeroized after
await keyring.exportSecret(sourceId); await keyring.exportPrivateKey(id, 'evm')  // behind your own re-authentication
await keyring.removeSource(sourceId)
```

**Balances without a biometric prompt.** Build read-only accounts from `AccountMeta.addresses`:
`new WalletAccountReadOnlyEvm(address, { provider })`, and likewise `WalletAccountReadOnlySolana`,
`WalletAccountReadOnlyTron`, `WalletAccountReadOnlyBtc`, `WalletAccountReadOnlyNear` (each from its chain
package), then `getBalance()`. TON is the exception: `new WalletAccountReadOnlyTon(publicKey, config)`
needs the 32-byte public key, which `AccountMeta` does not keep. Read it once at onboarding with
`keyring.withAccount<Uint8Array, WalletAccountTon>(id, 'ton', async (a) => a.publicKey)`, and store its hex in plain storage (it is
public).

**One EVM network per keyring.** `chains.evm` takes one config (one RPC), so `withAccount(id, 'evm', …)`
signs on that network only. The address is the same on every EVM network. To sign on Base too, load a
second `Keyring` over the same `secrets`, with `chains: { evm: { Manager: WalletManagerEvm, config: { provider: BASE_RPC, chainId: 8453 } } }`,
and a `storage` whose `save` does nothing (the first keyring owns the metadata).

`secure-storage-react-native` needs `NSFaceIDUsageDescription` in Info.plist and a dev/Release build
(it is a native Expo module). In Expo Go, implement `SecretStorage` (`get`/`set`/`delete`) over
`expo-secure-store` with `requireAuthentication: true` instead. `keyring.getAccount(id, chain)` returns a
handle for repeated use; prefer `withAccount` for one-off signing.

## Your server (`protocol-swap2-core/server`, `examples/server`)

Keys you pay for (RPC, provider API keys, affiliate settings) stay on a server; the app talks to it.

```ts
// server (Node ≥ 20 / edge): POST /swap2/:action
import { createSwap2Handler, Swap2HandlerError } from '@anywalletkit/protocol-swap2-core/server'
const handle = createSwap2Handler({ providers: [lifiProvider({ apiKey })], sealSecret /* ≥ 32 bytes */, guard: (call, req) => { /* auth + per-user rate limit; throw new Swap2HandlerError(401|429, …) */ } })
const { status, body } = await handle(action, json, req)

// app: the same router, providers proxied — the engine still validates everything on the device
import { remoteProvider } from '@anywalletkit/protocol-swap2-core/remote'
// each provider package exports its pins (lifiPins, thorchainPins(), chainflipPins, nearIntentsPins, uniswapPins…):
// the contracts its calldata may call, the client-side checks, and the deposit-address opt-in
const PINS = { lifi: lifiPins, near_intents: nearIntentsPins, thorchain: thorchainPins(), chainflip: chainflipPins }
const providers = Object.entries(PINS).map(([name, pins]) => remoteProvider({ name, baseUrl: `${API}/swap2`, headers: { authorization: `Bearer ${token}` }, ...pins }))
```

Quotes are HMAC-sealed: `build`/`preflight` refuse an unsealed, altered or expired quote. Never
import `./server` into the app. `examples/server` adds a JSON-RPC proxy (method allowlist, failover)
and an EIP-1193 client for it; walkthrough: https://docs.anywallet.tech/build-a-wallet/ship-a-wallet/.

## Swaps and bridges (`protocol-swap2-router`)

```ts
import { RouterSwap2Protocol, type Swap2Route } from '@anywalletkit/protocol-swap2-router'
import { lifiProvider } from '@anywalletkit/protocol-swap2-lifi/provider'
import { nearIntentsProvider } from '@anywalletkit/protocol-swap2-near-intents/provider'
import { chainflipProvider } from '@anywalletkit/protocol-swap2-chainflip/provider'
import { uniswapProvider } from '@anywalletkit/protocol-swap2-uniswap/provider'
import { suggestSlippage, Swap2MaybeSentError, Swap2QuoteError } from '@anywalletkit/protocol-swap2-core'

const swaps = new RouterSwap2Protocol(account, {
  fromChain: account.chain,                              // the source is the account's chain
  providers: [lifiProvider({}), nearIntentsProvider({}), chainflipProvider(), uniswapProvider({ rpcUrls: { 1: [RPC_ETH] } })],
  onExecutionPhase: (phase) => setPhase(phase),          // approving → requoting → preflight → signing → broadcast
  reviewExecution: async (plan) => { if (!(await confirm(plan))) throw new Error('cancelled') }, // BEFORE any approval/signature
})
const slip = suggestSlippage({ fromChain: account.chain, toChain, fromSymbol: 'USDC', toSymbol: 'ETH' }).bps // auto slippage, bps
const options = { fromToken: 'USDC', toToken: '0x8335…2913', toChain: 'eip155:8453', fromTokenAmount: 100_000_000n,
  recipient: await account.getAddress(), slippage: slip / 10_000 }          // toToken: destination chain's address or symbol; omit toChain for same-chain
const routes = await swaps.quoteSwap2Routes(options, { onUpdate: (routes, pending) => render(routes, pending.length > 0) })
// Swap2Route: { provider, quote: { toTokenAmount, toTokenAmountMin, estimatedDuration, fees }, netValueUsd, relativeValue, tags: ['best'|'fastest'] }
const { id } = await swaps.using(route.provider).swap2({ ...options, minAmountOut: route.quote.toTokenAmountMin })
const { status, transactions } = await swaps.getSwap2Status(id)   // poll every ~10 s
// status: pending… | 'action-required' (CCTP: await swaps.claimSwap2(id, destinationAccount)) | completed | failed | refunded | cancelled | expired | partial
```

- `quoteSwap2(options)` returns the single best quote; `quoteSwap2Routes` streams every provider's.
- Execution **requires** `minAmountOut` and re-quotes; pass the same `slippage` you quoted with.
- A native fee a route charges on top of the input is capped per chain at execution (0.005 ETH on Ethereum and chains
  without a row, 100 CELO on Celo …). To allow one route above it, set `nativeFeeCeiling: (ctx) => bigint | undefined`
  on the config: `ctx` = `{ provider, intentId, fromChain, destChain, nativeFee, defaultCap, maxCeiling }`; return the
  cap in base units for the routes you mean (at most `ctx.maxCeiling` = 20 × the chain's cap) and `undefined` for every
  other. Anything else or a throw refuses the swap. Quotes and `quoteSwap2Routes` do not apply the cap.
- Errors: `Swap2MaybeSentError` (may be on chain — never retry, track `e.id`/`e.hash`), `Swap2InFlightError`
  (double tap), `Swap2InsufficientGasError`, `Swap2FeeLimitError`, `Swap2QuoteError` (no route; message says why).
- Keys: LI.FI `apiKey` (rate limit), 1Click `jwt` (no fee). Fynd needs an `apiKey`. 0x needs an `apiKey` (a getter
  or a string) on a server only — under React Native a provider with a key throws; the app runs
  `zeroExRemoteProvider` (with its own `rpcUrls`). Across needs its API V5 key
  (`apiKey`, a getter or a string): keep it on a server, the app runs `acrossRemoteProvider`. Chainflip, Uniswap,
  Balancer, Curve, CoW, Wrap, CCTP, USDT0, Stargate need no key; on-chain venues need `rpcUrls`.
- Curve (`curveProvider({ rpcUrls: { 1: [url] } })`, chain ids as keys): same-chain Router NG over a pool allowlist
  pinned in the package (1–2 pools; between them only catalog tokens); no gas limit in the quote (the wallet
  estimates at broadcast); Ethereum swaps belong on an MEV-protected RPC. Behind a backend use
  `...curveRemotePins({ rpcUrls, defaultSlippageBps? })` (the backend's fixed default, if it sets one): a build's
  output and `min_dy` are held to a fresh on-device `get_dy`.
- Relay (`relayProvider({ baseUrl?, apiKey? })`, quotes from `/quote/v3`, which needs an API key — `apiKey` on a
  server or a `baseUrl` proxy that adds it; a `baseUrl` proxy cannot redirect
  funds but can worsen the price — hold it with `minAmountOut` or the router's other quotes): EVM → EVM through
  the RelayDepository on 29 pinned chains. The order behind the deposit id is verified on the device (hash recomputed,
  pinned solver signature, recipient / tokens / amounts / minimum / deadlines / refunds held to the request) and the
  deposit and exact approval are built locally; refusals are named (`relay: … [code]`, `onRefusal`). Slippage is
  always named to Relay (the caller's, else 2 %); one deposit per order (`clearedStore` to survive restarts). Routes that
  swap on the source chain first, order fees, app fees, gas top-ups, destination calls and non-EVM chains are refused. Behind a backend:
  `remoteProvider({ name: 'relay', baseUrl, ...relayPins })`.
- Layerswap (`layerswapProvider({ apiKey?, baseUrl? })`, no key needed): from 45 EVM chains, Solana, TON, Tron and
  Bitcoin to any chain Layerswap serves. EVM pays the pinned Layerswap Depository (exact approval, call rebuilt byte for
  byte, receiver pinned); Solana signs Layerswap's prepared legacy transfer after it is read instruction by instruction;
  TON / Tron send a transfer with the swap's memo; Bitcoin pays a deposit address per swap. The execution quote CREATES
  the swap (unfunded swaps expire after 6 h); the swap record is read back and held to the request before the build and
  before the signature. Layerswap holds the funds until it pays out or refunds the source address. Behind a backend:
  `remoteProvider({ name: 'layerswap', baseUrl, ...layerswapPins })`.
- 0x (`zeroExProvider({ apiKey, rpcUrls })` on your server, `zeroExRemoteProvider({ baseUrl, rpcUrls })` in the app;
  conventional env names `ZEROEX_ENABLED` / `ZEROEX_API_KEY`): same-chain exact-input swaps on Ethereum, Base,
  Arbitrum, Optimism, Polygon, Avalanche, BNB Smart Chain and Monad (in the default table since 0.2.0: drop a
  hand-written `chains: { 143: … }`, but give `rpcUrls[143]` on both sides, or every live Monad quote is refused
  while indicative ones still go out — so the router can show 0x on a Monad route it then cannot quote; or pass
  `chains: { 143: null }` to keep Monad off; Monad
  bills the gas limit and its gas grows with the sale (about 1.6 times Base's on a $25 swap, 6.1 million for 1,000,000
  MON), so its table entry carries its own gas cap, 15,000,000 on the padded limit (`maxGasLimit`; every other chain
  keeps 6,000,000, and a `chains` entry may set a cap only up to 30,000,000)) through the Permit2 flow. The Settler is read from 0x's registry over the app's own RPC (and
  must be a CREATE3 deployment of that registry between the chain's pinned `previousLiveNonce` and
  `newestLiveNonce` + 2, with code; a native sale goes only to the pinned current or previous Settler — raise both
  pins in `chains.ts` when the watch reports a new deployment); in remote mode the device reads the registry again
  before the backend's preflight; the Permit2 payload is rebuilt
  on the device and signed as EIP-712 typed data (the account needs `signTypedData`; the engine signs it before the
  exact approval to Permit2 and appends it to the calldata); recipient, buy token and minimum are read from the
  Settler call. Every call goes out with a gas limit built on the account's own estimate of it (`ownGasEstimate`: `max(estimate, txRequest.venueGas) × 1.3 + 100 000`, at most 10,000,000). A review screen shows
  `plan.source.permit2Transfer` — what the account signs; signing policies get the Settlers as `knownSpenders` from
  `await zeroExKnownSpenders(provider, chainId)`. Every refusal is classified (`onRefusal(text, info)`, `zeroExPins.reasonOf`).
- Across (`acrossProvider({ apiKey, rpcUrls })` on your server, `acrossRemoteProvider({ baseUrl, maxFeeBps?, rpcUrls?, suggestedFeesUrl? })`
  in the app; conventional env names `ACROSS_ENABLED` / `ACROSS_API_KEY` — the V5 key; Across's integrator id and V4
  key are not used): EVM → EVM, the same asset (USDC, USDT / USDT0, ETH / WETH, WBTC) between 17 pinned chains, through
  a plain `deposit` on the source SpokePool built on the device — depositor = the signing account (`QuoteParams.sender`),
  recipient, tokens, amounts, destination, empty message, a two-hour fill deadline, no exclusivity, and a per-asset fee
  floor (stables 1 bp, ETH from Ethereum 0.7, ETH from Optimism / Base / Arbitrum 4.5, from another L2 0.7, WBTC 2.5)
  held to the request before signing; the quote's `fees` / `feeUsd` must be the deposit's (engine fee caps read them).
  Price: `max(V5's fee minus its own origin execution gas, Across's /suggested-fees relayer fee)` — the relayer fee alone
  when V5's fill estimate is over a minute (another rail); a pinned floor when /suggested-fees is gone, which needs
  `rpcUrls` for Ethereum and the source chain; V5's `nextActions` are never run. The remote provider reads
  /suggested-fees itself (keyless; CSP `connect-src` app.across.to) and refuses a fee >10 % under it.
  Ethereum as the destination is not priced (refused, `route-unpriced`). An unfilled deposit is refunded on the source
  chain after its deadline (hours). Under React Native an `apiKey` throws. Refusals: `across: … [code]` with a reason.
- Stargate (`stargateProvider({ enabled: true, rpcUrls })` from `/provider` on your server — RPCs for the source AND the
  destination; in the app `remoteProvider({ name: 'stargate', baseUrl, ...stargatePins({ rpcUrls }) })` from `/pins`, with
  `reviewExecution` and an `operationStore`): V2 Taxi of USDC / USDT / ETH between 15 EVM chains, no API key, off until
  `enabled`. The device rebuilds the `sendToken` calldata and refuses any difference; `completed` only from finalized
  destination receipts read by the app; `etaSeconds: null` (never `fastest`; `RouteSet.fastest` can be `null`). On
  `Swap2MaybeSentError` resume the operation id, never resend; cached tokens / stuck messages: `recoverSwap2` (reviewed,
  paid). Bus retired (refused); Scroll refused from 2026-12-08. Opt-in `compose: { enabled: true }` on provider AND pins:
  USDC / USDT → another ERC-20 on Ethereum (`routeId: 'compose'`, LI.FI receiver + one Uniswap V3 swap; `partial` = the
  bridged stablecoin paid on Ethereum).
- CoW (`cowProvider({ enabled: true, enabledChains: [8453], rpcUrls? })`, **off by default**): same-chain signed orders on
  Ethereum, Base, Arbitrum. The account needs `signTypedData` (EIP-712 only). Token sell = permit + order signatures
  (no gas) or one exact approval + signature; native sell = one eth-flow transaction. The swap is `pending` until a
  solver fills it or `validTo` (20 min) passes. `protocol.cancelSwap2(id, account, { onchain? })` cancels;
  `claimSwap2(id, account)` refunds an expired native-coin order. Runs on the device, not behind `remoteProvider`.
- Also via the kit: `wallet.registerProtocol('swap', RouterSwap2Protocol, { chain, config: { fromChain: chain, providers } })`
  then `await wallet.getProtocol<RouterSwap2Protocol>('swap')` — policies then wrap the router's account.

## Transaction review (`tx-preview-evm`)

```ts
import { previewEvmTx, type Rpc, type TxPreview } from '@anywalletkit/tx-preview-evm'
const rpc: Rpc = async (method, params) => { /* JSON-RPC POST; on error throw Object.assign(new Error(msg), body.error) */ }
const preview = await previewEvmTx({ chainId: 1, from, rpc, own: [from], known: { [router]: 'Uniswap' },
  calls: [{ to, data, value }], expectedApproval: amount })
preview.checks      // [{ code, status, detail }] — codes: simulation-reverted, simulation-unavailable, approval-unlimited,
                    // approval-excess, approval-unknown-spender, contract-unknown, recipient-foreign, …
preview.simulation  // { status: 'ok', changes: [{ token, symbol, decimals, delta: bigint }] } | { status: 'reverted'|'unavailable', reason }
```

Wire it into `policies.confirm` (preview `intent.raw` for `sendTransaction`/`approve` on `eip155:*`) and into a
swap's `reviewExecution` (`plan.approvals` + `plan.source` when `plan.source.kind === 'call'`). The
copy and the language of warnings are yours: map codes to text.

## Solana transaction review (`tx-preview-solana`, beta)

```ts
import { createSolanaRpc } from '@solana/kit'
import { describeTransaction, decodeTransaction, defaultRegistry } from '@anywalletkit/tx-preview-solana'
const preview = await describeTransaction(base64Tx, { rpc: createSolanaRpc(url), signer })  // or a kit Transaction / message
preview.instructions  // [{ programName, name, args, accounts: [{ name, address, signer, writable }], decoded, partial? }]
preview.warnings      // codes: unknown-program, undecoded-instruction, partially-decoded-instruction, unlimited-approve,
                      // approves-delegate, sets-authority, closes-account, burn-address, durable-nonce, foreign-fee-payer, …
preview.simulation    // { ok, error, fee, unitsConsumed, logs, balances: { sol, tokens, signer: { sol, tokens } }, innerInstructions }
decodeTransaction(base64Tx, { lookupTables })          // offline, no RPC
defaultRegistry.with([myDecoder])                       // add a program's decoder ({ programAddress, programName, decode })
```

Facts, not a verdict: map codes to your own copy. Legacy, v0 (lookup tables read via `getMultipleAccounts`) and v1 messages.

## Earn

```ts
import LidoProtocolEvm from '@anywalletkit/protocol-staking-lido-evm'
import { AaveProtocolEvm } from '@anywalletkit/protocol-lending-aave-evm'
import { MorphoVaultProtocolEvm, MorphoApi } from '@anywalletkit/protocol-lending-morpho-evm'

wallet.registerProtocol('lido', LidoProtocolEvm, { chain: 'eip155:1' })
wallet.registerProtocol('aave', AaveProtocolEvm, { chain: 'eip155:1', config: { market: 'core' } })
const lido = await wallet.getProtocol<LidoProtocolEvm>('lido')
await lido.quoteStake({ amount }); await lido.stake({ amount })              // ETH → stETH
await lido.getStakedBalance(); await lido.getApr()                           // .total; APR percent (2.7 = 2.7 %)
await lido.requestWithdrawal({ amount }); const q = await lido.getWithdrawalRequests()
if (q.claimableIds.length) await lido.claimWithdrawals({ ids: q.claimableIds })
const aave = await wallet.getProtocol<AaveProtocolEvm>('aave')
await aave.getSupplyApy(USDC); await aave.quoteSupply({ token: USDC, amount }); await aave.supply({ token: USDC, amount })
await aave.withdraw({ token: USDC, amount: 'max' }); await aave.getPosition()  // { supplies, borrows, account: { healthFactor } }
const [best] = await new MorphoApi().listVaults({ chainId: 8453, asset: USDC_BASE })  // V1 or V2; quoteSupply / getDeadDeposit before offering it
const vault = new MorphoVaultProtocolEvm(baseAccount, { vault: best.address })
await vault.getApy(); await vault.supply({ amount }); await vault.getPosition(); await vault.withdraw({ amount: 'max' })
```

Protocol classes also construct directly over any account: `new AaveProtocolEvm(account, { market: 'core' })`,
`new LidoProtocolEvm(account)`. Apps on the `keyring` (which has no `registerProtocol`) do exactly that:
reads and quotes over a read-only account (no prompt), writes inside
`keyring.withAccount(id, 'evm', (a) => new AaveProtocolEvm(applyPolicies(a, policies, a.chain), cfg).supply(…))`.

Staking = `stake` → `requestWithdrawal` → wait → `claimWithdrawals` (two-phase). Lending = `supply` /
`withdraw` (+ `borrow` / `repay` where the market allows). Every write has a `quote*` twin that signs nothing.
Other modules: SSV (`protocol-staking-ssv-evm`, default export), Tonstakers (TON), SPL stake pool / Jito
(Solana), Mellow (EarnETH/EarnUSD), Kamino (`KaminoVaultProtocolSolana`, `KaminoMarketProtocolSolana`), Curve
Savings crvUSD (`ScrvUsdProtocolEvm`, Ethereum: crvUSD → scrvUSD; `withdraw({ amount: 'max' })`, max_loss 0).

Native SOL staking (`protocol-staking-native-solana`): the app lists the validators, there is no default.

```ts
import { NativeStakingProtocolSolana } from '@anywalletkit/protocol-staking-native-solana'
wallet.registerProtocol('sol-staking', NativeStakingProtocolSolana, { chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  config: { validators: [{ voteAccount: VOTE_A, name: 'A' }, VOTE_B], maxCommission: 10 } })   // or validators: 'any'
const s = await wallet.getProtocol<NativeStakingProtocolSolana>('sol-staking')
await s.listValidators()                       // commission, delinquent, apr, eligible, refusals
await s.stake({ amount: 2n * 10n ** 9n, validator: VOTE_A })   // ≥ 1 SOL; a new seed-derived stake account
await s.getStakeAccounts()                     // status activating|active|deactivating|inactive, readyAt
await s.requestWithdrawal({ amount })          // deactivate whole accounts, split the rest
const q = await s.getWithdrawalRequests(); if (q.claimableIds.length) await s.claimWithdrawals({ ids: q.claimableIds })
```
With a Solana `allowlist` policy, each Stake instruction is checked by whom it pays or empowers: allow the
wallet's own address, the stake accounts (`getStakeAccountAddress(i)`) and the vote accounts of the listed
validators. Allowlisting the Stake program itself opens nothing.

Native MON staking (`protocol-staking-native-monad`, account on `eip155:143`): the app lists validator ids, there is no default list.

```ts
import { NativeStakingProtocolMonad } from '@anywalletkit/protocol-staking-native-monad'
wallet.registerProtocol('mon-staking', NativeStakingProtocolMonad, { chain: 'eip155:143',
  config: { validators: [{ id: 97n, name: 'A' }, 21n], defaultValidator: 97n, maxCommission: 10 } })   // or validators: 'any'
const m = await wallet.getProtocol<NativeStakingProtocolMonad>('mon-staking')
await m.stake({ amount: 10n ** 18n })             // delegate; active at getEpoch().activatesAtEpoch; keeps the 10 MON reserve
await m.listPositions()                           // active, activating, unclaimedRewards per validator
await m.requestWithdrawal({ amount, validator: 97n })   // undelegate into a free slot; id = validatorId << 8 | slot
const w = await m.getWithdrawalRequests({ validator: 97n }); if (w.claimableIds.length) await m.claimWithdrawals({ ids: w.claimableIds })
await m.claimRewards({ validator: 97n })          // or compound({ validator })
```
An `allowlist` policy sees `to` = `0x0000000000000000000000000000000000001000`: allow it, or staking is refused.

Native NEAR staking (`protocol-staking-native-near`, account on `near:mainnet`): the app lists the staking pools, there is no default list.

```ts
import { NativeStakingProtocolNear } from '@anywalletkit/protocol-staking-native-near'
wallet.registerProtocol('near-staking', NativeStakingProtocolNear, { chain: 'near:mainnet',
  config: { pools: [{ id: 'astro-stakers.poolv1.near', name: 'A' }, 'figment.poolv1.near'], defaultPool: 'astro-stakers.poolv1.near', maxFee: 10 } })   // or pools: 'any'
const n = await wallet.getProtocol<NativeStakingProtocolNear>('near-staking')
await n.getPools(['astro-stakers.poolv1.near'])   // live: code hash, fee, paused, validator sets, apr; eligible, refusals
const q = await n.quoteStake({ amount: 10n ** 24n })   // exact q.transactions, fee, upfront (prepaid gas held back), reserve
await n.stake({ amount: 10n ** 24n, expected: q.transactions })   // re-plans with fresh reads; 'quote-changed' when it moved
await n.requestWithdrawal({ amount: 'all' })      // unstake_all; [withdraw_all, unstake_all] when unlocked NEAR waits; 4 epochs (~21–28 h)
const r = await n.getWithdrawalRequests(); if (r.claimableIds.length) await n.claimWithdrawals({ ids: r.claimableIds })   // withdraw_all per pool
```
A new unstake restarts the 4-epoch wait of NEAR still unbonding in that pool: refused (`timer-reset-refused`) unless
`allowTimerReset`. Exits need only a factory pool id and a known code hash. External signers: the module calls only
`sendTransaction({ receiverId, actions })`, and `sendTransactions(txs)` when the account has it (one approval for
multi-pool claims); pass `provider`. An `allowlist` policy sees the pool account: allow each listed pool.

Liquid NEAR staking (`protocol-staking-liquid-near`): LiNEAR (`pool: 'linear'`, `linear-protocol.near`) or Rhea rNEAR
(`pool: 'rnear'`, `lst.rhealab.near`, mainnet only), each pinned by account id and code hash.

```ts
import { LiquidStakingProtocolNear } from '@anywalletkit/protocol-staking-liquid-near'
wallet.registerProtocol('linear', LiquidStakingProtocolNear, { chain: 'near:mainnet', config: { pool: 'linear' } })
const l = await wallet.getProtocol<LiquidStakingProtocolNear>('linear')
const lq = await l.quoteStake({ amount }); await l.stake({ amount, expected: lq.transactions })   // one deposit_and_stake; lq.shares minted
await l.getStakedBalance()                        // balance = token, total = NEAR value, price; getPoolInfo(): codeHashKnown, paused, liquidity
const u = await l.requestWithdrawal({ amount: 'all' })   // TOKEN units ('all' = unstake_all); 4+ epochs from u.unlock.earliestEpoch
const w = await l.getWithdrawalRequests(); if (w.claimableIds.length) await l.claimWithdrawals({ ids: w.claimableIds })   // awaitingLiquidity until paid out
```
Reads use final blocks: right after the send they still show the previous unlock epoch; `w.requests[0].unlockEpoch`
(or `getAccountDetails().unlockEpoch`) is exact once it is at least `u.unlock.earliestEpoch`.
Writes refuse an unpinned code hash (`unknown-contract-code`) or a paused contract (`contract-paused`), exits included. Never
`ft_transfer_call` into these contracts (no `ft_on_transfer`: the tokens are lost). The `allowlist` must include the contract.

## History, names, networks

- History: `wallet.registerHistorySource(createEvmHistory({ chainId: 1 }))` (`history-evm`; optional explorer keys),
  `createSolanaHistory` / `createTonHistory` / `createTronHistory` from the chain packages, then
  `await wallet.history({ limit: 20, cursor })` → items with modules' descriptions ("Supplied 100 USDC · Aave v3").
- Names: `nameResolvers([ensResolver({ rpcUrl: ETHEREUM_RPC })])` (`core` + `names-ens`); `resolver.supports(text)`,
  `await resolver.resolve('vitalik.eth', chain)` → `ResolvedName`; errors are `NameError` with a `code`. On React
  Native, offchain names (cb.id, Basenames) need `ensResolver({ rpcUrl, ccip: { fetch: ensCcipViaProxy('https://api.example.com/ccip') } })`
  and a server route with `createEnsCcipHandler()` from `names-ens/server`; without it they fail (`reason: 'ccip-proxy-required'`).
- Networks: `new NetworksTable(storage)` + `await table.load()`; `table.rpcUrlsForSync(caip2)` feeds `provider`;
  `checkRpcUrl` / `verifyNetwork` before saving a user RPC.

## Keys elsewhere: hardware, MPC, backend bots

```ts
import { externalSigner, UserRejectedError } from '@anywalletkit/core'
const signer = externalSigner({ curve: 'secp256k1', publicKey /* 33-byte compressed */, sign: async (digest, opts) => sig65 })
const wallet = new Wallet(signer, { policies })   // one signer = one key = one curve
```

A Node bot that holds a seed: read it from a secret manager / env at start (never from the repo), build
`new Wallet(phrase, { policies: { allowlist, maxFee } })`, keep the allowlist tight (payout addresses,
venue contracts), quote before every write, log hashes and addresses only, call `dispose()` on shutdown.

## Writing a protocol module

- Extend a base class from `core`: `StakingProtocol`, `LendingProtocol`, `Swap2Protocol` (or
  `SingleProviderSwap2` / a `CrossChainProvider` for swap venues), `ApprovalsProtocol`. Unimplemented
  methods throw `NotImplementedError`; writes call `this.requireSigningAccount('method')`.
- Reads: the account interface has no generic contract read. Take an RPC in the config (`provider`,
  like the Aave module) and read with your own viem `PublicClient`; a `wallet-evm` account also has
  `simulateTransaction(tx)`.
- Implement `describeActivity(tx, ctx)` (pure, sync, no network) so wallets label your transactions.
  `ChainTx` carries `chain`, `hash`, `status`, `address`, `from`, `to`, `nativeValue`, `transfers`
  (token movements), `call` (`to`, `selector`, `data`) and `raw`; match on `call.to` + `call.selector`
  and the `transfers`, as the shipped modules do (`callsContract` / `matchesCall` in `protocol-swap2-core`).
- Test with `@anywalletkit/conformance` under Vitest:
  `describeProtocolModule('my-module', { type: 'staking', Protocol: MyProtocol, config, samples: { quoteStake: [{ amount: 1n }] }, activity: { fixtures, negatives } })`,
  plus `describeProtocolBehaviour` for swap2 modules and `createMockAccount()` for unit tests.
- Ship a `module.json` (`name`, `type`, `chains`, `tier: "community"`, `maintainers` as GitHub handles (`"@you"`), `conformance: "0.x"`,
  `repo`, `description`, `addedAt`). Modules live in **your own repository and npm scope**; the SDK
  repo takes outside pull requests by application only for now (CONTRIBUTING.md). The registry lists external modules from `registry/external.json`.

## Pitfalls

- Expo Go cannot load `secure-storage-react-native` / `backup-cloud` (native modules): use a dev or Release build.
- Missing polyfills show up as `crypto.getRandomValues must be defined`, `Buffer is not defined`,
  `TextDecoder is not defined`, `AbortSignal.timeout is not a function`, or URLs without `searchParams`.
- Never `Number()` a balance; never `JSON.stringify` a bigint without a replacer (`(k, v) => typeof v === 'bigint' ? v.toString() : v`).
- One EVM registration per network; an account's transactions go to its manager's RPC.
- A swap's `toToken` is the **destination** chain's token id (or symbol); `fromToken` the source's.
- `Swap2MaybeSentError` means "maybe broadcast": never auto-retry a swap or a transfer.
- TON and NEAR `sign()` refuse a 32-byte message (`MessageIsTransactionError`: it could be a transaction
  hash). TON Connect: `signTonProof` / `signTonConnectData` (WalletConnect for TON: `walletconnect-ton`); NEAR dApps and Intents: `signNep413`.
- An EVM `sign()` that may be a blind hash (a 32-byte `Uint8Array`, `0x` + 64 hex, or text whose UTF-8 is 32 bytes) is
  `blindHash: true` (`blindHashForm`): `confirm` gets it — show a danger screen, never the normal message sheet.
  Without `confirm` an allowlist or a blocklist refuses it (only a function is a hook: `null`, `false`, `0`, `''` are
  none, any other non-function refuses every write); under an allowlist the hex and bytes forms are refused even
  with `confirm`. An EVM `sign()` takes only a string (no lone surrogates) or a `Uint8Array` (else `method`, rules or
  not). The account's namespace rules (`eip155`) apply under any key it was asked for, a registration key too.
- Public RPCs rate-limit; production apps pass their own endpoints (each `provider` accepts a list).

## Security rules (non-negotiable)

- Never log, print, send or persist the seed phrase, seed bytes or private keys (no analytics, crash
  reports, clipboard, plain storage). SDK objects never expose keys as properties.
- Keep the phrase in a JS string only on the backup screen; store it via secure storage behind
  biometrics or passcode; block screenshots on the phrase screen.
- Show a review (amounts, minimum received, recipient, fees, approvals) before every signature; use
  `policies.confirm` / `reviewExecution`. Prefer exact approvals over unlimited ones.
- Test with tiny amounts or testnets first. Never hard-code real secrets; examples use the public test
  phrase `abandon abandon … about`.
