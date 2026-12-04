# @anywalletkit/protocol-swap2-cctp

## 0.6.3

### Patch Changes

- Updated dependencies [27f804e]
- Updated dependencies [27f804e]
  - @anywalletkit/core@0.10.0
  - @anywalletkit/protocol-swap2-core@0.19.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.6.2

### Patch Changes

- 96e754d: README: `QuoteParams.blockNumber` is not supported by this provider (its price comes from an API, or is not a pool price compared across venues at one block); its quotes name no block. No code change.
- dce6a13: README: a "Gas estimate" section saying why these quotes carry no `Quote.gasEstimate` (protocol-swap2-core): no API or contract answer states the gas the source transaction uses, and none is guessed. Relay's deposit-step `gas` is `eth_estimateGas` × 1.3, a limit with a margin (measured on ten live quotes, 2026-11-28); Across, Stargate, USDT0, CCTP and Symbiosis read no gas figure at all. No code change.
- Updated dependencies [94fdfb0]
- Updated dependencies [dce6a13]
  - @anywalletkit/protocol-swap2-core@0.18.0

## 0.6.1

### Patch Changes

- Updated dependencies [6020956]
- Updated dependencies [ffe1564]
  - @anywalletkit/protocol-swap2-core@0.17.0

## 0.6.0

### Minor Changes

