# RFC 0001: implementation brief

What this pull request already contains, and what each later step needs: the files to add or change, with the shape of the code. The design and its sources are in [`../0001-pqai-hash-signatures.md`](../0001-pqai-hash-signatures.md).

## 1. What is in this pull request

Everything here is Step 1 of the roadmap. Nothing touches mainnet funds, and the new package, `pq-hash`, is `private` (not published).

After the maintainers' two reviews ([issue 83](https://github.com/ultratestbro/anywalletkit/issues/83), [pull request 82](https://github.com/ultratestbro/anywalletkit/pull/82)): `packages/bunker` is on `main`, released as `@anywalletkit/bunker` 0.1.0, and no longer here; the native signer is theirs to build; a leanSPHINCS key belongs to one chain family; `PqSigner` and `pq-hash` are reviewed here and merge into `feat/pqai`.

| Path | What it is | Tests |
|---|---|---|
| `packages/core/src/pq-signer.ts` | `PqSigner`, `PqAlgorithm`, `pqAssumption`, `externalPqSigner` (the backend gets copies of the message and the options; what is released is the wrapper's own copy of the bytes it verified; nothing is released after `dispose()`; the options are read once and the signer is frozen). The only change to `core`: one new file and one export line. | `packages/core/test/pq-signer.test.ts` (15) |
| `packages/pq-hash/src/lean-sphincs.ts` | leanSPHINCS key generation, signing and verification in TypeScript. The top tree is an opaque handle: signing takes it only from key generation of the same seed, in the same session | `tests/lean-sphincs.test.ts` (14): the 5 EthLib vectors byte for byte, 515 permutations per verification, a flipped bit in each of the 7,740 signature bytes refused, keys and messages outside the vectors, anything that is not bytes answered `false` without a throw, foreign and restored top trees refused |
| `packages/pq-hash/src/signer.ts` | `LeanSphincsSigner` (secret outside the object; public key and top tree always computed from the seed, a stored public key only compared; verify before release; zeroize; frozen, with the public key handed out as a copy) and `externalLeanSphincsSigner` (for a native module, HSM or backend; asked only after every check has passed). Both sign only in leanSPHINCS's four contexts | `tests/signer.test.ts` (25); `tests/conformance.test.ts` (46): `describePqSigner` for both signers |
| `packages/pq-hash/src/derive.ts` | `hbkdRoot`, `hbkdStatelessSeed`, `derivePqSecretSeed`, `leanSphincsKeyType`, `pqFamilyOf`, `canonicalAccount`: keys from the existing BIP-39 seed as ERC-8499 derives them (HKDF-SHA512, no BIP-32, no purpose number). leanSPHINCS under one draft key type per chain family, each saying `draft` and `testnet` | `tests/signer.test.ts`: the ERC's own vectors (roots, stateless seeds, SLH-DSA seeds, rejected inputs); the leanSPHINCS values of all seven families computed independently with Python's `hmac` |
| `packages/pq-hash/src/testnets.ts` | The testnet lock: `PQ_TESTNET_ONLY`, `PQ_TESTNET_CHAINS`, `assertPqTestnet`. Both signers and `commitBindings` call it | `tests/testnets.test.ts` (9): every catalog mainnet refused, the list equal to the SDK's default testnets, a digest's chain read from the digest |
| `packages/pq-hash/src/digest.ts` | `pqDigest`: 32 bytes bound to a domain, a chain, an account and a nonce. The signer accepts a digest only as the same array with the bytes it was built with, in the context of its domain | `tests/digest-commitment.test.ts` (8) |
| `packages/pq-hash/src/commitment.ts` | `commitBindings`, `verifyBinding`: one root for the address-to-key bindings of one chain family; the family is part of every leaf salt | same file, and `tests/review-2026-12-04.test.ts` |
| `packages/conformance/src/pq-signer-suite.ts` | `describePqSigner`: what every `PqSigner` promises, with known answers and required refusals passed in. Its doc comment lists what it cannot see | `packages/conformance/test/pq-signer-suite.test.ts` (60): core's `externalPqSigner` passes; 46 signers that break one promise each fail, 26 of them by keeping the secret readable in a different way |
| `packages/pq-hash/vectors/lean-sphincs.json` | The reference vectors, with their source commit and file hashes | |
| `packages/pq-hash/tests/review-2026-12-04.test.ts` | The second review as tests: one key per chain family (seven keys, 78 cross-family refusals, contexts by family), one spelling of an EVM account, one family per commitment with the tree rebuilt from the documented layout, and the limit that stays open until Step 2, pinned by a test that has to fail when it is closed | 18 |
| `packages/pq-hash/tests/audit-2026-12-04.test.ts` | The second independent review pass as tests (automated; not the audit of Section 6), each failing without its fix: a message whose own iterator answers other bytes (the one finding rated high), a public key claimed for two families, hostile objects handed to the verifier and to `verifyBinding`, an external backend that keeps or rewrites what it returned, the constructor called from outside, the prototype replaced | 20 |
| `examples/pqai/` | Each step as running code, with `#region` blocks for the docs. Uses the released `@anywalletkit/bunker` | `test/pqai.test.ts` (10), five of them on the seam between the two packages: every chain Bunker mode knows has a chain family; both read one EVM key under either spelling; a plan per scanned account; a sweep target that is not guessed; a leanSPHINCS signature that leaves the old key sealed |
| `examples/hermes-smoke/pq-hash.ts` | leanSPHINCS verification, derivation and the digest inside the Hermes VM | part of `pnpm test:hermes` |
| `scripts/check-pack.mjs`, `package.json` | `pq-hash` listed as unreleased; the example added to `test:examples` | |
| `.changeset/pq-signer-interface.md`, `.changeset/pq-signer-conformance.md` | Minor bumps of `@anywalletkit/core` and `@anywalletkit/conformance` | |

Run it:

```bash
pnpm install && pnpm build
```

```bash
pnpm --filter @anywalletkit/core --filter @anywalletkit/conformance --filter @anywalletkit/pq-hash --filter @anywalletkit/example-pqai test
```

```bash
pnpm test:hermes
```

## 2. Step 1, what is left

### 1a. Bunker mode

Released: `@anywalletkit/bunker` 0.1.0 is on `main`, with `judgeBunker` / `bunkerGate` for wallets that do not sign through the kit's policies, scan codes, and `@anywalletkit/extension-kit/bunker` for extensions. The rows below are pull requests against `main`. One row of the first plan is done there already and is struck from the table: for an extension, `@anywalletkit/extension-kit/bunker` takes a protected account out of everything a site can reach and records a connection that hands out the public key (`dapp-request`, `dapp-session`).

| File | Change |
|---|---|
| `packages/kit/src/policies.ts` | Add `'bunker'` to `PolicyViolationError['policy']`, so the kit's own error type carries bunker refusals (today `bunkerPolicies` throws its own `BunkerViolationError` from `confirm`). Add `bunker?: { rule, message }` to `WriteIntent`, so a `warn`-mode confirm screen gets the warning with the intent instead of through `onWarning`. |
| `packages/kit/src/wallet.ts` | Optional sugar: `new Wallet(signer, { bunker: { ledger, protect, … } })`. |
| `packages/bunker/src/probes/btc.ts`, `zcash.ts`, `tron.ts`, `ton.ts` (new) | One `ExposureProbe` per family: any spent output from the address (Bitcoin, Zcash), any outgoing transaction (Tron), a deployed wallet contract (TON). Each takes the chain package's own provider, as `evmNonceProbe` takes a JSON-RPC function. |
| `packages/walletconnect-ton/src/*` | Outside an extension: record a `dapp-session` entry when a TON Connect session hands out the public key, and refuse the session for a protected account (`gate.admit({ kind: 'session', … })`). |
| `packages/conformance/src/bunker-suite.ts` (new) | `describeBunker`: the refusal matrix and the write-ahead rule, as a suite any chain package can run. |
| `apps/docs` | A "Bunker mode" guide rendering the `#region` blocks of `examples/pqai`. |

### 1b. The leanSPHINCS signer

Done here: the scheme, the signer, the derivation with one key per chain family, the testnet lock, and `describePqSigner`.

| File | Change |
|---|---|
| `packages/pq-hash-react-native/` (new, **the maintainers'**) | The native signer: one C file (Keccak-f and the scheme) behind an Expo module. Its first milestone matches this package's vectors byte for byte and cross-checks with it in both directions ([issue 83](https://github.com/ultratestbro/anywalletkit/issues/83)); they open it against `feat/pqai`. It plugs in as `externalLeanSphincsSigner({ publicKey, family, sign })` over the native call, so TypeScript verifies every native signature, and the testnet lock and the family check apply before the module is asked. It runs `describePqSigner` too. Not built here. |
| `packages/pq-hash/src/lean-sphincs.ts` | `leanSphincsSignAsync(seed, message, { topTree, yieldEvery })` for the extension's service worker: the same loop, yielding to the event loop every N permutations. |
| `packages/pq-hash/src/slh-dsa.ts` (new) | SLH-DSA-SHA2-128s through `@noble/post-quantum`, pinned exactly: the second lock on Solana (RFC 8.2). |
| `packages/keyring/src/keyring.ts` | `AccountMeta.pq` and `KeyringState.version: 2` with a migration (below). |
| `packages/conformance/vectors/derivation.json` | A `pq` section: seed → secret seed → public key for `abandon … about`, indexes 0–4, every chain family. |
| `packages/conformance/src/pq-signer-suite.ts` | Add SLH-DSA known answers (NIST ACVP) when `slh-dsa.ts` exists. |
| `packages/pq-hash-react-native/` tests (**the maintainers'**) | What `describePqSigner` cannot see, a native signer tests itself: that `dispose()` wiped the key in native memory, that no method hands the key out, that a refused request never reached the module, and that a returned array is not a view into the module's memory (the suite searches the buffer behind every array it gets, so a view that holds the key fails it). |
| CI | Cross-check against the Rust reference (`@kevaundray/lean-pq`) on random messages. |

Keyring metadata (public values only):

```ts
// packages/keyring/src/keyring.ts
export interface PqKeyMeta {
  algorithm: PqAlgorithm            // 'lean-sphincs'
  version: string                   // 'lean-sphincs/v0+c4474ed'
  derivation: 'HBKD/v1'             // ERC-8499's version
  keyType: string                   // 'anywallet.tech/lean-sphincs/draft-0-testnet/<family>' until a proposal defines the final ones
  account: number                   // the ERC-8499 account of the key
  publicKey: string                 // hex, 32 bytes: for listing accounts while locked. Never the signer's source (below)
  /** The account or vault this key controls on each chain of its family, once one exists (Steps 2 and 3). */
  addresses?: Partial<Record<ChainKey, string>>
}
export interface AccountMeta {
  // …existing fields
  /** One key per chain family in use. A family's key is generated when the account first needs it. */
  pq?: Partial<Record<PqChainFamily, PqKeyMeta>>
}
export interface KeyringState { version: 2 /* was 1; load() upgrades 1 → 2 by adding nothing */ }
```

The metadata is public, so it is also writable without the seed. At unlock the keyring builds each signer with `LeanSphincsSigner.fromSeed(seed, family, pq.account, pq.publicKey)`, which computes the key from the seed and throws when the stored one differs (another seed, account or family); it shows no receive address of a `pq` key before that check has passed in the session. The top tree is never part of the metadata: a signer keeps the one it built itself. Key generation is per family, so the keyring makes a family's signer when that family is first used in the session, not all seven at unlock.

### 1c. One key per account and chain family, and the commitment

Done here: `commitBindings` / `verifyBinding` (one chain family per commitment), and `commitAccounts` in the example, which returns one commitment per family.

| File | Change |
|---|---|
| `packages/keyring/src/keyring.ts` | `pqBindings(family): PqBinding[]` over every account and chain of one family, read from `AccountMeta.pq`. |
| `packages/wallet-evm/src/account.ts` | No change. Publishing a root is an ordinary transaction with 32 bytes of calldata, sent from an account that is already exposed. The docs show it, and say that roots of several families sent from one address are linked by that address. |

## 3. Step 2: Ethereum's leanSPHINCS account

**Starts when** the standard leanSPHINCS account is published (RFC 6.1). The signing side is ready: `signForLeanAccount` in the example is the whole call.

| File | Change |
|---|---|
| `packages/wallet-evm/src/pq-account.ts` (new) | `PqEvmAccount implements IWalletAccount`. Address = the account contract's address. `sendTransaction` hands the signer the transaction, not its hash (the row below), and hands the signature back. The address builder calls `assertPqTestnet(chain)` first, so no mainnet address is ever computed from a draft key. |
| `packages/pq-hash/src/signer.ts`, `packages/core/src/pq-signer.ts` | **The signer hashes the transaction itself** (the maintainers' note on pull request 82; RFC Section 11, item 13). In `evm-frame` and `evm-userop` the signer takes the bytes that are hashed, computes the 32 bytes, and reads the chain id from what it hashes; the `sign(hash, { chain })` form of these two contexts is removed. The check that a digest of `pqDigest` is not signed as a transaction then holds for copies too, because nothing is taken as a hash. The test `KNOWN LIMIT` in `pq-hash/tests/review-2026-12-04.test.ts` fails on that day and is replaced by the refusal. |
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
  const signature = await this.signer.sign(hash, { context: 'evm-frame', chain: this.chain })   // verified before release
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

**Starts when** a reference vault for a chain passes the EthLib vectors on that chain's testnet (RFC 7.3). The SDK holds no contract code; it pins the vault by code hash. The maintainers take the SDK side up after Step 2 ([issue 83](https://github.com/ultratestbro/anywalletkit/issues/83)); the vaults themselves do not wait for the SDK.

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

- [ ] An audit plan (who, when, what scope), then the independent audit. No auditor is chosen yet (2026-12-04), and the testnet lock stays until there is one. Scope: the scheme in `pq-hash` against the specification and the Lean 4 reference; the native signer and its agreement with it; the derivation and the seven key types; every rule around signing (contexts, families, digests, the lock, what a stored value may change); `describePqSigner` (can a wrong signer pass it?); and the transaction signing of Step 2. Nothing goes to `main` before the plan and the final key types exist.
- [ ] The leanSPHINCS parameter set is final upstream, and `LEAN_SPHINCS_VERSION` names it.
- [x] One key for every chain, or one per chain family: **one key type string per chain family** (RFC Q2, decided by the maintainers on 2026-12-04).
- [ ] In the EVM contexts the signer takes the transaction and computes the hash inside (Step 2; RFC Section 11, item 13).
- [ ] One spelling per chain for the account in a digest and a commitment leaf (TON raw or friendly, Tron base58 or hex), fixed by each vault's specification (Step 3). Only the EVM spelling is fixed today.
- [ ] Published proposals define the leanSPHINCS key types of ERC-8499, for the EVM family and for the other six (RFC 5.3.1, Q2), `leanSphincsKeyType` returns those strings, and their vectors are in `conformance`.
- [ ] Only then, and in that same release: `PQ_TESTNET_ONLY` becomes `false` (`packages/pq-hash/src/testnets.ts`). Draft keys are not migrated: they were testnet keys.
- [ ] Native signer measured on the reference phone (RFC 5.5 gates).
- [ ] Per chain: the account or vault is published, audited, and pinned by code hash.
