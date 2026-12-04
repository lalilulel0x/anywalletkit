# @anywalletkit/protocol-swap2-router

## 0.9.1

### Patch Changes

- Updated dependencies [27f804e]
- Updated dependencies [27f804e]
  - @anywalletkit/core@0.10.0
  - @anywalletkit/protocol-swap2-core@0.19.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.9.0

### Minor Changes

- 94fdfb0: One block per comparison round. `QuoteParams.blockNumber` (a decimal block of the source chain; `validBlockNumber`, `blockTagOf`): the app reads `eth_blockNumber` once per chain per round and hands it to every provider. A provider that prices on chain and honours it (`CrossChainProvider.honorsBlockNumber`) reads every price of the quote at that block and names it (`Quote.blockNumber`); providers that price from an API ignore it. Unset, nothing changes: "latest", every request as before.
  
  - `quoteRejection` / `validQuote` refuse a quote naming a block other than the request's (`policy_refused`) and a malformed one (`upstream_unavailable`); a request whose `blockNumber` is not a decimal block number is the caller's error.
  - The swap2 server takes `params.blockNumber` (digits only, no leading zero, at most a uint64; anything else is a 400 before the provider is asked) and seals `Quote.blockNumber` with the rest of the quote. `remoteProvider` forwards it and declares `honorsBlockNumber` only with `honorsBlockNumber: true`.
  - `nodeLacksBlock(error)` / `blockLackedInBody(text)`: the texts nodes answer a block they do not have yet or no longer keep with (read live on the Uniswap, Curve and Balancer chains, 2026-11-28), for the providers that pin — they refuse as `stale_node` naming the block, never answer from "latest". Never an execution error (code 3, -32015, a revert's text), whatever its reason string says.
  - Router: `getQuotes` / `getBestQuote` pass the field to every provider unchanged (candidates, a `routeId` request, an `only()` re-quote), and never pick a block; the provider snapshot carries `honorsBlockNumber`; a `blockNumber` that is not a decimal block number refuses the round before any provider is asked. `RouterSwap2Protocol.quoteSwap2Routes(options, {blockNumber})` takes it for a picker, and `Swap2Route.blockNumber` names the routes priced at it.
  
  Deployment checks, simulations and the account's own gas estimate of the call (`ownGasEstimate`) stay at "latest" whatever the field says; a `Quote.gasEstimate` a venue's quoter returns is of the block. Pass it in the comparison round, not on the execution quote.
- dce6a13: `evmSourceGas({..., useGasEstimate: true})` counts `Quote.gasEstimate` (the gas the source transaction is expected to use) when a quote has a usable one, clamped to [21,000, 3,000,000], instead of `txRequest.gasLimit` (capped) or the calldata / deposit-address defaults; `swapGasUnits(quote, params, {useGasEstimate})` likewise. Off by default: without the option the router ranks exactly as 0.8 did. Gasless quotes still count 0, and the ERC-20 approval (+50k unless the sender's allowance already covers the amount) is still added separately. With it, a venue whose limit carries headroom (Fynd: estimate × 1.3 + 80 000) is no longer charged for the headroom, and a quote without a transaction that states its gas (a dry KyberSwap quote, a 0x price) is charged that figure instead of a plain transfer. Venue figures are passed on as stated: 0x's and KyberSwap's run about a third above the gas used (protocol-swap2-core README, "Gas"). It does not settle a race smaller than the gas: the 2026-11-27 Ethereum Fynd 294.50 / CoW 294.49 case is a tie to a hundredth of a cent on Fynd's own estimate at that evening's gas price, and a CoW win on the gas the comparable recorded route used (README).
  
  - RouteSet quotes, `getBestQuote` / `RoutedQuote`, remote stubs and `onUpdate` snapshots carry the two fields unchanged; `Swap2Route` gains `gasEstimate?` and `gasEstimateSource?` next to `gasUsd`. A quote with a broken estimate sits out with the rule named in `lastRefusals`.
  - `allowanceReuse` and `revokeUnspentApproval` (protocol-swap2-core) are accepted on the router's engine config, survive `using(provider, routeId)`, and `swap2(options, {...})` overrides them for one call. The provider snapshot carries `exactAllowanceOnly`, so a provider that declares it (KyberSwap's generic-build routers) is held to the defaults through the router too.
  - `evmSourceGas`'s RPC fetch uses core's `timeoutSignal` / `anySignal` instead of `AbortSignal.timeout` / `AbortSignal.any` (Hermes).

### Patch Changes

- Updated dependencies [94fdfb0]
- Updated dependencies [dce6a13]
  - @anywalletkit/protocol-swap2-core@0.18.0

## 0.8.0

### Minor Changes

- 6020956: The router can rank routes net of the source gas (SDK-291). New option `sourceGasUsd` (also on `RouterSwap2Protocol`): the gas a quote's source transaction costs the user in USD, asked once per quote as it arrives and subtracted from its `valueUsd`. `evmSourceGas({prices, rpcUrl})` builds it for EVM sources from the quote (the venue's `txRequest.gasLimit` capped at 3M or 250k, a transfer for a deposit-address route, nothing for a gasless one, plus an ERC-20 approval unless the sender's allowance covers it) at the chain's `eth_gasPrice`. Gas comes off every quote of an auction or none: a quote whose estimate fails or takes over 3 s leaves the auction without gas, as before. `RankedQuote.gasUsd` / `Swap2Route.gasUsd` say what was subtracted. Without `sourceGasUsd` nothing changes.
  
  `Quote.gasless` (protocol-swap2-core): the user signs the source leg and a third party sends it and pays its gas. The swap2 server seals it. Omniston sets it on EVM → TON orders, with the order protocol as `providerData.approvalAddress`.

### Patch Changes

- ffe1564: Orders that rest before they settle (CoW Protocol), checked at the engine's own gate.
  
  - **A GPv2 typed order is bound to the swap before anything is approved or signed** (`assertGpv2Order`): the GPv2Settlement domain on the source chain, the canonical `Order` type and nothing else, sell token, buy token, receiver, the exact input, a minimum at or above the quoted one, zero signed fee, a sell order with no partial fill and plain ERC-20 balances, an expiry within three hours, and the GPv2 vault relayer as the only spender. An account without `signTypedData` is refused before any approval is sent.
  - **Permit instead of an approval**: a build may offer `permit` (EIP-2612 typed data) and `approvalAmount`. The engine signs the permit only for this account, the source token, the vault relayer, the exact amount and the order's own expiry (`assertGpv2Permit`), hands the signature to the provider's new `applyPermit`, and accepts the returned order only if nothing but `appData` changed. Both fields are refused on anything that is not a GPv2 order; `approvalAmount` must be a finite amount covering the input.
  - **`cancelSwap2(id, account, { onchain? })`** with provider hooks `buildCancel`, `registerCancel`, `cancelTargets`: a typed cancellation is signed only for this account's own order UIDs (`assertGpv2Cancellation`); an on-chain cancel is plain calldata with no value to a contract the provider declared, never a transfer or an approval.
  - `registerSignedOrder` may return `{ intentId }` — the id the placed order is tracked by.
  - Router: the dispatch snapshot carries `applyPermit`, `buildCancel`, `registerCancel` and `cancelTargets`, so a routed order keeps its permit and cancel steps.
- Updated dependencies [6020956]
- Updated dependencies [ffe1564]
  - @anywalletkit/protocol-swap2-core@0.17.0

## 0.7.2

### Patch Changes

- Updated dependencies [ef9b9d7]
  - @anywalletkit/protocol-swap2-core@0.16.0

## 0.7.1

### Patch Changes

- Updated dependencies [90eebd0]
  - @anywalletkit/protocol-swap2-core@0.15.1

## 0.7.0

### Minor Changes

- a096145: Allow `etaSeconds: null` for routes without a defensible delivery estimate. Preserve
  it through remote quote sealing, execution reviews and extension views. The router
  does not award a speed bonus or fastest tag to an unknown ETA; `RouteSet.fastest`
  is nullable and fastest preference falls back to best when every ETA is unknown.
  
  Run the remote provider's client-side build validator again after backend preflight,
  so approvals or review delays cannot bypass fresh client checks before signing.
- 0d51c25: Add opt-in durable swap operation journals with application-owned atomic storage,
  write-ahead markers around signatures/broadcasts, and read-only reconciliation.
  Ambiguous sends and post-send storage failures cannot authorize automatic retries.
  
  Add separately reviewed, value-bounded EVM recovery with client-side contract pins,
  current on-chain calldata validation and independent recovery transaction tracking.
  Keep existing `awk1` status IDs and zero-value claims compatible.
- fb01615: Support multiple display routes per provider through optional `getQuotes`, stable
  `routeId` selectors, and `using(provider, routeId)`. Validate and rank candidates
  independently while preserving the selected provider, path and caller floor when
  refreshing an expired quote after approval.
  
  Add opt-in remote `/quotes` support (`multiQuotes: true`) with per-candidate validation,
  client checks and sealed route identity. Existing single-quote providers and `awk1`
  tracking IDs remain compatible.

### Patch Changes

- Updated dependencies [a096145]
- Updated dependencies [eba96eb]
- Updated dependencies [0d51c25]
- Updated dependencies [fb01615]
  - @anywalletkit/protocol-swap2-core@0.15.0
  - @anywalletkit/core@0.9.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.6.2

### Patch Changes

- Updated dependencies [3bf525f]
- Updated dependencies [b7cf66d]
  - @anywalletkit/protocol-swap2-core@0.14.0

## 0.6.1

### Patch Changes

- abbc70e: The router's dispatch snapshot keeps a provider's `ownGasEstimate` (new in protocol-swap2-core): without it the engine would broadcast a 0x native sale with the venue's quoted gas limit instead of the account's own estimate of the exact call.
- Updated dependencies [e495f43]
  - @anywalletkit/protocol-swap2-core@0.13.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.6.0

### Minor Changes

- fb6ca70: `CrossChainRouter.lastRefusals` and `RouteSet.refusals`: the refusals of `lastRejections` (texts unchanged), one per
  venue, each with its `reason` when the venue classified it, and `refusalsFor(params)` / `rejectionsFor(params)` for
  one auction (keyed by the params object), so `RouterSwap2Protocol`'s "no route available" carries its own call's
  `refusals` and `reason` even when quotes overlap. The router classifies its own: a quote `validQuote` refuses by
  `quoteRejection` (under the floor `price_check_failed`, expired `quote_expired`, malformed `upstream_unavailable`), a
  remote route to an address the app did not pin (`policy_refused`), a venue slower than the auction
  (`upstream_unavailable`), a bare null (`no_route`); with nobody to ask, the disabled venues that serve the route
  (`policy_refused` each) or one `unsupported_pair` entry. A venue's `onRefusal` info is normalized and filed under its
  own slot, and `onRefusal` hears it as its second argument.

### Patch Changes

- Updated dependencies [fb6ca70]
  - @anywalletkit/protocol-swap2-core@0.12.0

## 0.5.5

### Patch Changes

- 347c6f3: `usdValue` and `quoteValues` net out the native fee a price-only quote declares. A quote with a transaction declares a bridge's native fee on top of the input as `txRequest.nativeFee`, read as before; a quote without a transaction (a dry LI.FI quote priced for a placeholder sender or recipient, which keeps only its price) now declares it as `providerData.nativeFee`, read only when there is no `txRequest`. Until now such a quote was valued on its gross output, so in a dry auction without the sender a LI.FI route with a bridge fee could be tagged best over a cheaper one (live, 2026-11-13: Base USDC → Arbitrum USDC through Stargate V2 was worth $99.19 instead of $97.26 at ETH $3000). A `providerData.nativeFee` that is not a base-unit integer leaves the quote unpriced (`usdValue` returns null, so the auction compares guaranteed outputs; `quoteValues` gives `valueUsdOut: null`). Quotes with a transaction are valued exactly as before; a `providerData.nativeFee` next to a `txRequest` is not read.
- 226f9ba: `RouterSwap2Protocol` keeps a frozen copy of its config, as the engine does. `using(provider)` — the protocol for the
  route the user picked — is built from that copy, so it executes with the `nativeFeeCeiling`, `reviewExecution` and
  other engine options the router was created with, even if the app changes its config object afterwards; a later
  change to `prefer` no longer reaches the router either. No API change.
- Updated dependencies [b1ac0e3]
  - @anywalletkit/protocol-swap2-core@0.11.0

## 0.5.4

### Patch Changes

- Updated dependencies [6d6e801]
- Updated dependencies [ff6582a]
  - @anywalletkit/swap2-assets@0.3.0
  - @anywalletkit/protocol-swap2-core@0.10.3

## 0.5.3

### Patch Changes

- Updated dependencies [10e06dc]
  - @anywalletkit/swap2-assets@0.2.3
  - @anywalletkit/protocol-swap2-core@0.10.2

## 0.5.2

### Patch Changes

- @anywalletkit/protocol-swap2-core@0.10.1
  - @anywalletkit/swap2-assets@0.2.2

## 0.5.1

### Patch Changes

- Updated dependencies [3b81a37]
- Updated dependencies [b16f9b1]
- Updated dependencies [0919427]
- Updated dependencies [ac56c9b]
- Updated dependencies [21f2b25]
- Updated dependencies [ccea432]
- Updated dependencies [d1e517a]
- Updated dependencies [57a68aa]
- Updated dependencies [5b3e194]
  - @anywalletkit/protocol-swap2-core@0.10.0
  - @anywalletkit/core@0.8.0
  - @anywalletkit/swap2-assets@0.2.2

## 0.5.0

### Minor Changes

- 9e27fc6: A remote stub's EVM calldata on a pinned contract needs the app's own check of the call (scan 2026-10-30, F3). A pinned contract executes whatever its arguments say — a CCTP burn's `mintRecipient`, an OFT send's `to`, a Diamond call's receiver — so the pin alone did not bind the call to the request. `remoteProvider` now marks a stub given `verifyQuote` with `verifiesQuotes` (as `verifyBuild` sets `verifiesBuilds`), the router keeps the marker in its snapshot, `remotePinRefusal` drops a remote EVM calldata quote from a stub with neither, and the engine refuses such a build before any approval.
  
  **Breaking:** a remote stub with hand-made `callTargets` and no `verifyQuote` / `verifyBuild` gets no EVM calldata route. Every shipped EVM pins export carries a check (`lifiPins`, `cctpPins`, `usdt0Pins`, `wrapPins`, `uniswapPins`, `balancerPins`, `fyndPins`, `chainflipPins`, `thorchainPins()`); Omniston keeps its app-supplied `verifyBuild: omnistonVerifyBuild(...)`, which satisfies the rule. Upgrade notes: https://docs.anywallet.tech/getting-started/upgrading/.

### Patch Changes

- Updated dependencies [9e27fc6]
  - @anywalletkit/protocol-swap2-core@0.9.0

## 0.4.0

### Minor Changes

- 88a4582: A remote stub's deposit-address and plain-value routes need the app's opt-in (scan 2026-10-28, F9). The pins applied only to builds with calldata, so a pinned calldata stub (LI.FI, CCTP, Uniswap, Balancer, wrap, USDT0, Chainflip) could answer with `depositAddress` = the backend's address, or a plain value send, and the engine paid it.
  
  - **Core / router:** `remoteProvider({depositAddressRoutes: true})` (also a `RemotePins` field) opens a stub to routes that pay an address its backend names. Without it, the engine refuses such a build and `remotePinRefusal` drops such a quote in the router and the single-provider path, on every chain. The router keeps the flag in its snapshot.
  - **NEAR Intents:** new `nearIntentsPins` — no call targets, no spenders, `depositAddressRoutes: true` (1Click deposit addresses are minted per quote).
  - **THORChain:** `thorchainPins()` set `depositAddressRoutes`: the Tron vault is the one `verifyBuild` confirms with two THORNodes.
  - **Chainflip:** `chainflipPins` set `depositAddressRoutes` and carry `verifyQuote: chainflipVerifyQuote`, the provider's own decode on the device: an EVM vault call on the pinned Vault, or a Tron send to the pinned Tron Vault whose note names the app's destination, refund address and a minimum price that guarantees the quoted minimum, with no DCA, boost, broker fee or affiliates; and `verifyBuild` requires the Tron note to go as hex bytes.
  
  **Breaking:** a remote stub without `depositAddressRoutes` gets no deposit-address or plain-value route — spread `...nearIntentsPins` into your NEAR Intents stub (THORChain's and Chainflip's pins already carry it); a remote Chainflip quote that fails `chainflipVerifyQuote` is refused. Upgrade notes: https://docs.anywallet.tech/getting-started/upgrading/.

### Patch Changes

- Updated dependencies [834c24d]
- Updated dependencies [88a4582]
- Updated dependencies [12fc609]
  - @anywalletkit/core@0.7.0
  - @anywalletkit/protocol-swap2-core@0.8.0
  - @anywalletkit/swap2-assets@0.2.2

## 0.3.0

### Minor Changes

- 418fea1: A remote provider's addresses come from the app, never from its backend. `remoteProvider` takes `callTargets(chain)` / `spenders(chain)` — the provider package's pins, spread in: `lifiPins`, `fyndPins`, `uniswapPins`, `chainflipPins`, `cctpPins` (with its `claimTargets`), `usdt0Pins`, `balancerPins`, `wrapPins` — and an optional `verifyQuote(params, quote)` that runs the provider's own check on the client (`fyndPins` carries `fyndVerifyQuote`: `checkFyndTransaction` against the app's request). The stub is marked `remote: true`; the engine then lets its EVM routes call only pinned targets and approve only pinned spenders. **Fail closed: a remote stub without pins gets no EVM calldata route or approval** — the router and the single-provider path drop such a quote with the reason (`remotePinRefusal`), deposit-address routes need no pins. Wire the pins in every app that proxies providers through `createSwap2Handler`.
  
  For every provider, a token call in a swap's calldata must move the source token, at most the swap amount, to this account, the deposit address of a deposit-address route, or the declared spender (for a remote stub: the pins); `setApprovalForAll` and Permit2 `approve` are never a swap's main call, and `transferFrom` is refused. Before, `{to: USDC, data: approve(attacker, MAX), approvalAddress: attacker}` from a backend, or `cbBTC.transfer(attacker, all)` with `depositAddress = attacker`, passed because the allowlist was the response's own addresses. The router's provider snapshot now keeps the remote marker and the pins (dropped there, execution through the router took a remote stub for a local provider).
  
  **Breaking:** a `remoteProvider` without `callTargets` / `spenders` gets no calldata route on EVM — spread the provider's pins (`lifiPins`, `fyndPins`, …); swap calldata may only move the source token, by at most the input; an operator or Permit2 approval or a `transferFrom` as the swap call is refused. Upgrade notes: https://docs.anywallet.tech/getting-started/upgrading/.
