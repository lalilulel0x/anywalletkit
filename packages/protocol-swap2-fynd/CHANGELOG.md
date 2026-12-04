# @anywalletkit/protocol-swap2-fynd

## 0.4.1

### Patch Changes

- Updated dependencies [27f804e]
- Updated dependencies [27f804e]
  - @anywalletkit/core@0.10.0
  - @anywalletkit/protocol-swap2-core@0.19.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.4.0

### Minor Changes

- dce6a13: Quotes carry `gasEstimate` (`gasEstimateSource: "venue"`): Fynd's order-level `gas_estimate` plus the exported `FYND_GAS_ESTIMATE_OVERHEAD`, which is 0 as measured — no ×1.3, no flat 80,000, no approval (`fyndGasEstimate(raw)` is the rule; a quote whose order states no `gas_estimate`, or 0, carries none). `txRequest.gasLimit` is unchanged (`gas_estimate × 1.3 + 80,000`), and the pinned router, the fee-breakdown check and the simulations are untouched. Measured 2026-11-28 on 20 recorded live quotes over seven chains, each simulated with `eth_simulateV1`: gas used ÷ `gas_estimate` 0.71–1.54 (median 0.99), gas used − `gas_estimate` median −2,633, so Fynd's figure already includes the router around the pools; no swap used more than 82 % of its limit. The recordings are in `fixtures/quotes` and the README has the table.

### Patch Changes

- 96e754d: README: `QuoteParams.blockNumber` is not supported by this provider (its price comes from an API, or is not a pool price compared across venues at one block); its quotes name no block. No code change.
- Updated dependencies [94fdfb0]
- Updated dependencies [dce6a13]
  - @anywalletkit/protocol-swap2-core@0.18.0

## 0.3.3

### Patch Changes

- Updated dependencies [6020956]
- Updated dependencies [ffe1564]
  - @anywalletkit/protocol-swap2-core@0.17.0

## 0.3.2

### Patch Changes

- Updated dependencies [ef9b9d7]
  - @anywalletkit/protocol-swap2-core@0.16.0

## 0.3.1

### Patch Changes

- Updated dependencies [90eebd0]
  - @anywalletkit/protocol-swap2-core@0.15.1

## 0.3.0

### Minor Changes

- fa88d07: Fynd on Arc and Elysium. `FYND_CHAINS` pins the registry's active TychoRouterV3 on Arc (5042, `0x52A1…980f`, hosted API `/v1/arc`) and Elysium (99901, `0x643577…2662`, `/v1/elysium`); quotes, `fyndPins.callTargets` and `fyndPins.spenders` accept only those, and `describeFyndActivity` labels swaps through them. A swap with a chain's native coin on either side is now refused where the token catalog lists no native coin — on Arc, whose native USDC is accounted in 18 decimals while the catalog lists USDC through its 6-decimal ERC-20 (`fyndNativeSwaps(chainId)`); swap the ERC-20 instead. Plasma is not added: the registry lists a router there, but the hosted API does not serve the chain.

### Patch Changes

- 63c6dc1: Tycho redeployed TychoRouterV3 on every chain on 2026-11-16 (registry commit 8aab890) after pausing the earlier routers, and Fynd's API now builds every transaction to the new ones, so 0.2.12 refused every quote ("the transaction targets 0xe41c…5126, not the Tycho router on Ethereum"). `FYND_CHAINS` now pins the redeployed router on Ethereum, Base, Arbitrum, BNB Smart Chain, Polygon, Unichain and Robinhood Chain; quotes, `fyndPins.callTargets` and `fyndPins.spenders` accept only those. The paused routers move to `FYND_PREVIOUS_ROUTERS`, read only by `describeFyndActivity` so past swaps keep their label in history.
- Updated dependencies [a096145]
- Updated dependencies [eba96eb]
- Updated dependencies [0d51c25]
- Updated dependencies [fb01615]
  - @anywalletkit/protocol-swap2-core@0.15.0
  - @anywalletkit/core@0.9.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.2.12

### Patch Changes

