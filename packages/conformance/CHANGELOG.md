# @anywalletkit/conformance

## 0.7.0

### Minor Changes

- 27f804e: An account's fee quote can report the gas units it prices. `IWalletAccountReadOnly.quoteSendTransaction` answers `{ fee, gas? }`: `gas`, where the chain counts gas, is the transaction's own gas limit, else the network's estimate of it without headroom. wallet-evm reports it from `quoteSendTransaction` and `quoteTransfer` (new exported type `EvmFeeQuote`); the fee is unchanged. Other chain packages leave it out. `createMockAccount({ gas })` (conformance) makes the mock's quotes report it: the call's own `gasLimit`, else that figure; without the option the mock answers `{ fee }` as before.
  
  The swap engine (protocol-swap2-core) builds an `ownGasEstimate` call's gas limit on it. Nothing to change for callers that read `fee`; an account implementation of your own can add `gas` to get the explicit limit for such swaps, and keeps the earlier behaviour without it.

### Patch Changes

- Updated dependencies [27f804e]
  - @anywalletkit/core@0.10.0

## 0.6.1

### Patch Changes

- Updated dependencies [0d51c25]
- Updated dependencies [fb01615]
  - @anywalletkit/core@0.9.0

## 0.6.0

### Minor Changes

- 9b38294: The swap2 behaviour suite runs Permit2 signature-transfer swaps. `createMockAccount({signTypedData: true})` exposes a recording `signTypedData` (answers `MOCK_TYPED_DATA_SIGNATURE`). For a plan whose call carries `permit2Transfer`, the suite checks that the permit is Permit2's transfer of exactly the input of the source token to the declared contract the plan calls, that exactly that permit is signed once, and that the call goes out as the reviewed calldata with that signature appended — nothing else.

## 0.5.1

### Patch Changes

- Updated dependencies [543598d]
  - @anywalletkit/tx-preview-evm@0.5.1

## 0.5.0

### Minor Changes