- a4ceb50: A TON cell-body deposit (`bodyBoc`) is bound to the swap on the client instead of being sent as the build said. The message may attach the input plus at most `tonGasCeiling` nanoTON of gas (new engine option, default 1 TON; live Omniston swaps attach 0.1–0.7) — a jetton source the ceiling alone. A jetton source's body must be a TEP-74 transfer of exactly the input, from this account's own jetton wallet (the account's `getJettonWalletAddress`; an account without it cannot execute such a swap), with the excess returning to this account. The decoded body reaches `reviewExecution` (`cellBodyDecoded`, next to `cellBody: true`). **A remote stub's cell body is refused unless the app gave it `verifyBuild`**, and a remote native-source body must go to a pinned `callTargets` address when the app pins any. Before, `{to: attacker, value: <whole balance>, bodyBoc}` or a transfer of the whole jetton balance to the attacker from the user's own jetton wallet went to the account untouched. `verifyBuild` now also receives the request the quote answered, and may be async; the router keeps a stub's `verifiesBuilds` flag. `tonRawAddress` (friendly/raw TON address comparison without @ton/core) is exported.
  
  Omniston: `omnistonVerifyBuild({validateTonSwapTarget, validateTonSwapLeg, integratorAddress})` is the app's check of a remote TON swap build — `checkTonSwapPayload` against the app's own request plus the app's DEX validators; swap quotes carry `providerData.routeSteps` for it. A TON → EVM escrow body cannot be checked on the client and is refused by the helper.
  
  **Breaking:** a jetton-source TON swap needs a signer with `getJettonWalletAddress`; a TON transaction carrying more than the input plus `tonGasCeiling` (1 TON) is refused; a remote cell body needs `verifyBuild`. Upgrade notes: https://docs.anywallet.tech/getting-started/upgrading/.

### Patch Changes

- Updated dependencies [c59c8cc]
- Updated dependencies [f1a46e4]
- Updated dependencies [418fea1]
- Updated dependencies [28c7d3a]
- Updated dependencies [a4ceb50]
- Updated dependencies [0e43992]
  - @anywalletkit/protocol-swap2-core@0.7.0
  - @anywalletkit/swap2-assets@0.2.2

## 0.2.8

### Patch Changes

- b1350b4: Every type a public signature uses is exported, so the API reference documents it and apps can name it: the provider config types (`LifiSwap2Config`, `BalancerSwap2Config`, `NearIntentsSwap2Config`, `FyndSwap2Config`, …), the explorer client options in history-evm (`EtherscanClientOptions`, `AlchemyClientOptions`, `BlockscoutClientOptions`), `Swap2ExecutionPhase`, the Omniston client shapes, and the row / view types the chain packages already expose through their methods. Type-only additions, plus the account-meta role constants of native SOL staking (`READONLY`, `WRITABLE`, …). Renames on export: Aave and Morpho activity `Action` → `AaveActivityAction` / `MorphoActivityAction`; conformance `ProtocolCtor` / `WriteProtocolCtor`; history-evm `RawRow`.
- eb14cb5: npm metadata: every package has a description and the `anywalletkit` keyword. The LI.FI, NEAR Intents, Omniston and THORChain packages had an empty description, so npm showed the README badge markdown in its place, and 24 packages were missing from a `keywords:anywalletkit` search. `pnpm pack:check` now refuses a package without either.
- Updated dependencies [b1350b4]
- Updated dependencies [eb14cb5]
  - @anywalletkit/protocol-swap2-core@0.6.1
  - @anywalletkit/core@0.6.1
  - @anywalletkit/swap2-assets@0.2.2

## 0.2.7

### Patch Changes

- 398129f: Node 20 is no longer supported: `engines.node` is now `>=22`. Node 20 reached end of life in April 2026 and gets no security fixes, including the October 2026 release (Brotli decoder, `dns.resolve`, TLS hostname checks; fixed in 22.23.4, 24.22.1 and 26.12.1). CI tests on Node 22 and 24 and refuses to run on an unpatched Node.
- b55aa5d: `claimSwap2` now calls only a contract the provider declares for the destination chain (new `CrossChainProvider.claimTargets(chain)`; CCTP: its MessageTransmitter), and refuses claim calldata that moves the account's tokens or grants an allowance. A provider with a claim step must declare its targets; a remote provider stub takes them from the app (`remoteProvider({ claimTargets })`, e.g. `cctpClaimTargets` from `@anywalletkit/protocol-swap2-cctp`), never from the server. The router passes them through.
- Updated dependencies [f743c06]
- Updated dependencies [f743c06]
- Updated dependencies [d82e140]
- Updated dependencies [d82e140]
- Updated dependencies [f743c06]
- Updated dependencies [398129f]
- Updated dependencies [b55aa5d]
- Updated dependencies [b55aa5d]
- Updated dependencies [b55aa5d]
- Updated dependencies [b55aa5d]
- Updated dependencies [b55aa5d]
  - @anywalletkit/core@0.6.0
  - @anywalletkit/protocol-swap2-core@0.6.0
  - @anywalletkit/swap2-assets@0.2.1

## 0.2.6

### Patch Changes

- 0d0e46e: Swaps of tokens the catalog does not list (a user's own tokens, named by EVM contract or Solana mint), opt-in with `allowUnlistedTokens: true` on the engine and on `createSwap2Handler`; off by default, nothing changes without it. The engine reads the source token's decimals with the account's `getTokenInfo` (cached; a disagreeing `fromTokenDecimals` is refused) and sends them as `QuoteParams.sourceDecimals`; approvals go to the named token for the exact amount and the quoted spender, with the same value binding as catalog tokens. LI.FI, Uniswap, Balancer and Fynd resolve the source with the new `sourceAssetOf(params)`; providers with their own asset lists keep refusing. `swap2-assets` adds `isTokenAddress`, `unlistedAsset`, `isUnlisted`, `resolveAsset` (catalog first, always) and `catalogChainId`.
- Updated dependencies [6dde4e4]
- Updated dependencies [b08c01a]
- Updated dependencies [e9cc028]
- Updated dependencies [a354990]
- Updated dependencies [0d0e46e]
  - @anywalletkit/swap2-assets@0.2.0
  - @anywalletkit/core@0.5.0
  - @anywalletkit/protocol-swap2-core@0.5.0

## 0.2.5

### Patch Changes

- Updated dependencies [8aa911d]
- Updated dependencies [8aa911d]
- Updated dependencies [8aa911d]
  - @anywalletkit/core@0.4.1
  - @anywalletkit/protocol-swap2-core@0.4.1
  - @anywalletkit/swap2-assets@0.1.5

## 0.2.4

### Patch Changes

- 07db4c1: Audit 2026-10-25, findings 16 and 17.
  
  - **Number() on bigints.** A real ESLint now runs on every package (`pnpm lint`, in CI): typescript-eslint's `no-floating-promises`, `await-thenable`, `no-misused-promises`, and a local `no-number-bigint` rule (`Number(x)` of a bigint is lossy above 2^53 and garbage on Hermes above 2^63). Its 92 findings are fixed: values that come from outside are range-checked as bigints before they become numbers (a typed-data or transaction `chainId`, token `decimals` in tx-preview, ABI string lengths, protobuf field numbers in Tron, an RPC nonce in extension-kit, the Permit2 lockdown count in kit's policies, Mellow's asset count); sort comparators compare bigints exactly; panic codes print the bigint; display values go through `bigintToNumber`. A `chainId` that is not a safe integer is now refused by wallet-evm before signing (`UnsafeTransactionError`), and `describeTransaction` reports it as a chain mismatch.
  - **engines.** Every package declares `"engines": { "node": ">=20" }`.
  - **Peers.** `expo-modules-core` in `backup-cloud` and `secure-storage-react-native` is `^58.0.0` (Expo SDK 58, the version the native modules are tested on) instead of `*`.
- Updated dependencies [07db4c1]
- Updated dependencies [80d6451]
- Updated dependencies [a9a5e0a]
- Updated dependencies [80d6451]
- Updated dependencies [80d6451]
- Updated dependencies [c4dc4d6]
- Updated dependencies [ed99146]
  - @anywalletkit/core@0.4.0
  - @anywalletkit/protocol-swap2-core@0.4.0
  - @anywalletkit/swap2-assets@0.1.5

## 0.2.3

### Patch Changes

- 2975c93: README: an npm badge and an Install section (npm / pnpm / yarn, the peers to add, a link to the package on npm and to the release workflow that publishes it with provenance).
- Updated dependencies [2975c93]
  - @anywalletkit/core@0.3.2
  - @anywalletkit/protocol-swap2-core@0.3.2
  - @anywalletkit/swap2-assets@0.1.4

## 0.2.2

### Patch Changes

- 65c3bca: First release through npm trusted publishing: published from the release workflow over GitHub OIDC, with no npm token anywhere. No code change in this package beyond what its other changesets list.
- Updated dependencies [6b164bd]
- Updated dependencies [65c3bca]
  - @anywalletkit/protocol-swap2-core@0.3.1
  - @anywalletkit/core@0.3.1
  - @anywalletkit/swap2-assets@0.1.3

## 0.2.1

### Patch Changes

- e4083a3: npm metadata for the first public release: repository (with the package directory), homepage, bugs and publishConfig { access: public, provenance: true }; LICENSE inside every package; READMEs for core, conformance, protocol-swap2-core, swap2-assets and tx-preview-evm; descriptions for protocol-swap2-core and swap2-assets.
- Updated dependencies [4b6d97f]
- Updated dependencies [e4083a3]
- Updated dependencies [0d68fda]
- Updated dependencies [6568e08]
- Updated dependencies [06cecff]
- Updated dependencies [24b888a]
- Updated dependencies [bdc77c2]
- Updated dependencies [4fcb9b6]
- Updated dependencies [d08e37e]
  - @anywalletkit/core@0.3.0
  - @anywalletkit/protocol-swap2-core@0.3.0
  - @anywalletkit/swap2-assets@0.1.2

## 0.2.0

### Minor Changes

- 7f5d0fe: Value information on quotes (owner decision 2026-10-16: inform, never block). `quoteValues(prices, params, quotes)` in swap2-router gives every quote its USD in / out, loss %, the venue's price impact and the better alternative inside the set; the Uniswap provider measures its pool's price impact with a 1/1000 probe on the chosen route and reports it as `providerData.priceImpactBps`. The Oct 16 funded run lost ~$33 on two Uniswap legs that nothing compared against the other venues.

### Patch Changes

- bd4ea91: `bigintToNumber` / `bigintToUnits` in core: BigInt → Number that stays correct on engines whose multi-limb conversion is broken (Hermes on Linux x64 returns 3·2^64 for `Number(2n ** 64n)`). Aave rates and health factors, Morpho utilization / health / LTV / fees and the router's quote USD values now convert through it.
- Updated dependencies [bd4ea91]
- Updated dependencies [386615c]
- Updated dependencies [82464d8]
- Updated dependencies [412164a]
- Updated dependencies [f427dec]
- Updated dependencies [7004ecf]
- Updated dependencies [e0edbf6]
- Updated dependencies [29af9d6]
  - @anywalletkit/core@0.2.0
  - @anywalletkit/protocol-swap2-core@0.2.0
  - @anywalletkit/swap2-assets@0.1.1

## 0.1.0

### Minor Changes

- First versioned release of the SDK: every package leaves 0.0.1 / its earlier 0.1.x. From here on versions move only through changesets, and every vendored build carries the commit it was built from (`anywalletkit` field in package.json, `manifest.json` next to the tarballs).

### Patch Changes

- Updated dependencies
  - @anywalletkit/core@0.1.0
  - @anywalletkit/protocol-swap2-core@0.1.0
  - @anywalletkit/swap2-assets@0.1.0