- c20d7f9: Standard Transfer as its own route next to Fast. Quotes carry `routeId: "fast"` or `"standard"`, and `getQuotes` returns both where the pair has both, so a route list shows the free, slower burn (no Circle fee; waits for the source's hard finality) beside the fast one — only when it pays out more (no duplicate where Circle charges no Fast fee, Avalanche). A picked route is quoted or refused, never swapped: a `"fast"` request with Circle's Fast allowance used up is refused instead of becoming a Standard transfer, and a re-quote after an approval keeps the route. Without a `routeId`, `mode: "auto"` still takes Fast when offered, so existing callers see no change; `mode: "fast"` / `"standard"` keep one route only and refuse the other.
  
  Standard's ETA now follows Circle's published attestation time per source domain (the upper end, plus the claim): 15–19 min from Ethereum, Arbitrum, Base, OP Mainnet, Unichain, World Chain, Plume and X Layer; ~30 min from Ink and Morph; 6–32 h from Linea; seconds from Avalanche, Polygon PoS, Sonic, Monad, Sei, HyperEVM, Plasma and Arc (was ~17–20 min everywhere). `STANDARD_ATTESTATION_SECONDS` exports the table.
  
  Through a server, `remoteProvider({name: "cctp", baseUrl, multiQuotes: true, ...cctpPins})` lists both routes; `cctpVerifyQuote` refuses a quote whose `routeId` (or the requested one) is not its burn's finality threshold.

### Patch Changes

- Updated dependencies [ef9b9d7]
  - @anywalletkit/protocol-swap2-core@0.16.0

## 0.5.9

### Patch Changes

- Updated dependencies [90eebd0]
  - @anywalletkit/protocol-swap2-core@0.15.1

## 0.5.8

### Patch Changes

- Updated dependencies [a096145]
- Updated dependencies [eba96eb]
- Updated dependencies [0d51c25]
- Updated dependencies [fb01615]
  - @anywalletkit/protocol-swap2-core@0.15.0
  - @anywalletkit/core@0.9.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.5.7

### Patch Changes

- Updated dependencies [3bf525f]
- Updated dependencies [b7cf66d]
  - @anywalletkit/protocol-swap2-core@0.14.0

## 0.5.6

### Patch Changes

- Updated dependencies [e495f43]
  - @anywalletkit/protocol-swap2-core@0.13.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.5.5

### Patch Changes

- ae2a096: Refusal reasons. CCTP's refusals keep their text and now carry a `reason` (`Swap2RefusalReason`): a catalog USDC that is not Circle's, a pair Circle publishes no fee for, or a finality it does not offer is `unsupported_pair` (a fee answer of another shape is `upstream_unavailable`), an exhausted Fast allowance is `insufficient_liquidity`, an amount below the Fast fee is `amount_too_small`, and a live quote without a recipient is `policy_refused`. In `preflightDeposit`, another deposit target, a TokenMessenger pointing elsewhere or a transmitter of another domain is `vault_mismatch`, a Fast fee that moved above the quoted `maxFee` or is no longer published is `quote_expired`, a malformed intent id is `policy_refused`, and a failed read on the source RPC is `simulation_failed` when the `eth_call` reverted or found no code, else `upstream_unavailable`. Circle API failures that reach the app (preflight, `buildClaim`) carry their status (429 `rate_limited` with `retryAfterMs` from Retry-After, 408 / 425 / 5xx `upstream_unavailable` with `httpStatus`; Circle's API takes no key, so a 401 / 403 is `upstream_unavailable` with `httpStatus`, never `key_rejected`); a network failure or an answer that is not JSON is the same error tagged `upstream_unavailable`, never the caller's own abort. `buildDeposit` without a transaction is `policy_refused`; `buildClaim` refuses an attestation minting on another domain as `recipient_mismatch` and one from another source domain as `policy_refused`. `cctpPins.reasonOf` classifies every text `cctpVerifyQuote` returns (another call target or spender `vault_mismatch`, another domain or mint recipient `recipient_mismatch`, a `maxFee` that leaves less than the minimum `price_check_failed`, a malformed quote `upstream_unavailable`, the rest of the burn's shape `policy_refused`), so a remote stub's refusal carries it. `getQuote`'s bare nulls stay as they were, and a recipient that does not parse stays unclassified.
- Updated dependencies [fb6ca70]
  - @anywalletkit/protocol-swap2-core@0.12.0

## 0.5.4

### Patch Changes

- Updated dependencies [b1ac0e3]
  - @anywalletkit/protocol-swap2-core@0.11.0

## 0.5.3

### Patch Changes

- Updated dependencies [6d6e801]
- Updated dependencies [ff6582a]
  - @anywalletkit/swap2-assets@0.3.0
  - @anywalletkit/protocol-swap2-core@0.10.3

## 0.5.2

### Patch Changes

- Updated dependencies [10e06dc]
  - @anywalletkit/swap2-assets@0.2.3
  - @anywalletkit/protocol-swap2-core@0.10.2

## 0.5.1

### Patch Changes

- @anywalletkit/protocol-swap2-core@0.10.1
  - @anywalletkit/swap2-assets@0.2.2

## 0.5.0

### Minor Changes

- 3b81a37: A CCTP swap claimed through `claimSwap2` reaches `completed` again without an RPC for the destination chain, when the destination account proves the claim.
  
  - `claimSwap2` already waits for the claim with the account's `waitForTransaction`. When that wait resolves (the claim was included and succeeded), the id it returns now ends in `.ok` after the claim hash: `awk1.<provider>.<intent>.<sourceTx>.<claimTx>.ok`. Polling that id passes the new `IntentRef.destTxConfirmed: true` to the provider (a remote backend forwards it too).
  - The CCTP provider takes a confirmed claim as the mint, since `receiveMessage` reverts once the message's nonce is used: `completed` without a destination RPC. With a destination RPC that does not show the mint yet, it reads `pending` (claim not ready) instead of offering the claim again.
  - A bare claim hash (an account without `waitForTransaction`, or a wait that timed out) still proves nothing and stays `pending` until the destination's `usedNonces` shows the mint.
  - `parseSwapId` (extension kit) reads the `.ok` segment as `destTxConfirmed`.
  
  What to do: keep polling with the id `claimSwap2` returns (store it in place of the old one), and give the destination account `waitForTransaction` (the SDK's EVM accounts have it). If you parse swap ids yourself, accept a fifth segment `ok`. An RPC for each destination in `rpcUrls` is still the way to see a claim sent from elsewhere complete.

### Patch Changes

- f8ca135: A CCTP swap whose claim was sent no longer reads `completed` when the provider has no RPC for the destination chain. `trackIntent` now returns `pending` (`depositReceived: true`, the claim hash in `destTxHash`, `claim.ready: false`) until the destination's `usedNonces` shows the mint, which needs the destination chain in `rpcUrls`. Before, the recorded claim hash alone was taken as the mint, so a claim that never minted could show as done.
  
  What to do: pass `rpcUrls` for every destination chain you route CCTP to (`cctpProvider({rpcUrls})`), or poll with the id `claimSwap2` returns for a claim the destination account saw succeed (see the `destTxConfirmed` note); with neither, a claimed swap stays `pending`.
- 57a68aa: A CCTP claim hash is no longer taken as proof that the USDC was minted when the destination can be checked.
  
  - `cctpProvider`: when a destination RPC is configured but the `usedNonces` read fails (or the attested message carries no nonce to read), a swap with a recorded claim hash now reports `pending` (the claim hash is kept in `transactions`) instead of `completed`. Poll again; it completes once the RPC answers and the nonce is used. Without any destination RPC the recorded claim hash is still the evidence, as before.
  - `claimSwap2` (all two-phase providers): when the destination account has `waitForTransaction`, the engine now waits for the claim before returning. If the wait proves the claim reverted on chain (the account's error has `code: "reverted"` or says the transaction reverted, as `@anywalletkit/wallet-evm` does), `claimSwap2` throws `Swap2ExecutionError` (claim hash in the message, the account's error as `cause`) and returns no id that carries the claim hash; poll the swap's status with the id you already had and claim again if it is still `action-required`. A wait that times out or loses the RPC proves nothing: the id with the claim hash is returned as before, and the provider's status decides (for CCTP with a destination RPC, `pending` until the mint is seen). Accounts without `waitForTransaction` behave as before.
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

## 0.4.0

### Minor Changes

- 0cab5cd: `cctpPins` carry `verifyQuote: cctpVerifyQuote` (scan 2026-10-30, F3), exported too. The pins named only the TokenMessenger, so a compromised backend could answer with a `depositForBurn` to its own `mintRecipient` (or another domain, token, fee or destination caller) and the engine signed it. The burn is now decoded on the device against the app's request: the input amount, the destination domain, `mintRecipient` = the recipient, the source domain's native USDC, no destination caller, a Fast or Standard threshold, `amount − maxFee` at least the quoted minimum and the caller's floor, no value, the TokenMessenger as spender, and the intent id naming this burn. Honest Fast and Standard burns are unchanged.

### Patch Changes

- Updated dependencies [9e27fc6]
  - @anywalletkit/protocol-swap2-core@0.9.0

## 0.3.1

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

### Patch Changes

- 0e43992: Follow-ups from a review of the modules-scan fixes against the code (2026-10-28).
  - **CCIP-Read is off** in every viem client the SDK creates: wallet-evm, approvals and the protocol modules. names-ens keeps its own filtered one. A contract's `OffchainLookup` revert no longer makes the device fetch URLs it names, LAN addresses included. Two cases were reachable: an approvals scan calls every contract that emitted an Approval naming the user, spam tokens included, and wallet-evm reads tokens the user added.
  - **networks:** `isPrivateHost` treats a host that is not printable ASCII as private. A URL parser maps `127.0.0.１`, `127。0。0。1` and `ｒｏｕｔｅｒ.ｌａｎ` to 127.0.0.1 and router.lan (IDNA), so these got past `isPublicHttpsUrl`. Names in other scripts arrive as punycode and stay public. 6to4 addresses (`2002::/16`) carry their IPv4.
  - **tokens:**
    - The look-alike danger rule now also covers more lettering: Roman numerals, small capitals from Latin Extended-D/E, enclosed letters of the supplement (🅤), Tifinagh, Vai, Deseret, Osage, Lycian, Carian, Old Italic, Warang Citi and Georgian's look-alike letters.
    - It now covers more characters that hide: C0 and C1 controls, line breaks inside a symbol, the braille blank, interlinear annotation, tag characters (ASCII smuggling) and astral format controls.
    - It reads the stored symbol as well as the raw head, so leading spaces cannot push a look-alike out.
    - Fewer false alarms: ™ ℠ ℗, the tag-sequence flag emoji and ZWNJ in Persian or Indic spelling stay a caution.
    - `foldSymbol` drops spaces after NFKD, so "USDC´" reads as USDC.
  - **names-ens:** `ipfsGateway` may be an origin (`/ipfs/<cid>` is appended, as before the fix) or a prefix ending in `/ipfs/`.
  - **approvals:** `isRevokeTransaction` never throws, and `targets` may also be a plain object or `[address, standard]` pairs.
  - **mellow:** `claimWithdrawals` claims only on pinned redeem queues, like every other queue call.
  - **swap2-core:** `remoteProvider` trims `baseUrl` and refuses a scheme-relative one (`//host`). A leading space or `//` used to get past the https check.
  - **omniston:** `createOmnistonTonValidators()` declares the validators it always returns as required, so `omnistonVerifyBuild({ ...createOmnistonTonValidators() })` typechecks.
- Updated dependencies [c59c8cc]
- Updated dependencies [f1a46e4]
- Updated dependencies [418fea1]
- Updated dependencies [28c7d3a]
- Updated dependencies [a4ceb50]
- Updated dependencies [0e43992]
  - @anywalletkit/protocol-swap2-core@0.7.0
  - @anywalletkit/swap2-assets@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [b1350b4]
- Updated dependencies [eb14cb5]
  - @anywalletkit/protocol-swap2-core@0.6.1
  - @anywalletkit/core@0.6.1
  - @anywalletkit/swap2-assets@0.2.2

## 0.2.0

### Minor Changes

- b55aa5d: `claimSwap2` now calls only a contract the provider declares for the destination chain (new `CrossChainProvider.claimTargets(chain)`; CCTP: its MessageTransmitter), and refuses claim calldata that moves the account's tokens or grants an allowance. A provider with a claim step must declare its targets; a remote provider stub takes them from the app (`remoteProvider({ claimTargets })`, e.g. `cctpClaimTargets` from `@anywalletkit/protocol-swap2-cctp`), never from the server. The router passes them through.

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

## 0.1.7

### Patch Changes

- e9cc028: A blank `recipient` / `refundAddress` (`""` from an empty input) is treated as omitted: the swap goes to, and refunds to, the account itself, and the review shows that address. CCTP, USDT0 and LI.FI use their placeholder address only for dry quotes; a live quote without a recipient or refund address is refused instead of being built to the placeholder.
- Updated dependencies [6dde4e4]
- Updated dependencies [b08c01a]
- Updated dependencies [e9cc028]
- Updated dependencies [a354990]
- Updated dependencies [0d0e46e]
  - @anywalletkit/swap2-assets@0.2.0
  - @anywalletkit/core@0.5.0
  - @anywalletkit/protocol-swap2-core@0.5.0

## 0.1.6

### Patch Changes

- Updated dependencies [8aa911d]
- Updated dependencies [8aa911d]
- Updated dependencies [8aa911d]
  - @anywalletkit/core@0.4.1
  - @anywalletkit/protocol-swap2-core@0.4.1
  - @anywalletkit/swap2-assets@0.1.5

## 0.1.5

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

## 0.1.4

### Patch Changes

- 2975c93: README: an npm badge and an Install section (npm / pnpm / yarn, the peers to add, a link to the package on npm and to the release workflow that publishes it with provenance).
- Updated dependencies [2975c93]
  - @anywalletkit/core@0.3.2
  - @anywalletkit/protocol-swap2-core@0.3.2
  - @anywalletkit/swap2-assets@0.1.4

## 0.1.3

### Patch Changes

- 65c3bca: First release through npm trusted publishing: published from the release workflow over GitHub OIDC, with no npm token anywhere. No code change in this package beyond what its other changesets list.
- Updated dependencies [6b164bd]
- Updated dependencies [65c3bca]
  - @anywalletkit/protocol-swap2-core@0.3.1
  - @anywalletkit/core@0.3.1
  - @anywalletkit/swap2-assets@0.1.3

## 0.1.2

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

## 0.1.1

### Patch Changes

- 966b3a3: `buildClaim` compares Circle's `expirationBlock` with the height the destination transmitter sees in `block.number`: on Arbitrum-stack chains that is the L1 height (the RPC block's `l1BlockNumber`), not the L2 height `eth_blockNumber` returns. A Base→Arbitrum transfer was held as "expired" (and re-attested on every poll) although it was claimable.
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
