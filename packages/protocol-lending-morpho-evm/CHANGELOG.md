# @anywalletkit/protocol-lending-morpho-evm

## 0.4.2

### Patch Changes

- Updated dependencies [27f804e]
  - @anywalletkit/core@0.10.0

## 0.4.1

### Patch Changes

- Updated dependencies [0d51c25]
- Updated dependencies [fb01615]
  - @anywalletkit/core@0.9.0

## 0.4.0

### Minor Changes

- 1d3160d: Supplies and deposits check the dead-deposit rule that Morpho's own SDK applies (morpho-sdk 9.2.0), on the target only. A Blue market must hold at least 1e9 supply shares at `0x…dEaD` (`Morpho.position(id, 0x…dEaD)`). A Vault V1 or V2 must hold at least 1e9 shares there (`balanceOf`). A Vault V2's dead shares must also be worth at least 1e6 base units (`convertToAssets`), and its share price must be above 1 / (10 × virtualShares). Without a dead deposit, a nearly empty market or vault can have its share price inflated, so the next depositor's assets round down to nothing. New: `getDeadDeposit()` on both classes, `MorphoDeadDepositError`, `DEAD_ADDRESS`, `MIN_DEAD_SHARES`, `MIN_VAULT_V2_DEAD_ASSETS`, `evaluateDeadDeposit`, and the config option `allowWithoutDeadDeposit`. Withdrawals, collateral, borrows and repayments are not gated by the rule.
  
  Target only: the market or vault being supplied is checked. Morpho's SDK also walks the markets a vault can allocate to (a Vault V1's withdraw queue, a Vault V2's capped allocations and liquidity market). This module does not, and the README explains why. Do not assume full parity with the SDK's vault checks.
  
  `verify:live` treats a target that fails the rule as third-party state. It prints a `WARN deadDeposit FAILED (third-party state …)` line, which the canary reports as a warning, and exits 0, as long as the supply quote is refused with `MorphoDeadDepositError`. If the quote goes through or the read fails, the run still fails.
  
  **Breaking:** `supply` / `quoteSupply` into a market or vault that fails the rule now throws `MorphoDeadDepositError` (`code: 'InsufficientDeadDeposit'`, with `reason`, `observed`, `required`) before anything is approved or sent. Pass `allowWithoutDeadDeposit: true` to proceed anyway. On 2026-11-04, the listed targets this refuses were: idle markets (no collateral token) on every chain; HyperEVM wstHYPE/USDC 0xf5d30dcd…; three Ethereum V1 vaults (SwissBorg Morpho USDC, Steakhouse Ethena USDtb, Flagship USDT); and two cbBTC Vault V2s whose dead shares are worth a few hundred sats (Base Moonwell Frontier cbBTC, Monad Hyperithm cbBTC Apex).

### Patch Changes

- 1d3160d: Unichain: Vault V2 vaults are recognised. The preset now pins Unichain's VaultV2Factory `0xC9b34c108014B44e5a189A830e7e04c56704a0c9`. It is listed on docs.morpho.org, and on-chain its bytecode is the same as the Base and Katana factories. Before this, every Unichain Vault V2 failed the factory check and was refused unless `allowUnverifiedVault` was passed.
  
  `MorphoApi.listVaults` now lists Vault V2 vaults. It used to query `vaultV2s(where: VaultV2Filters)`, but the API's filter type is `VaultV2sFilters`. The API rejected the query ('Unknown type "VaultV2Filters"'), and a catch-all dropped the error, so only Vault V1s were ever returned. A failed V2 query now throws instead of silently shortening the list. On 2026-11-04 the fixed query finds 121 listed V2 vaults on Ethereum and 33 on Base. A listed vault is not necessarily depositable: one that fails the dead-deposit rule stays listed (the API has no such field), and `quoteSupply` / `supply` refuse it with `MorphoDeadDepositError` before any approval.

## 0.3.1

### Patch Changes

- Updated dependencies [0919427]
  - @anywalletkit/core@0.8.0

## 0.3.0

### Minor Changes

- 76bc4db: A market configured by its 32-byte id checks the RPC's `idToMarketParams` answer: `marketId(params)` must equal the configured id, or every read and write on that instance is refused before anything is approved or sent. Morpho picks the market from the params in the calldata, so before, a hostile or user-added RPC could answer with its own market's params (same loan token, its own oracle) and take the supplied assets or collateral.
  
  **Breaking:** an RPC whose `idToMarketParams` answer does not hash to the configured id now makes `getMarket`, `getPosition`, the quotes and every write throw `MorphoError` ("… hash to … refusing them"). Real markets are unaffected: their params always hash to their id.

### Patch Changes

- Updated dependencies [834c24d]
  - @anywalletkit/core@0.7.0

## 0.2.10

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

## 0.2.9

### Patch Changes

- b1350b4: Every type a public signature uses is exported, so the API reference documents it and apps can name it: the provider config types (`LifiSwap2Config`, `BalancerSwap2Config`, `NearIntentsSwap2Config`, `FyndSwap2Config`, …), the explorer client options in history-evm (`EtherscanClientOptions`, `AlchemyClientOptions`, `BlockscoutClientOptions`), `Swap2ExecutionPhase`, the Omniston client shapes, and the row / view types the chain packages already expose through their methods. Type-only additions, plus the account-meta role constants of native SOL staking (`READONLY`, `WRITABLE`, …). Renames on export: Aave and Morpho activity `Action` → `AaveActivityAction` / `MorphoActivityAction`; conformance `ProtocolCtor` / `WriteProtocolCtor`; history-evm `RawRow`.
- Updated dependencies [eb14cb5]
  - @anywalletkit/core@0.6.1

## 0.2.8

### Patch Changes

- 9e4bcd2: Morpho Vault V2 supply and withdraw work. V2 answers 0 from `maxDeposit` / `maxMint` / `maxWithdraw` / `maxRedeem` for every address (verified on Base on the Steakhouse High Yield USDC V2 vault), so every V2 deposit was refused as "deposits are closed" and every V2 withdrawal as "only 0 withdrawable". For V2 the module now reads the transfer gates (`canReceiveShares` + `canSendAssets` on the way in, `canSendShares` + `canReceiveAssets` on the way out; a closed one is refused with `CannotReceiveShares` / `CannotSendAssets`) and leaves caps and liquidity to the `eth_call` proof it already runs before sending. `getPosition().withdrawable` on V2 is the whole position when redeeming it simulates cleanly, else the vault's idle assets. V1 is unchanged.
- 398129f: Node 20 is no longer supported: `engines.node` is now `>=22`. Node 20 reached end of life in April 2026 and gets no security fixes, including the October 2026 release (Brotli decoder, `dns.resolve`, TLS hostname checks; fixed in 22.23.4, 24.22.1 and 26.12.1). CI tests on Node 22 and 24 and refuses to run on an unpatched Node.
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

- bd4ea91: `bigintToNumber` / `bigintToUnits` in core: BigInt → Number that stays correct on engines whose multi-limb conversion is broken (Hermes on Linux x64 returns 3·2^64 for `Number(2n ** 64n)`). Aave rates and health factors, Morpho utilization / health / LTV / fees and the router's quote USD values now convert through it.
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
