# RFC 0001: implementation brief

What this pull request already contains, and what each later step needs: the files to add or change, with the shape of the code. The design and its sources are in [`../0001-pqai-hash-signatures.md`](../0001-pqai-hash-signatures.md).

## 1. What is in this pull request

Everything here is Step 1 of the roadmap. Nothing touches mainnet funds, and the two new packages are `private` (not published).

| Path | What it is | Tests |
|---|---|---|
| `packages/core/src/pq-signer.ts` | `PqSigner`, `PqAlgorithm`, `pqAssumption`, `externalPqSigner`. The only change to an existing package: one new file and one export line. | `packages/core/test/pq-signer.test.ts` (6) |
| `packages/pq-hash/src/lean-sphincs.ts` | leanSPHINCS key generation, signing and verification in TypeScript | `tests/lean-sphincs.test.ts` (11): the 5 EthLib vectors byte for byte, 515 permutations per verification, bit flips refused |
| `packages/pq-hash/src/signer.ts` | `LeanSphincsSigner` (secret outside the object, verify before release, zeroize) and `externalLeanSphincsSigner` (for a native module, HSM or backend) | `tests/signer.test.ts` (15) |
| `packages/pq-hash/src/derive.ts` | `hbkdRoot`, `hbkdStatelessSeed`, `derivePqSecretSeed`, `LEAN_SPHINCS_KEY_TYPE`: keys from the existing BIP-39 seed as ERC-8499 derives them (HKDF-SHA512, no BIP-32, no purpose number). leanSPHINCS under a draft key type that says `draft` and `testnet` | `tests/signer.test.ts`: the ERC's own vectors (roots, stateless seeds, SLH-DSA seeds, rejected inputs); the leanSPHINCS values computed independently with Python's `hmac` |
| `packages/pq-hash/src/testnets.ts` | The testnet lock: `PQ_TESTNET_ONLY`, `PQ_TESTNET_CHAINS`, `assertPqTestnet`. Both signers and `commitBindings` call it | `tests/testnets.test.ts` (8): every catalog mainnet refused, the list equal to the SDK's default testnets, a digest's chain read from the digest |
| `packages/pq-hash/src/digest.ts` | `pqDigest`: 32 bytes bound to a domain, a chain, an account and a nonce | `tests/digest-commitment.test.ts` (7) |
| `packages/pq-hash/src/commitment.ts` | `commitBindings`, `verifyBinding`: one root for all address-to-key bindings | same file |
| `packages/pq-hash/vectors/lean-sphincs.json` | The reference vectors, with their source commit and file hashes | |
| `packages/bunker/src/*` | `sealability`, `ExposureLedger`, `scanExposure`, `evmNonceProbe`, `nextSealedIndex`, `bunkerPolicies` | `tests/bunker.test.ts` (13), through the kit's real `applyPolicies` |
| `examples/pqai/` | Each step as running code, with `#region` blocks for the docs | `test/pqai.test.ts` (5) |
| `examples/hermes-smoke/pq-hash.ts` | leanSPHINCS verification, derivation and the digest inside the Hermes VM | part of `pnpm test:hermes` |
| `scripts/check-pack.mjs`, `package.json` | The two packages listed as unreleased; the example added to `test:examples` | |
| `.changeset/pq-signer-interface.md` | Minor bump of `@anywalletkit/core` | |

Run it:

```bash
pnpm install && pnpm build
```

```bash
pnpm --filter @anywalletkit/core --filter @anywalletkit/pq-hash --filter @anywalletkit/bunker --filter @anywalletkit/example-pqai test
```

```bash
pnpm test:hermes
```

## 2. Step 1, what is left

### 1a. Bunker mode

Done here: the ledger, the sealability table, the scan with an EVM probe, the policies, the sweep target.