- Updated dependencies [3bf525f]
- Updated dependencies [b7cf66d]
  - @anywalletkit/protocol-swap2-core@0.14.0

## 0.2.11

### Patch Changes

- Updated dependencies [e495f43]
  - @anywalletkit/protocol-swap2-core@0.13.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.2.10

### Patch Changes

- 6d44745: Refusal reasons. Every refusal keeps its text; `getQuote` passes the classification to `onRefusal` as its second
  argument, and the errors thrown by `preflightDeposit`, `buildDeposit` and `checkFyndTransaction` carry it
  (`refusalOf`; `FyndTransactionError` keeps its class, name and text). The hosted API: 401 / 403 `key_rejected`, 429
  `rate_limited` with Retry-After, 422 `no_route`, 408 / 425 / 5xx `upstream_unavailable` with `httpStatus`, a network
  failure or the module's own timeout and a malformed answer (bad JSON, another order count, amounts that do not parse)
  `upstream_unavailable`; the solver's status `no_route_found` `no_route`, `insufficient_liquidity`
  `insufficient_liquidity`, `timeout` `upstream_unavailable`, `not_ready` `stale_node`, `price_check_failed`
  `price_check_failed`, `encoding_failed` `amount_too_small`. The module's own checks: flexible amounts, cross-chain
  requests, an unconfigured chain, an uncatalogued or non-address token and the same token in and out
  `unsupported_pair`; a recipient that is not an EVM address, the zero or router receiver and calldata paying another
  address `recipient_mismatch`; a transaction to another contract than the pinned Tycho router `vault_mismatch`; a 0 bps
  slippage, an echoed input, a fee breakdown, calldata amounts or native value off the quote and the caller's floor
  `price_check_failed`; a client fee, an excluded protocol, calldata of another shape or tokens, a preflight transaction
  that is not the quoted swap and a quote without a transaction `policy_refused`; a native route that reverts at quote
  time and a preflight revert (balance, approval, any other reason) `simulation_failed`, but the router's
  `TychoRouter__NegativeSlippage` `price_check_failed`. `fyndPins` gains `reasonOf`, which classifies each text
  `fyndVerifyQuote` returns the same way, so a remote stub's "fails this app's own check" error carries the reason. An
  invalid amount from the caller, another 4xx (a misconfigured URL), an unknown solver status and the caller's own abort
  (also while the answer is still being read) stay unclassified.
- Updated dependencies [fb6ca70]
  - @anywalletkit/protocol-swap2-core@0.12.0

## 0.2.9

### Patch Changes

- Updated dependencies [b1ac0e3]
  - @anywalletkit/protocol-swap2-core@0.11.0

## 0.2.8

### Patch Changes

- Updated dependencies [6d6e801]
- Updated dependencies [ff6582a]
  - @anywalletkit/swap2-assets@0.3.0
  - @anywalletkit/protocol-swap2-core@0.10.3

## 0.2.7

### Patch Changes

- 2e8d45b: `preflightDeposit` no longer blames every revert on the price. It said "the price moved past your minimum" for any failed simulation — a balance under the amount, an approval the RPC does not see yet, a router fee check all read as slippage. Now the price is named only when the Tycho router reverts with `TychoRouter__NegativeSlippage` (with the amount it would pay and your minimum). Otherwise the wallet's side is read: a balance under the amount (ERC-20 or native) gives "the wallet's balance is below the amount", an allowance to the router under it gives "the token approval is not visible on-chain yet … try again in a moment", and anything else is "the swap would revert now (<reason>)" with the decoded router error or revert string. The swap is still refused in every case, nothing is sent, and the engine still revokes the approval.

## 0.2.6

### Patch Changes

- Updated dependencies [10e06dc]
  - @anywalletkit/swap2-assets@0.2.3
  - @anywalletkit/protocol-swap2-core@0.10.2

## 0.2.5

### Patch Changes

- @anywalletkit/protocol-swap2-core@0.10.1
  - @anywalletkit/swap2-assets@0.2.2

## 0.2.4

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

## 0.2.3

