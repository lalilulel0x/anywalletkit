# @anywalletkit/history-evm

## 0.2.2

### Patch Changes

- Updated dependencies [27f804e]
  - @anywalletkit/core@0.10.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies [0d51c25]
- Updated dependencies [fb01615]
  - @anywalletkit/core@0.9.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.2.0

### Minor Changes

- 2c6892c: Elysium by Kinetiq (`eip155:99901`) has keyless history: its Blockscout's Etherscan-format API `https://elysium.kinetiq.xyz/api` is in `ETHERSCAN_COMPAT_URLS` (the `/api/v2` endpoints sit behind a Vercel bot checkpoint) and pages from it report `backend: 'blockscout-etherscan'` (new `HistoryBackend` value, `ETHERSCAN_COMPAT_BACKENDS` table; `prefer: 'blockscout'` moves it first; Routescan entries and `etherscanCompatUrl` overrides still report `routescan`), and `EXPLORER_TX_BASE` links to `https://elysium.kinetiq.xyz/tx/<hash>`. Checked live on 2026-11-10 through `createEvmHistory({ chainId: 99901 })`: `listActivity` and `getTransaction`.
  
  Blockscout's Etherscan-format answers `No internal transactions found` and `No token transfers found` are now read as empty lists. Before, an address with no internal transfers failed the whole page on that API, and on Blockscout PRO.
  
  An Etherscan-format `Too many calls at once` answer (Blockscout refusing overlapping calls; Elysium's `/api` sends it for the parallel list calls of one page) is now retried with the rate-limit backoff instead of failing the page.

### Patch Changes

- Updated dependencies [6d6e801]
  - @anywalletkit/swap2-assets@0.3.0

## 0.1.12

### Patch Changes

- Updated dependencies [10e06dc]
  - @anywalletkit/swap2-assets@0.2.3

## 0.1.11

### Patch Changes

- 745e8bc: History paging no longer repeats rows after a backend switch. When a cursor written by one explorer was continued on a Blockscout list that had more than about ten pages of newer activity above the cursor, the next cursor moved up to newer blocks and the app got rows it had already shown. The block window now never moves above the cursor's bound: such pages come back empty with a cursor while the list catches up, then paging continues below the bound as before. Nothing to change in apps; keep following `next` until it is absent.
- Updated dependencies [0919427]
  - @anywalletkit/core@0.8.0
  - @anywalletkit/swap2-assets@0.2.2

## 0.1.10

### Patch Changes

- Updated dependencies [834c24d]
  - @anywalletkit/core@0.7.0
  - @anywalletkit/swap2-assets@0.2.2

## 0.1.9

### Patch Changes

- b1350b4: Every type a public signature uses is exported, so the API reference documents it and apps can name it: the provider config types (`LifiSwap2Config`, `BalancerSwap2Config`, `NearIntentsSwap2Config`, `FyndSwap2Config`, …), the explorer client options in history-evm (`EtherscanClientOptions`, `AlchemyClientOptions`, `BlockscoutClientOptions`), `Swap2ExecutionPhase`, the Omniston client shapes, and the row / view types the chain packages already expose through their methods. Type-only additions, plus the account-meta role constants of native SOL staking (`READONLY`, `WRITABLE`, …). Renames on export: Aave and Morpho activity `Action` → `AaveActivityAction` / `MorphoActivityAction`; conformance `ProtocolCtor` / `WriteProtocolCtor`; history-evm `RawRow`.
- eb14cb5: npm metadata: every package has a description and the `anywalletkit` keyword. The LI.FI, NEAR Intents, Omniston and THORChain packages had an empty description, so npm showed the README badge markdown in its place, and 24 packages were missing from a `keywords:anywalletkit` search. `pnpm pack:check` now refuses a package without either.
- Updated dependencies [eb14cb5]
  - @anywalletkit/core@0.6.1
  - @anywalletkit/swap2-assets@0.2.2

## 0.1.8

### Patch Changes

- 398129f: Node 20 is no longer supported: `engines.node` is now `>=22`. Node 20 reached end of life in April 2026 and gets no security fixes, including the October 2026 release (Brotli decoder, `dns.resolve`, TLS hostname checks; fixed in 22.23.4, 24.22.1 and 26.12.1). CI tests on Node 22 and 24 and refuses to run on an unpatched Node.
- Updated dependencies [f743c06]
- Updated dependencies [f743c06]
- Updated dependencies [d82e140]
- Updated dependencies [f743c06]
- Updated dependencies [398129f]
  - @anywalletkit/core@0.6.0
  - @anywalletkit/swap2-assets@0.2.1

## 0.1.7

### Patch Changes

- Updated dependencies [6dde4e4]
- Updated dependencies [b08c01a]
- Updated dependencies [a354990]
- Updated dependencies [0d0e46e]
  - @anywalletkit/swap2-assets@0.2.0
  - @anywalletkit/core@0.5.0

## 0.1.6

### Patch Changes

- Updated dependencies [8aa911d]
  - @anywalletkit/core@0.4.1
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
  - @anywalletkit/core@0.4.0
  - @anywalletkit/swap2-assets@0.1.5

## 0.1.4

### Patch Changes

- 2975c93: README: an npm badge and an Install section (npm / pnpm / yarn, the peers to add, a link to the package on npm and to the release workflow that publishes it with provenance).
- Updated dependencies [2975c93]
  - @anywalletkit/core@0.3.2
  - @anywalletkit/swap2-assets@0.1.4

## 0.1.3

### Patch Changes

- 65c3bca: First release through npm trusted publishing: published from the release workflow over GitHub OIDC, with no npm token anywhere. No code change in this package beyond what its other changesets list.
- Updated dependencies [65c3bca]
  - @anywalletkit/core@0.3.1
  - @anywalletkit/swap2-assets@0.1.3

## 0.1.2

### Patch Changes

- e4083a3: npm metadata for the first public release: repository (with the package directory), homepage, bugs and publishConfig { access: public, provenance: true }; LICENSE inside every package; READMEs for core, conformance, protocol-swap2-core, swap2-assets and tx-preview-evm; descriptions for protocol-swap2-core and swap2-assets.
- Updated dependencies [4b6d97f]
- Updated dependencies [e4083a3]
  - @anywalletkit/core@0.3.0
  - @anywalletkit/swap2-assets@0.1.2

## 0.1.1

### Patch Changes

- 82464d8: Alchemy limiter counts compute units (batches charged the sum of their calls), 10-call batches, rate-limit answers retried up to 3× with backoff; `alchemyComputeUnitsPerSecond` replaces `alchemyRateLimit`.
- b589402: Alchemy backend: transport failures (timeout / abort / DNS) on a JSON-RPC call are retried with the same backoff as rate limits, and when the per-page enrichment batch (`eth_getTransactionByHash` + receipt) still fails the page is served from the Transfers lists alone — bare rows without fee / status — instead of `HistoryUnavailableError`. Matters on chains where Alchemy is the only free backend (Base): one aborted call used to blank the whole chain's history.
- Updated dependencies [bd4ea91]
- Updated dependencies [386615c]
- Updated dependencies [82464d8]
- Updated dependencies [7004ecf]
- Updated dependencies [e0edbf6]
  - @anywalletkit/core@0.2.0
  - @anywalletkit/swap2-assets@0.1.1

## 0.1.0

### Minor Changes

- First versioned release of the SDK: every package leaves 0.0.1 / its earlier 0.1.x. From here on versions move only through changesets, and every vendored build carries the commit it was built from (`anywalletkit` field in package.json, `manifest.json` next to the tarballs).

### Patch Changes

- Updated dependencies
  - @anywalletkit/core@0.1.0
  - @anywalletkit/swap2-assets@0.1.0
