# @anywalletkit/protocol-staking-spl-stake-pool-solana

## 0.2.15

### Patch Changes

- Updated dependencies [27f804e]
  - @anywalletkit/core@0.10.0

## 0.2.14

### Patch Changes

- Updated dependencies [0d51c25]
- Updated dependencies [fb01615]
  - @anywalletkit/core@0.9.0

## 0.2.13

### Patch Changes

- 5c1ea5c: `@solana/addresses` and `@solana/instructions` 3.0 → 8.6, the versions `@solana/kit` 8.6 (and so `@anywalletkit/wallet-solana`) depends on, so an app no longer installs the 3.x Solana packages next to kit. The instructions, derived addresses and compiled messages this module builds are byte-for-byte the same (pinned by fixtures captured before the move). No API change.

## 0.2.12

### Patch Changes

- Updated dependencies [0919427]
  - @anywalletkit/core@0.8.0

## 0.2.11

### Patch Changes

- ee0351a: A delayed exit no longer gives up on pre-funded slot addresses. Anyone could send a little SOL to every predictable delayed-exit slot address (`createWithSeed(wallet, "<pool>-unstake:<i>", Stake)`), where `CreateAccountWithSeed` then fails; the module skipped such slots and refused delayed exits once 8 + 32 were poisoned. Now a pre-funded slot (System-owned, no data) is used: the exit prepends System `TransferWithSeed` (from the slot, base and destination the wallet, `fromOwner` = the Stake program the address was derived with) that moves exactly the SOL found there back to the wallet, then creates the stake account. Checked by a mainnet simulation of the instruction pair. Only a slot address held by another program is still skipped (bounded by `MAX_PREFUNDED_SLOTS`). New codec export `ixTransferWithSeed`.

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
- 4b5922a: Delayed exits can no longer be blocked by pre-funding the slot addresses. They are predictable (wallet + seed), and SOL sent to one makes `CreateAccountWithSeed` fail there, so a few lamports sent to all eight made every delayed exit "slots are in use". Pre-funded addresses are now skipped without counting against `unstakeSlots`, the scan continues past them (up to `MAX_PREFUNDED_SLOTS` = 32 more indexes), exits placed past them are listed and claimable, and only beyond that bound is the exit refused, naming the cause and pointing to the instant mode.
- 4b5922a: Every RPC call has a timeout (`timeoutMs`, default 15 s): a silent endpoint used to hang the read for as long as the socket stayed open, and the next endpoint never got its turn. The account's own `@solana/kit` Rpc (the default provider) is now called as a kit Rpc: it answers every property with a method, `request` included, so it was taken for an EIP-1193-style `{ request }` and the read returned a pending-request object instead of the result.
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