### Patch Changes

- cbd7caa: `fyndVerifyQuote` refuses a cross-chain request (re-audit 2026-10-30, #3). It took the router from the source chain and never compared the destination chain, so a valid source-chain swap to native ETH passed for, say, a Base → Unichain request and paid out on Base. Fynd is same-chain only, as the local provider already enforced.

## 0.2.2

### Patch Changes

- Updated dependencies [9e27fc6]
  - @anywalletkit/protocol-swap2-core@0.9.0

## 0.2.1

### Patch Changes

- Updated dependencies [834c24d]
- Updated dependencies [88a4582]
- Updated dependencies [12fc609]
  - @anywalletkit/core@0.7.0
  - @anywalletkit/protocol-swap2-core@0.8.0
  - @anywalletkit/swap2-assets@0.2.2

## 0.2.0

### Minor Changes

- f1a46e4: Text and calldata from a page, a client or an API are bounded before anything parses them. extension-kit: an error message is cut to its first line within 1 KB before its URLs are taken out (the URL regex has a bounded scheme), and a request's `method` must be a method name — letters, digits and `_`, at most 128 (`isRelayMethod`, `RELAY_METHOD_MAX`) — or the relay drops it and the router answers -32600 without echoing it. swap2-core: `redactUrls` is linear whatever the text (it also catches a URL right after `_` or glued to a long word now), and the server cuts a provider's refusal or error before redacting it. Balancer: `preflightDeposit` decodes and prices only the quote's own batch — a client's different `tx.data` is refused before it is decoded — with at most `BALANCER_MAX_SWAPS` (16) hops and no pool `userData`, and a longer SOR route is refused at the quote. Fynd: `preflightDeposit` simulates only the quote's own transaction (target, calldata, value), a refusal names the transaction target only when it is an address, and protocol names from the API are cut to 40 characters.
  
  **Breaking:** extension-kit drops a relay request whose `method` is not a method name (answer it with -32600 in your injected provider); Balancer `preflightDeposit` refuses calldata that is not the quote's own batch, and Fynd's a transaction whose target, calldata or value differs from the quote's. Upgrade notes: https://docs.anywallet.tech/getting-started/upgrading/.
- 418fea1: A remote provider's addresses come from the app, never from its backend. `remoteProvider` takes `callTargets(chain)` / `spenders(chain)` — the provider package's pins, spread in: `lifiPins`, `fyndPins`, `uniswapPins`, `chainflipPins`, `cctpPins` (with its `claimTargets`), `usdt0Pins`, `balancerPins`, `wrapPins` — and an optional `verifyQuote(params, quote)` that runs the provider's own check on the client (`fyndPins` carries `fyndVerifyQuote`: `checkFyndTransaction` against the app's request). The stub is marked `remote: true`; the engine then lets its EVM routes call only pinned targets and approve only pinned spenders. **Fail closed: a remote stub without pins gets no EVM calldata route or approval** — the router and the single-provider path drop such a quote with the reason (`remotePinRefusal`), deposit-address routes need no pins. Wire the pins in every app that proxies providers through `createSwap2Handler`.
  
  For every provider, a token call in a swap's calldata must move the source token, at most the swap amount, to this account, the deposit address of a deposit-address route, or the declared spender (for a remote stub: the pins); `setApprovalForAll` and Permit2 `approve` are never a swap's main call, and `transferFrom` is refused. Before, `{to: USDC, data: approve(attacker, MAX), approvalAddress: attacker}` from a backend, or `cbBTC.transfer(attacker, all)` with `depositAddress = attacker`, passed because the allowlist was the response's own addresses. The router's provider snapshot now keeps the remote marker and the pins (dropped there, execution through the router took a remote stub for a local provider).
  
  **Breaking:** a `remoteProvider` without `callTargets` / `spenders` gets no calldata route on EVM — spread the provider's pins (`lifiPins`, `fyndPins`, …); swap calldata may only move the source token, by at most the input; an operator or Permit2 approval or a `transferFrom` as the swap call is refused. Upgrade notes: https://docs.anywallet.tech/getting-started/upgrading/.