| File | Change |
|---|---|
| `packages/kit/src/policies.ts` | Add `'bunker'` to `PolicyViolationError['policy']`, so the kit's own error type carries bunker refusals (today `bunkerPolicies` throws its own `BunkerViolationError` from `confirm`). Add `bunker?: { rule, message }` to `WriteIntent`, so a `warn`-mode confirm screen gets the warning with the intent instead of through `onWarning`. |
| `packages/kit/src/wallet.ts` | Optional sugar: `new Wallet(signer, { bunker: { ledger, protect, … } })`. |
| `packages/bunker/src/probes/btc.ts`, `zcash.ts`, `tron.ts`, `ton.ts` (new) | One `ExposureProbe` per family: any spent output from the address (Bitcoin, Zcash), any outgoing transaction (Tron), a deployed wallet contract (TON). Each takes the chain package's own provider, as `evmNonceProbe` takes a JSON-RPC function. |
| `packages/walletconnect-ton/src/*` | Record a `dapp-session` entry when a TON Connect session hands out the public key, and refuse the session for a protected account. |
| `packages/extension-kit/src/signing.ts` | A site's signature request for a protected account is refused before the popup opens. |
| `packages/conformance/src/bunker-suite.ts` (new) | `describeBunker`: the refusal matrix and the write-ahead rule, as a suite any chain package can run. |
| `apps/docs` | A "Bunker mode" guide rendering the `#region` blocks of `examples/pqai`. |

### 1b. The leanSPHINCS signer

Done here: the scheme, the signer, the derivation.

| File | Change |
|---|---|
| `packages/pq-hash-react-native/` (new) | The native signer. `ios/` and `android/` wrap one C file (Keccak-f and the scheme); `src/index.ts` exports `nativeLeanSphincsSigner(publicKey, keyRef)`, which is `externalLeanSphincsSigner` over the native call, so TypeScript verifies every native signature. Built like `secure-storage-react-native` (Expo module). Needs the maintainers' decision on native code outside storage packages (RFC Q5). |
| `packages/pq-hash/src/lean-sphincs.ts` | `leanSphincsSignAsync(seed, message, { topTree, yieldEvery })` for the extension's service worker: the same loop, yielding to the event loop every N permutations. |
| `packages/pq-hash/src/slh-dsa.ts` (new) | SLH-DSA-SHA2-128s through `@noble/post-quantum`, pinned exactly: the second lock on Solana (RFC 8.2). |
| `packages/keyring/src/keyring.ts` | `AccountMeta.pq` and `KeyringState.version: 2` with a migration (below). |
| `packages/conformance/vectors/derivation.json` | A `pq` section: seed → secret seed → public key for `abandon … about`, indexes 0–4, every chain family. |
| `packages/conformance/src/pq-signer-suite.ts` (new) | `describePqSigner`, run against both the TypeScript and the native signer. |
| CI | Cross-check against the Rust reference (`@kevaundray/lean-pq`) on random messages. |

Keyring metadata (public values only):

```ts
// packages/keyring/src/keyring.ts
export interface PqKeyMeta {
  algorithm: PqAlgorithm            // 'lean-sphincs'
  version: string                   // 'lean-sphincs/v0+c4474ed'
  derivation: 'HBKD/v1'             // ERC-8499's version
  keyType: string                   // 'docs.anywallet.tech/lean-sphincs/draft-0-testnet' until a proposal defines the final one
  account: number                   // the ERC-8499 account of the key: one key for every chain
  publicKey: string                 // hex, 32 bytes: generated once (0.3 s), then read from here
  /** The account or vault this key controls on each chain, once one exists (Steps 2 and 3). */
  addresses?: Partial<Record<ChainKey, string>>
}
export interface AccountMeta {
  // …existing fields
  pq?: PqKeyMeta
}
export interface KeyringState { version: 2 /* was 1; load() upgrades 1 → 2 by adding nothing */ }
```

### 1c. One key per account, and the commitment

Done here: `commitBindings` / `verifyBinding`, and `commitAccounts` in the example.

| File | Change |
|---|---|
| `packages/keyring/src/keyring.ts` | `pqBindings(): PqBinding[]` over every account and chain, read from `AccountMeta.pq`. |
| `packages/wallet-evm/src/account.ts` | No change. Publishing the root is an ordinary transaction with 32 bytes of calldata, sent from an account that is already exposed. The docs show it. |

