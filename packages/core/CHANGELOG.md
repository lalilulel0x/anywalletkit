# @anywalletkit/core

## 0.10.0

### Minor Changes

- 27f804e: An account's fee quote can report the gas units it prices. `IWalletAccountReadOnly.quoteSendTransaction` answers `{ fee, gas? }`: `gas`, where the chain counts gas, is the transaction's own gas limit, else the network's estimate of it without headroom. wallet-evm reports it from `quoteSendTransaction` and `quoteTransfer` (new exported type `EvmFeeQuote`); the fee is unchanged. Other chain packages leave it out. `createMockAccount({ gas })` (conformance) makes the mock's quotes report it: the call's own `gasLimit`, else that figure; without the option the mock answers `{ fee }` as before.
  
  The swap engine (protocol-swap2-core) builds an `ownGasEstimate` call's gas limit on it. Nothing to change for callers that read `fee`; an account implementation of your own can add `gas` to get the explicit limit for such swaps, and keeps the earlier behaviour without it.

## 0.9.0

### Minor Changes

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

## 0.8.0

### Minor Changes

- 0919427: A bridge leg's reviewed minimum is no longer held in decimals that only the provider reported.
  
  - `core`: `Swap2Options` gains an optional `toTokenDecimals`, the decimals of `toToken` on the destination chain when the swap catalog does not list it, as the app verified them.
  - `protocol-swap2-core`: the engine's `bridgeOut.destDecimals` is the asset catalog's value, else the caller's `toTokenDecimals`. A quote's `destDecimals` (for example LI.FI's `action.toToken.decimals`) is no longer used on its own. When both are present and disagree, the swap is refused before anything is signed. A `toTokenDecimals` that is not a whole number in 0..36 is refused. Catalog-listed destination tokens work as before and ignore `toTokenDecimals`.
  
  What to do: for a swap to a destination token the catalog does not list (for example a token the user added by address), read its decimals on the destination chain (`getTokenInfo` on that chain's account, or `inspectToken` from `@anywalletkit/tokens`) and pass them as `toTokenDecimals`. Without them, a Mayan bridge out of Solana to that token has no reviewed minimum and wallet-solana refuses it at signing (`bridge-min`). Other bridges and all catalog-listed routes are unaffected.

## 0.7.0

### Minor Changes

- 834c24d: A protocol module can no longer reach the private key. On a `Wallet` without `policies`, `getProtocol` handed the module the raw account, and `account.signer.key()` — private in TypeScript only — returned the 32-byte key, a copy of which outlived `dispose()`. Three layers now close it:
  
  - `kit`: a module always gets the restricted account. Without policies it is a wrapper with no rules: no limits, but the signer, internal helpers and the account's settings stay out of reach, as they did with `policies: {}`.
  - `core`: `LocalSigner` reads its key through a function of the module, not a method: nothing outside `@anywalletkit/core` can call it.
  - every chain account keeps its signer in a private field (`#signer`). The new `signerKind` field (`'seed' | 'key' | 'external'`) says what holds the key.
  
  **Breaking:** chain accounts (`WalletAccountEvm`, `WalletAccountSolana`, `WalletAccountTon`, `WalletAccountTron`, `WalletAccountBtc`, `WalletAccountNear`, `WalletAccountZcash`) no longer have a `signer` property, the app's own accounts included. Read `account.signerKind` instead of `account.signer.kind`; keep a reference to the `Signer` you injected if you need it.
  
  **Breaking:** a protocol module registered on a wallet without policies gets the policy wrapper instead of the raw account: it is a different object from `wallet.getAccount(chain)`, and writes through it are refused when they sign on another network than the module's chain.
  
  **Breaking:** `LocalSigner` has no `key()` method at runtime any more (it was private in TypeScript).

## 0.6.1

### Patch Changes

- eb14cb5: npm metadata: every package has a description and the `anywalletkit` keyword. The LI.FI, NEAR Intents, Omniston and THORChain packages had an empty description, so npm showed the README badge markdown in its place, and 24 packages were missing from a `keywords:anywalletkit` search. `pnpm pack:check` now refuses a package without either.

## 0.6.0

### Minor Changes

- f743c06: `externalSigner` verifies every signature against the signer's `publicKey` before returning it: ECDSA (compact and recoverable — a recoverable one must also recover to the key), BIP-340 schnorr (under the tweaked output key when a `tweak` is passed) and ed25519. A backend that answered with another key's signature, or bytes of the right length, used to get through: the chain rejected the transaction, or a recoverable signature named another sender. Such a result now throws `SignerError`.
- d82e140: Approval intents report what a signature really grants. Permit2 `PermitBatch` / `PermitBatchTransferFrom` list every token in the new `intent.approvals` (and are `unlimited` when any entry is); amounts are read with the signer's BigInt() rules, so `' 0x…'`, `'0X…'` and `'0b…'` spellings count; an amount the policies cannot read is reported as unlimited. Unlimited is now one SDK-wide threshold, type(uint128).max and above: core exports `UNLIMITED_ALLOWANCE` and `isUnlimitedAllowance`.

### Patch Changes

- f743c06: Derivation paths are parsed strictly and derivation leaves no key material behind. `parsePath` read segments with `parseInt`, so `1.9'`, `0x10'`, `1e3'` were taken as other indexes; a segment is now a plain decimal index below 2^31, and `'` / `h` mark hardened on both curves (secp256k1 used to go through @scure/bip32's own parser, which refused `h`). `deriveSecp256k1` derives step by step and wipes the master and every intermediate node; SLIP-10 `deriveEd25519` zeroes its HMAC outputs, parent keys, chain codes and input blocks. The keyring wipes the BIP-32 master it builds for a seed's fingerprint and the derived buffer behind an exported key.
- f743c06: `assertNameUnchanged` — the signing-time check that a name still points where it pointed when it was typed — now asks for a fresh resolution (`resolve(name, chain, { fresh: true })`). It went through the resolver's cache (ENS: 5 minutes), so a name re-pointed in between passed. `NameResolver.resolve` takes the optional `{ fresh }` (a caching resolver must bypass its cache for it), `nameResolvers` passes it on, and the ENS resolver honours it (the fresh answer then refreshes the cache).
- 398129f: Node 20 is no longer supported: `engines.node` is now `>=22`. Node 20 reached end of life in April 2026 and gets no security fixes, including the October 2026 release (Brotli decoder, `dns.resolve`, TLS hostname checks; fixed in 22.23.4, 24.22.1 and 26.12.1). CI tests on Node 22 and 24 and refuses to run on an unpatched Node.

## 0.5.0

### Minor Changes

- b08c01a: Token info: `TokenInfo` / `TokenFlag` types, an optional `getTokenInfo(token)` on read-only accounts (decimals, symbol, name, supply and holder-relevant flags read from the chain) and `NotATokenError` for an address that is not a token. `Swap2Options.fromTokenDecimals` carries the decimals of a source token outside the swap catalog.

### Patch Changes

- a354990: TON and NEAR `sign()` refuse a 32-byte message with `MessageIsTransactionError`: both chains sign transactions over a 32-byte digest (the V5R1 signing-cell hash, sha256(borsh(tx))), so a "message" of those bytes was a valid transaction signature the policies treated as harmless. TON accounts gain `signTonProof` and `signTonConnectData`, which build the TON Connect digests from the request and their own address; the kit treats both as message signatures. extension-kit's `tonProofMessage` / `tonSignDataMessage` are documented as verification helpers.

## 0.4.1

### Patch Changes

- 8aa911d: Audit 2026-10-25 (post-release), low findings L3–L7:
  
  - **backup-cloud (L3).** `iCloudKeychain().getOrCreate` runs one call at a time per keychain item, process-wide. Two at once (a double tap on "back up") both saw no key, both created one, and the second overwrote the key the first backup had just been sealed with, so that file no longer opened without its password. Each caller still gets its own copy of the key.
  - **keyring (L4).** `importMnemonic(phrase, { adoptId })` reads the id once and requires it to hold this phrase and passphrase (`{"type":"mnemonic",…}`). Before, the source took the id unread: the accounts' addresses came from the phrase passed in, while signatures used whatever the id held. A missing, different or unreadable secret is refused with `invalid-input`; a bad or taken id and a phrase already in the keyring are refused before that read (no prompt).
  - **extension-kit (L5).** `Vault.addPasskey` is refused (`invalid-input`) while the vault holds no secret. With nothing to prove the DEK against, any 32 bytes were sealed under the passkey, and every later passkey unlock handed out that wrong key.
  - **core (L6).** `assertNameUnchanged` compares addresses without case only on `eip155:*`. On other chains a case variant of a base58 address is another key, and it passed as "unchanged".
  - **networks (L7).** `rpcUrlsForSync` / `usesUserRpcSync` throw `NetworkError('not-loaded')` before `load()`. They answered from the builtin table, so a client built at cold start used public RPCs the user had turned off (`onlyOwnRpc`), and the review sheet called the RPC not custom. `listSync` / `getSync` still answer builtin-only before `load()`. A failed storage read no longer counts as an empty table: `load()` rejects and stays retryable, and no write runs on top of it (the next write used to replace the user's stored RPCs).

## 0.4.0

### Minor Changes

- 80d6451: No signing account outlives `WalletManager.dispose()`. Every chain manager awaited between its cache check and storing the account, so: an account whose build was in flight during `dispose()` was created afterwards with a live key (a child derived from an injected seed signer kept signing); concurrent `getAccount` calls for one path built two accounts and leaked the first; a signer-built manager handed out new accounts after `dispose()`. New protected `cachedAccount()` / `signerAccount()` in core build each account once, refuse after dispose, dispose an account finished late and a derived child that never became an account. All seven chain managers use them. `describeChainModule` checks the contract (one account under concurrent calls, none after dispose). Audit 2026-10-25, #3.
- 80d6451: `policies.maxFee` now holds for the transaction that is signed, not only for the quote. The kit compared the cap with `quoteSendTransaction` (an EVM estimate of 21 000 gas) while the account signed its own gas limit with headroom (25 200 gas), so a 22 000 000 wei cap let a 25 200 000 wei transaction through. New `WriteOptions { maxFee }` in core is an optional second argument of `sendTransaction`, `signTransaction` and `transfer`; every chain package checks the tighter of it and its configured `transactionMaxFee` / `transferMaxFee` on what it signs (`feeLimit()` helper), and the kit passes the tightest matching policy cap through it after the quote check. A write whose quote fits but whose signed worst case does not is now refused by the account after `confirm`, with the chain package's own error (EVM: `Error('Exceeded maximum fee cost…')`), not `PolicyViolationError`. Audit 2026-10-25, #4.

### Patch Changes

- 07db4c1: Audit 2026-10-25, findings 16 and 17.
  
  - **Number() on bigints.** A real ESLint now runs on every package (`pnpm lint`, in CI): typescript-eslint's `no-floating-promises`, `await-thenable`, `no-misused-promises`, and a local `no-number-bigint` rule (`Number(x)` of a bigint is lossy above 2^53 and garbage on Hermes above 2^63). Its 92 findings are fixed: values that come from outside are range-checked as bigints before they become numbers (a typed-data or transaction `chainId`, token `decimals` in tx-preview, ABI string lengths, protobuf field numbers in Tron, an RPC nonce in extension-kit, the Permit2 lockdown count in kit's policies, Mellow's asset count); sort comparators compare bigints exactly; panic codes print the bigint; display values go through `bigintToNumber`. A `chainId` that is not a safe integer is now refused by wallet-evm before signing (`UnsafeTransactionError`), and `describeTransaction` reports it as a chain mismatch.
  - **engines.** Every package declares `"engines": { "node": ">=20" }`.
  - **Peers.** `expo-modules-core` in `backup-cloud` and `secure-storage-react-native` is `^58.0.0` (Expo SDK 58, the version the native modules are tested on) instead of `*`.
- 80d6451: Seed bytes passed as a Node `Buffer` (or any view into a larger buffer) are now copied, not aliased. `Wallet`, `WalletManager` and `LocalSigner.fromSeed` took the copy with `.slice()`, which on a `Buffer` is a view sharing the caller's memory: zeroizing the input after construction changed every key derived later, and `dispose()` wiped the caller's bytes. New `copyBytes()` in core makes the independent copy; `sealBackup` copies byte secrets the same way and zeroizes its copy.

## 0.3.2

### Patch Changes

- 2975c93: README: an npm badge and an Install section (npm / pnpm / yarn, the peers to add, a link to the package on npm and to the release workflow that publishes it with provenance).

## 0.3.1

### Patch Changes

- 65c3bca: First release through npm trusted publishing: published from the release workflow over GitHub OIDC, with no npm token anywhere. No code change in this package beyond what its other changesets list.

## 0.3.0

### Minor Changes

- 4b6d97f: No secret is an object property anywhere. `Wallet` no longer keeps the seed phrase string: it turns the phrase into the 64-byte seed in the constructor, hands each chain manager a copy, and `dispose()` zeroizes it and refuses later calls; `new Wallet(seedBytes)` and managers built from seed bytes are accepted (copied). `LocalSigner` keys and seeds and `WalletManager` seeds live in module WeakMaps, so `console.log`, `JSON.stringify`, `util.inspect` and crash reporters see only public fields; `LocalSigner.toJSON()` is the public view. Accounts get leaf signers (`LocalSigner.leafFromSeed`, `deriveLeaf`) that hold only their own key, never a copy of the master seed. Before: `JSON.stringify(account)` contained the private key and the master seed, and `console.log(wallet)` printed the phrase. The conformance chain suite now walks every property reachable from a manager and an account and fails if a key, the seed or the phrase is found. Manager constructors take `string | Uint8Array | Signer`.

### Patch Changes

- e4083a3: npm metadata for the first public release: repository (with the package directory), homepage, bugs and publishConfig { access: public, provenance: true }; LICENSE inside every package; READMEs for core, conformance, protocol-swap2-core, swap2-assets and tx-preview-evm; descriptions for protocol-swap2-core and swap2-assets.

## 0.2.0

### Minor Changes

- bd4ea91: `bigintToNumber` / `bigintToUnits` in core: BigInt → Number that stays correct on engines whose multi-limb conversion is broken (Hermes on Linux x64 returns 3·2^64 for `Number(2n ** 64n)`). Aave rates and health factors, Morpho utilization / health / LTV / fees and the router's quote USD values now convert through it.
- 386615c: `NameResolver` interface (`resolve(name, chain)`, forward-verified `reverse`, `avatar`, `supports`), `NameError` codes, `ResolvedName` with warnings, `nameResolvers([...])` to stack resolvers, `assertNameUnchanged` for the signing-time check, `isNameLike`. Conformance gains `namesSuite`.

### Patch Changes

- 82464d8: `WalletManager` keeps the 64-byte seed, never the mnemonic string: a phrase passed to a constructor is stretched there and dropped (strings cannot be zeroized, `Uint8Array`s can). Chain managers read it through `seedBytes()`; the base `dispose()` zeroizes it.

## 0.1.0

### Minor Changes

- First versioned release of the SDK: every package leaves 0.0.1 / its earlier 0.1.x. From here on versions move only through changesets, and every vendored build carries the commit it was built from (`anywalletkit` field in package.json, `manifest.json` next to the tarballs).