- d50c2da: `describeProtocolBehaviour` now checks who a swap plan's source call pays and which contracts it calls, not only the plan's own recipient fields and approvals. Two new fixture fields: `callTargets` (contracts the source call may go to; the declared `spender` and `sourceToken` count already) and `decode(source)` (the fixture's own reading of router calldata or a typed order, returning every address the output or refund goes to). `decode` is required whenever the source is a contract call that is not a plain token or native transfer, and for typed orders; each address it returns must be own or the declared deposit address. tx-preview's `contract-unknown`, `native-value`, `approval-unparsed` and `calldata-undecodable` warnings now fail the suite. Module authors: add `callTargets` and a `decode` to your behaviour fixtures (see the swap2 modules' tests in this repository for examples); a fixture without them now fails.

### Patch Changes

- 5ca3652: `describeProtocolBehaviour` now checks TRC-20 `approve` / `increaseAllowance` calldata inside a Tron call the same way it checks approvals on EVM. The spender must be declared (`spender`, `callTargets` or the source token), the allowance must be below the unlimited threshold and no more than the input, and the arguments must be readable. Before, a Tron call to the declared source token that approved an undeclared spender for the maximum passed the suite. Module authors whose Tron fixtures approve inside the source call must declare that spender and approve exactly the input.
- ae0a4f3: `describeProtocolBehaviour` now also reads `increaseApproval(address,uint256)` (selector `0xd73dd623`, the older StandardToken name) as an approval inside a Tron call, the same as tx-preview and the kit already do, so it is held to the declared-spender and input-amount rules. The `0x` prefix of Tron call data is now matched case-insensitively, and call data that is not hex fails the suite instead of skipping the approval check. Module authors whose Tron fixtures approve via `increaseApproval` must declare that spender and approve exactly the input; fixtures must carry hex call data.
- db06503: `describeProtocolBehaviour` now applies `callTargets` to calls on chains that tx-preview does not read, such as Tron or TON. A source call into a contract that is not declared (`callTargets`, the spender, the source token, the deposit address or an own address) fails the suite, with or without native value, as it already did on EVM. Before, such a call only had to satisfy the fixture's `decode`. Module authors with a Tron or TON `call` plan must list its contract in `callTargets`. The suite's own tests now also cover unreadable calldata, unparsed permits and typed orders.
- Updated dependencies [d6632b9]
- Updated dependencies [0919427]
- Updated dependencies [02aa3f6]
- Updated dependencies [89c4ad1]
- Updated dependencies [1de4a34]
  - @anywalletkit/tx-preview-evm@0.5.0
  - @anywalletkit/core@0.8.0

## 0.4.6

### Patch Changes

- Updated dependencies [834c24d]
- Updated dependencies [eb628a8]
  - @anywalletkit/core@0.7.0
  - @anywalletkit/tx-preview-evm@0.4.0

## 0.4.5

### Patch Changes

- Updated dependencies [c59c8cc]
  - @anywalletkit/tx-preview-evm@0.3.0

## 0.4.4

### Patch Changes

- b1350b4: Every type a public signature uses is exported, so the API reference documents it and apps can name it: the provider config types (`LifiSwap2Config`, `BalancerSwap2Config`, `NearIntentsSwap2Config`, `FyndSwap2Config`, …), the explorer client options in history-evm (`EtherscanClientOptions`, `AlchemyClientOptions`, `BlockscoutClientOptions`), `Swap2ExecutionPhase`, the Omniston client shapes, and the row / view types the chain packages already expose through their methods. Type-only additions, plus the account-meta role constants of native SOL staking (`READONLY`, `WRITABLE`, …). Renames on export: Aave and Morpho activity `Action` → `AaveActivityAction` / `MorphoActivityAction`; conformance `ProtocolCtor` / `WriteProtocolCtor`; history-evm `RawRow`.
- eb14cb5: npm metadata: every package has a description and the `anywalletkit` keyword. The LI.FI, NEAR Intents, Omniston and THORChain packages had an empty description, so npm showed the README badge markdown in its place, and 24 packages were missing from a `keywords:anywalletkit` search. `pnpm pack:check` now refuses a package without either.
- Updated dependencies [eb14cb5]
  - @anywalletkit/core@0.6.1

## 0.4.3

### Patch Changes

- eec3745: The activity suite checks that `describeActivity` neither sends nor signs: it looked at `sent` only, so a module that signed something while describing a transaction passed. Every fixture run and the purity check now refuse any `sign*` / `send*` / `transfer` call on the account.
- d82e140: `policies.maxFee` now reaches Tron's `signRaw` (second argument), an account's `revokeDelegation` (its only argument) and swap2's `sendSerializedTransaction` hook (third argument) as `{ maxFee }`, and the hook / approvals types say so. Under a fee cap, a write that pays a fee but cannot take one (NEAR `signBuilt`, Solana `signCompiled` / `signTransactionMessage`, name-guarded helpers) is refused instead of signed unchecked; off-chain signatures (messages, typed data, permits) are not affected. The conformance mock records the hook's options.
- 398129f: Node 20 is no longer supported: `engines.node` is now `>=22`. Node 20 reached end of life in April 2026 and gets no security fixes, including the October 2026 release (Brotli decoder, `dns.resolve`, TLS hostname checks; fixed in 22.23.4, 24.22.1 and 26.12.1). CI tests on Node 22 and 24 and refuses to run on an unpatched Node.
- Updated dependencies [f743c06]
- Updated dependencies [f743c06]
- Updated dependencies [d82e140]
- Updated dependencies [f743c06]
- Updated dependencies [398129f]
- Updated dependencies [eec3745]
  - @anywalletkit/core@0.6.0
  - @anywalletkit/tx-preview-evm@0.2.0

## 0.4.2

### Patch Changes

- Updated dependencies [b08c01a]
- Updated dependencies [a354990]
  - @anywalletkit/core@0.5.0

## 0.4.1

### Patch Changes

- Updated dependencies [8aa911d]
  - @anywalletkit/core@0.4.1

## 0.4.0

### Minor Changes

- 67df727: `describeProtocolModule` now catches a read or quote that signs. The check used to look only at `sent` and swallowed every error, so a quote that called `sign`, or `signTypedData` (which the recording mock does not have, so it threw), passed. Reads now run on an account wrapped by the new `watchSigning()`, and any `sign*` / `send*` / `transfer*` / `approve*` / `broadcast*` / `revoke*` call fails the suite, even when the quote then throws. The new `mustResolve` option lists reads whose sample must succeed (an error fails the suite) for modules with fixture-backed accounts. Audit 2026-10-25, finding 14.
- 80d6451: No signing account outlives `WalletManager.dispose()`. Every chain manager awaited between its cache check and storing the account, so: an account whose build was in flight during `dispose()` was created afterwards with a live key (a child derived from an injected seed signer kept signing); concurrent `getAccount` calls for one path built two accounts and leaked the first; a signer-built manager handed out new accounts after `dispose()`. New protected `cachedAccount()` / `signerAccount()` in core build each account once, refuse after dispose, dispose an account finished late and a derived child that never became an account. All seven chain managers use them. `describeChainModule` checks the contract (one account under concurrent calls, none after dispose). Audit 2026-10-25, #3.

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
  - @anywalletkit/tx-preview-evm@0.1.4

## 0.3.2

### Patch Changes

- 2975c93: README: an npm badge and an Install section (npm / pnpm / yarn, the peers to add, a link to the package on npm and to the release workflow that publishes it with provenance).
- Updated dependencies [2975c93]
  - @anywalletkit/core@0.3.2
  - @anywalletkit/tx-preview-evm@0.1.3

## 0.3.1

### Patch Changes

- 65c3bca: First release through npm trusted publishing: published from the release workflow over GitHub OIDC, with no npm token anywhere. No code change in this package beyond what its other changesets list.
- Updated dependencies [65c3bca]
  - @anywalletkit/core@0.3.1
  - @anywalletkit/tx-preview-evm@0.1.2

## 0.3.0

### Minor Changes

- 4b6d97f: No secret is an object property anywhere. `Wallet` no longer keeps the seed phrase string: it turns the phrase into the 64-byte seed in the constructor, hands each chain manager a copy, and `dispose()` zeroizes it and refuses later calls; `new Wallet(seedBytes)` and managers built from seed bytes are accepted (copied). `LocalSigner` keys and seeds and `WalletManager` seeds live in module WeakMaps, so `console.log`, `JSON.stringify`, `util.inspect` and crash reporters see only public fields; `LocalSigner.toJSON()` is the public view. Accounts get leaf signers (`LocalSigner.leafFromSeed`, `deriveLeaf`) that hold only their own key, never a copy of the master seed. Before: `JSON.stringify(account)` contained the private key and the master seed, and `console.log(wallet)` printed the phrase. The conformance chain suite now walks every property reachable from a manager and an account and fails if a key, the seed or the phrase is found. Manager constructors take `string | Uint8Array | Signer`.
- 6568e08: Renames: the base of every swap2 error is now `Swap2Error`; the pinned derivation vectors are exported as `derivationVectors` and shipped as `vectors/derivation.json` (values unchanged). The approvals module drops its policy-engine rule set and its `Policy` / `PolicyRule` / `PolicyContext` types — the kit's policies treat revokes as `kind: 'revoke'` on their own; `isRevokeCalldata` and `isUnlimitedAmount` stay. THORChain's default `clientId` is `anywalletkit`.
- 6a78e14: New provider `@anywalletkit/protocol-swap2-jupiter`: same-chain Solana swaps through Jupiter's Swap API V2 Router path (`GET /swap/v2/build`, Metis routing, no Jupiter swap fee; keyless at 0.5 RPS or an `apiKey` sent as `x-api-key`). Nothing from the API is used unchecked: only Jupiter v6 and token / system / ATA / compute-budget instructions, the taker as the only signer, no tip, and the swap instruction's own arguments (`route_v2` / `shared_accounts_route_v2`) decoded — input amount, quoted output, slippage and a zero platform fee must equal the request. The v0 transaction is assembled locally with the response's lookup tables; the compute budget is ours (limit = 1.2× a simulation when `rpcUrls` is given, price capped by `maxComputeUnitPrice`). The account executes it through its serialized-transaction guard and its own RPC.
  
  `wallet-solana`: the serialized-transaction guard counts the wallet's own wrapped-SOL token accounts as its SOL. Aggregator routes close the wallet's wSOL account, which also unwraps wSOL the wallet already held; that used to be refused as a token drain (live 2026-10-23: every large mainnet wallet probed held some wSOL), and a SOL output could not tell the wallet's own unwrapped wSOL from swap proceeds — now both are exact.
  
  `conformance`: `createMockAccount({serialized: true})` exposes swap2's `sendSerializedTransaction` hook; the swap2 behaviour suite checks serialized legs (the fixture's `serialized` decoder must accept what would be signed, and the account must execute exactly the reviewed bytes with the engine's balance expectation).

### Patch Changes

- e4083a3: npm metadata for the first public release: repository (with the package directory), homepage, bugs and publishConfig { access: public, provenance: true }; LICENSE inside every package; READMEs for core, conformance, protocol-swap2-core, swap2-assets and tx-preview-evm; descriptions for protocol-swap2-core and swap2-assets.
- Updated dependencies [5d7976e]
- Updated dependencies [4b6d97f]
- Updated dependencies [e4083a3]
- Updated dependencies [87f9823]
  - @anywalletkit/tx-preview-evm@0.1.1
  - @anywalletkit/core@0.3.0

## 0.2.0

### Minor Changes

- 386615c: `NameResolver` interface (`resolve(name, chain)`, forward-verified `reverse`, `avatar`, `supports`), `NameError` codes, `ResolvedName` with warnings, `nameResolvers([...])` to stack resolvers, `assertNameUnchanged` for the signing-time check, `isNameLike`. Conformance gains `namesSuite`.
- e0edbf6: `zcash` joins the keyring chains (`m/44'/133'/0'/0/i`, WIF or hex key import) and the conformance vectors (three seeds × five accounts, keys cross-checked with viem, address encoding with Blockchair).

### Patch Changes

- Updated dependencies [bd4ea91]
- Updated dependencies [386615c]
- Updated dependencies [82464d8]
  - @anywalletkit/core@0.2.0

## 0.1.0

### Minor Changes

- First versioned release of the SDK: every package leaves 0.0.1 / its earlier 0.1.x. From here on versions move only through changesets, and every vendored build carries the commit it was built from (`anywalletkit` field in package.json, `manifest.json` next to the tarballs).

### Patch Changes

- Updated dependencies
  - @anywalletkit/core@0.1.0
  - @anywalletkit/tx-preview-evm@0.1.0