## 3. Step 2: Ethereum's leanSPHINCS account

**Starts when** the standard leanSPHINCS account is published (RFC 6.1). The signing side is ready: `signForLeanAccount` in the example is the whole call.

| File | Change |
|---|---|
| `packages/wallet-evm/src/pq-account.ts` (new) | `PqEvmAccount implements IWalletAccount`. Address = the account contract's address. `sendTransaction` asks the transport for the hash to sign, signs it with the `PqSigner` (passing the transaction's own chain id as `chain`), hands the signature back. The address builder calls `assertPqTestnet(chain)` first, so no mainnet address is ever computed from a draft key. |
| `packages/wallet-evm/src/pq-transport.ts` (new) | The interface below, and one implementation per way of getting a transaction on-chain. |
| `packages/wallet-evm/src/frame-tx.ts` (new) | EIP-8141 frame-transaction encoding, byte-checked against execution-specs fixtures. Only once the format is final. |
| `packages/wallet-evm/src/manager.ts` | `getPqAccount(index, pqSigner)`. |
| `packages/kit/src/policies.ts` | `WriteIntent.pq?: { algorithm, version, assumption }`; `Policies.requireHashBased` (default true); a new `WriteKind` `'setCode'` for the irreversible `SETCODEFROM` migration, which always needs `confirm`. |
| `packages/tx-preview-evm/src/*` | Decode frames: which frame calls what, and who pays. |
| `packages/networks/src/types.ts` | `features?: { leanSphincsAccount?: boolean; frameTx?: boolean; setCodeFrom?: boolean }` per network, off by default. |
| `packages/extension-kit/src/signing.ts` | Keep refusing code-setting requests that come from sites. |

```ts
// packages/wallet-evm/src/pq-transport.ts
export interface PqEvmTransport {
  /** The 32 bytes the leanSPHINCS key signs for `calls`, plus whatever the transport needs to finish. */
  prepare(account: string, calls: EvmCall[], options: { maxFee?: bigint }): Promise<{ hash: Uint8Array; fee: bigint; draft: unknown }>
  /** Attach the 7,740-byte signature and submit. */
  submit(draft: unknown, signature: Uint8Array): Promise<{ hash: string }>
}
// Implementations, each behind a network feature flag:
//   beforeHegota  : what the standard account specifies (not public yet)
//   frameTx       : EIP-8141, with the account's VERIFY code or the native scheme
//   aggregated    : EIP-8288, no wallet-side difference
```

```ts
// packages/wallet-evm/src/pq-account.ts
async sendTransaction(tx: unknown, options?: WriteOptions): Promise<TransferResult> {
  const { hash, fee, draft } = await this.transport.prepare(this.address, toCalls(tx), options ?? {})
  const signature = await this.signer.sign(hash, { context: 'evm-frame' })   // verified before release
  return { hash: (await this.transport.submit(draft, signature)).hash, fee }
}
```

Migration flows, each one function in `packages/wallet-evm/src/pq-migrate.ts` (new):

| Flow | Trigger (RFC 13) | What it sends |
|---|---|---|
| `deployLeanAccount(pqSigner)` | 2a | Deploys the standard account with public key `Q`. |
| `sweepToLeanAccount(account, leanAddress)` | 2a | With Bunker mode: the one transaction a sealed address ever signs. `leanAddress` is added to `isSealedDestination`. |
| `replaceMultisigOwner(safe, owner, leanAddress)` | 2a | Swaps an ECDSA owner for that owner's leanSPHINCS account. |
| `migrateInPlace(account, pqSigner)` | 2c | One ECDSA transaction that stores `Q` and calls `SETCODEFROM`. Irreversible: write kind `'setCode'`. |
| `rotateKey(leanAccount, nextSigner)` | any | Replaces `Q` with the key of the next unused ERC-8499 `account`. |

## 4. Step 3: leanSPHINCS on Tron, Solana, TON and NEAR

