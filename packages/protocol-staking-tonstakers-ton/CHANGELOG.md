# @anywalletkit/protocol-staking-tonstakers-ton

## 0.3.3

### Patch Changes

- Updated dependencies [27f804e]
  - @anywalletkit/core@0.10.0

## 0.3.2

### Patch Changes

- Updated dependencies [0d51c25]
- Updated dependencies [fb01615]
  - @anywalletkit/core@0.9.0

## 0.3.1

### Patch Changes

- c87c010: A TON node's answer is now capped at 1 MiB before `@ton/ton` validates it. `@ton/ton` checks answers with zod 3, which can spend memory in proportion to an oversized payload, and there is no fixed zod 3 release. A `{ url, secretKey }` endpoint is now read through `fetch` with a byte cap (counted while it streams, or on the text where React Native's fetch has no stream), and a wallet-ton `TonRpc` result over the cap is refused before it reaches `@ton/ton`. The pool and balance reads this module makes are a few KiB, so honest nodes are unaffected; an oversized answer fails that client and the next configured one is tried. A `TonClient` instance you pass in yourself keeps its own transport.
- Updated dependencies [0919427]
  - @anywalletkit/core@0.8.0

## 0.3.0

### Minor Changes

- 32b16fe: The account's tsTON jetton wallet — where `requestWithdrawal` sends the 1.05 GRAM unstake reserve, and where `getTokenBalance` / `getStakedBalance` / `quoteRequestWithdrawal` read — is derived on the device from the minter's pinned jetton-wallet code (StateInit hash of the code and the wallet's initial data), and the minter's `get_wallet_address` must name the same address; a node naming any other address is refused and nothing is sent. It used to take the getter's answer unchecked. The mainnet and testnet minters' codes ship in the new `TONSTAKERS_JETTON_WALLET_CODES` (verified live 2026-10-30 against the minter's getter and real holders' wallets), with `deriveTonstakersJettonWallet(owner, minter, code)`. Testnet now ships its tsTON minter in `TONSTAKERS_ADDRESS_MAP['-3'].jetton`.
  
  **Breaking:** a custom `addresses.jetton` (or a pool reporting a minter) with no pinned code is refused; pass its `jettonWalletCode` (a Cell or base64 BOC), or `allowUnverifiedJettonWallet: true` to keep trusting the node's answer.

## 0.2.10

### Patch Changes

- Updated dependencies [834c24d]
  - @anywalletkit/core@0.7.0

## 0.2.9

### Patch Changes

- Updated dependencies [eb14cb5]
  - @anywalletkit/core@0.6.1

## 0.2.8

### Patch Changes

- 398129f: Node 20 is no longer supported: `engines.node` is now `>=22`. Node 20 reached end of life in April 2026 and gets no security fixes, including the October 2026 release (Brotli decoder, `dns.resolve`, TLS hostname checks; fixed in 22.23.4, 24.22.1 and 26.12.1). CI tests on Node 22 and 24 and refuses to run on an unpatched Node.
- 4b5922a: The default client works with every documented account config, and the network follows the account. An account configured with `provider` (wallet-ton's alias of `tonClient`) had no client ("must be initialized with a tonClient"); a wallet-ton `TonRpc` was wrapped as `TonClient({ endpoint: undefined })` and failed on every call — it is now driven through an HTTP adapter that hands TonClient's JSON-RPC calls to it. The network comes from the account (`chain` / wallet-ton `network`): a testnet account used to stake into the mainnet pool; a `config.network` that contradicts the account is refused.
- Updated dependencies [f743c06]
- Updated dependencies [f743c06]
- Updated dependencies [d82e140]
- Updated dependencies [f743c06]
- Updated dependencies [398129f]
  - @anywalletkit/core@0.6.0

## 0.2.7

### Patch Changes

- Updated dependencies [b08c01a]
- Updated dependencies [a354990]
  - @anywalletkit/core@0.5.0

## 0.2.6

### Patch Changes

- Updated dependencies [8aa911d]
  - @anywalletkit/core@0.4.1

## 0.2.5

### Patch Changes

- 07db4c1: Audit 2026-10-25, findings 16 and 17.
  
  - **Number() on bigints.** A real ESLint now runs on every package (`pnpm lint`, in CI): typescript-eslint's `no-floating-promises`, `await-thenable`, `no-misused-promises`, and a local `no-number-bigint` rule (`Number(x)` of a bigint is lossy above 2^53 and garbage on Hermes above 2^63). Its 92 findings are fixed: values that come from outside are range-checked as bigints before they become numbers (a typed-data or transaction `chainId`, token `decimals` in tx-preview, ABI string lengths, protobuf field numbers in Tron, an RPC nonce in extension-kit, the Permit2 lockdown count in kit's policies, Mellow's asset count); sort comparators compare bigints exactly; panic codes print the bigint; display values go through `bigintToNumber`. A `chainId` that is not a safe integer is now refused by wallet-evm before signing (`UnsafeTransactionError`), and `describeTransaction` reports it as a chain mismatch.
  - **engines.** Every package declares `"engines": { "node": ">=20" }`.
  - **Peers.** `expo-modules-core` in `backup-cloud` and `secure-storage-react-native` is `^58.0.0` (Expo SDK 58, the version the native modules are tested on) instead of `*`.
- 8541692: Fixes from the 2026-10-25 audit: timeouts, failover and exact amounts.
  
  - **wallet-tron, wallet-near: timeouts.** Url providers had no timeout, so a node that never answered hung every call and failover never ran. Each request now times out after the new `timeoutMs` option (default 15 000; `AbortSignal.timeout`, or a timer on runtimes without it) and the next provider is tried.
  - **wallet-tron: broadcast outcome.** A broadcast without an answer is re-sent as the same signed bytes to the next provider, `DUP_TRANSACTION_ERROR` counts as accepted (it used to be reported as a failure, inviting a second transaction), and when no node answers the new `BroadcastUnknownError` (`maybeSent`, `hash` = txID) is thrown.
  - **wallet-near: broadcast outcome.** `send_tx` is never re-sent to another RPC; without a definitive answer (no response, a node timeout) it throws the new `BroadcastUnknownError` with the locally computed hash. Definitive refusals stay clean errors.
  - **wallet-tron: exact sun.** Balances went through `JSON.parse` and `Number()`, rounding above 2^53. Url providers now keep big integers exact; a custom transport that hands over an unsafe number is refused with a clear error, and a TRX transfer above 2^53 − 1 sun is refused before the node builds it.
  - **Lido, SSV, Tonstakers, Mellow:** their REST reads (APR, rewards, queue times, stats) time out after 15 s instead of hanging.
- Updated dependencies [07db4c1]
- Updated dependencies [80d6451]
- Updated dependencies [80d6451]
- Updated dependencies [80d6451]
  - @anywalletkit/core@0.4.0

## 0.2.4

### Patch Changes

- 2975c93: README: an npm badge and an Install section (npm / pnpm / yarn, the peers to add, a link to the package on npm and to the release workflow that publishes it with provenance).
- Updated dependencies [2975c93]
  - @anywalletkit/core@0.3.2

## 0.2.3

### Patch Changes

- 65c3bca: First release through npm trusted publishing: published from the release workflow over GitHub OIDC, with no npm token anywhere. No code change in this package beyond what its other changesets list.
- Updated dependencies [65c3bca]
  - @anywalletkit/core@0.3.1

## 0.2.2

### Patch Changes

- e4083a3: npm metadata for the first public release: repository (with the package directory), homepage, bugs and publishConfig { access: public, provenance: true }; LICENSE inside every package; READMEs for core, conformance, protocol-swap2-core, swap2-assets and tx-preview-evm; descriptions for protocol-swap2-core and swap2-assets.
- Updated dependencies [4b6d97f]
- Updated dependencies [e4083a3]
  - @anywalletkit/core@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies [bd4ea91]
- Updated dependencies [386615c]
- Updated dependencies [82464d8]
  - @anywalletkit/core@0.2.0

## 0.2.0

### Minor Changes

- First versioned release of the SDK: every package leaves 0.0.1 / its earlier 0.1.x. From here on versions move only through changesets, and every vendored build carries the commit it was built from (`anywalletkit` field in package.json, `manifest.json` next to the tarballs).

### Patch Changes

- Updated dependencies
  - @anywalletkit/core@0.1.0