### Patch Changes

- Updated dependencies [c59c8cc]
- Updated dependencies [f1a46e4]
- Updated dependencies [418fea1]
- Updated dependencies [28c7d3a]
- Updated dependencies [a4ceb50]
- Updated dependencies [0e43992]
  - @anywalletkit/protocol-swap2-core@0.7.0
  - @anywalletkit/swap2-assets@0.2.2

## 0.1.7

### Patch Changes

- b1350b4: Every type a public signature uses is exported, so the API reference documents it and apps can name it: the provider config types (`LifiSwap2Config`, `BalancerSwap2Config`, `NearIntentsSwap2Config`, `FyndSwap2Config`, …), the explorer client options in history-evm (`EtherscanClientOptions`, `AlchemyClientOptions`, `BlockscoutClientOptions`), `Swap2ExecutionPhase`, the Omniston client shapes, and the row / view types the chain packages already expose through their methods. Type-only additions, plus the account-meta role constants of native SOL staking (`READONLY`, `WRITABLE`, …). Renames on export: Aave and Morpho activity `Action` → `AaveActivityAction` / `MorphoActivityAction`; conformance `ProtocolCtor` / `WriteProtocolCtor`; history-evm `RawRow`.
- Updated dependencies [b1350b4]
- Updated dependencies [eb14cb5]
  - @anywalletkit/protocol-swap2-core@0.6.1
  - @anywalletkit/core@0.6.1
  - @anywalletkit/swap2-assets@0.2.2

## 0.1.6

### Patch Changes

- 398129f: Node 20 is no longer supported: `engines.node` is now `>=22`. Node 20 reached end of life in April 2026 and gets no security fixes, including the October 2026 release (Brotli decoder, `dns.resolve`, TLS hostname checks; fixed in 22.23.4, 24.22.1 and 26.12.1). CI tests on Node 22 and 24 and refuses to run on an unpatched Node.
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

## 0.1.5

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

## 0.1.4

### Patch Changes

- Updated dependencies [8aa911d]
- Updated dependencies [8aa911d]
- Updated dependencies [8aa911d]
  - @anywalletkit/core@0.4.1
  - @anywalletkit/protocol-swap2-core@0.4.1
  - @anywalletkit/swap2-assets@0.1.5

## 0.1.3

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

## 0.1.2

### Patch Changes

- 2975c93: README: an npm badge and an Install section (npm / pnpm / yarn, the peers to add, a link to the package on npm and to the release workflow that publishes it with provenance).
- Updated dependencies [2975c93]
  - @anywalletkit/core@0.3.2
  - @anywalletkit/protocol-swap2-core@0.3.2
  - @anywalletkit/swap2-assets@0.1.4

## 0.1.1

### Patch Changes

- 65c3bca: First release through npm trusted publishing: published from the release workflow over GitHub OIDC, with no npm token anywhere. No code change in this package beyond what its other changesets list.
- Updated dependencies [6b164bd]
- Updated dependencies [65c3bca]
  - @anywalletkit/protocol-swap2-core@0.3.1
  - @anywalletkit/core@0.3.1
  - @anywalletkit/swap2-assets@0.1.3

## 0.1.0

### Minor Changes

- a8f1e72: New package: Fynd (Propeller Heads) as a same-chain swap2 provider on Ethereum, Base, Arbitrum, BNB Chain, Polygon, Unichain and Robinhood Chain — the hosted API (key kept server-side) or self-hosted `fynd serve` per chain. Every encoded transaction is decoded and checked before approval or signing: pinned TychoRouterV3, a plain singleSwap / sequentialSwap / splitSwap, the exact input and tokens, the user as receiver, the quoted output and minimum, Fynd's fee breakdown adding up, no client fee. Optional pre-broadcast simulation and receipts over `rpcUrls`. Fynd outputs are licensed under the Fynd License (settlement through the Tycho router, platform fee and positive-slippage capture, revenue share on revenue earned from such swaps) — see the package README.

### Patch Changes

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