**Starts when** a reference vault for a chain passes the EthLib vectors on that chain's testnet (RFC 7.3). The SDK holds no contract code; it pins the vault by code hash.

The signing side is ready: `signVaultCall` in the example builds the digest and the signature, and `vaultWouldAccept` is the check a vault performs.

| File | Change |
|---|---|
| `packages/wallet-tron/src/pq-vault.ts`, `wallet-solana/…`, `wallet-ton/…`, `wallet-near/…` (new) | `PqVaultAccount implements IWalletAccount` per chain: reads the vault's nonce and key, builds the payload in the chain's own encoding, signs `pqDigest(...)`, submits through a relayer. The vault address builder calls `assertPqTestnet(chain)` first. |
| `packages/pq-hash/src/digest.ts` | Freeze the digest layout once the vault specification exists (it is marked provisional). |
| `packages/wallet-solana/src/chunked-writer.ts` (new) | Writes 7,740 bytes to a buffer account in several transactions, then calls the vault. Also used for SLH-DSA recovery-key registration. |
| `packages/tx-preview-solana/src/*` | Decoders for the vault program and the recovery-key program. |
| `packages/conformance/src/pq-vault-suite.ts` (new) | `describePqVault`: vectors accepted, bit flips and replays refused, rotation, pinned code hash. |
| `packages/networks/src/types.ts` | `features.leanVault?: { codeHash: string }` per network. |
| Separate repository | The reference vaults: EVM/Tron bytecode, a Solana program, a TON contract, a NEAR contract. |

```ts
// The same shape on every chain; only `encode` and `relay` differ.
export interface PqVault {
  chain: string                      // CAIP-2
  address: string                    // the vault account
  codeHash: string                   // must equal the pinned one, or the account refuses to sign
  publicKey(): Promise<Uint8Array>   // Q, read from the chain
  nonce(): Promise<bigint>
}

async function execute(vault: PqVault, signer: PqSigner, payload: Uint8Array, relay: (payload: Uint8Array, signature: Uint8Array) => Promise<string>): Promise<string> {
  const digest = pqDigest({ domain: 'vault', chain: vault.chain, account: vault.address, nonce: await vault.nonce(), payload })
  return relay(payload, await signer.sign(digest, { context: 'vault' }))
}
```

What the vault itself checks, in every language it is written in:

```text
digest = keccak256( keccak256("anywalletkit/pq-digest/v1/vault")
                  ‖ keccak256(chainId) ‖ keccak256(ownAddress) ‖ uint256(nonce) ‖ keccak256(payload) )
require leanSphincsVerify(Q, digest, signature)      // at most 515 Keccak-f permutations
nonce += 1
execute(payload)
```

Second locks (RFC 8), one function each, in the chain's wallet package:

| Function | Chain | Depends on |
|---|---|---|
| `registerRecoveryKey(account, slhDsaSigner)` | Solana | The recovery-key program's specification (RFC Q6) |
| `vault.requireCosigner(nativeAccount)` | Solana, NEAR | The vault supporting a native cosigner |

## 5. What cannot move: seed proofs

Research track (RFC 9). `packages/seed-proof/` (new) would hold the certificate type, the statement per chain family, and a verifier. No code here: the prover is an open question (RFC Q9), and Solana has announced its own proof for its chain.

## 6. Checks before any mainnet flag

- [ ] Independent audit of `pq-hash`, the derivation and the transaction signing.
- [ ] The leanSPHINCS parameter set is final upstream, and `LEAN_SPHINCS_VERSION` names it.
- [ ] A published proposal defines the leanSPHINCS key type of ERC-8499 (RFC 5.3.1, Q2), `LEAN_SPHINCS_KEY_TYPE` is that string, and its vectors are in `conformance`.
- [ ] Only then, and in that same release: `PQ_TESTNET_ONLY` becomes `false` (`packages/pq-hash/src/testnets.ts`). Draft keys are not migrated: they were testnet keys.
- [ ] Native signer measured on the reference phone (RFC 5.5 gates).
- [ ] Per chain: the account or vault is published, audited, and pinned by code hash.
