# @anywalletkit/pq-hash

> **Experimental, unaudited, not published.** Part of [RFC 0001](../../rfcs/0001-pqai-hash-signatures.md). **Locked to testnets in code**: the signers and the commitment refuse any chain that is not a listed testnet (see [The testnet lock](#the-testnet-lock)). The leanSPHINCS parameter set and its ERC-8499 key type are not final; each is named by a string, so a change is never silent.

Hash-based post-quantum signatures for Any Wallet Kit.

- **leanSPHINCS** in TypeScript: Lean Ethereum's stateless signature scheme, on Keccak-256 only. Written from the specification and checked byte for byte against the known-answer vectors of the Lean 4 reference ([`ethereum/EthLib`](https://github.com/ethereum/EthLib)), in `vectors/lean-sphincs.json`.
- **`LeanSphincsSigner`**: a `PqSigner` (from `@anywalletkit/core`) for the key of one account in one chain family. It keeps its own copy of the 32-byte secret outside the object, computes its public key from the seed and only compares a stored one, signs only for chains of its family, verifies every signature before releasing it, and zeroizes on `dispose()`.
- **Keys from the seed you already have**: `derivePqSecretSeed`, derived as ERC-8499 does (HKDF-SHA512, no BIP-32). Nothing new to back up. leanSPHINCS uses one draft key type per chain family, for testnet keys.
- **`pqDigest`**: the 32 bytes to sign when they are not a transaction hash, bound to a chain, an account and a nonce.
- **`commitBindings`**: one Merkle root per chain family that binds every legacy address of that family to its leanSPHINCS key.

| | |
|---|---|
| Secret key | 32 bytes (`SK.seed`) |
| Public key | 32 bytes (`PK.seed ‖ PK.root`) |
| Signature | 7,740 bytes |
| Message | exactly 32 bytes |
| Limit | 2^30 signatures per key |
| Verification | 515 Keccak-f permutations |
| State | none: restoring a backup is always safe |

```ts
import { LeanSphincsSigner, leanSphincsVerify, pqDigest } from '@anywalletkit/pq-hash'

// One key per account and chain family, from the wallet's BIP-39 seed (ERC-8499, account 0).
const signer = LeanSphincsSigner.fromSeed(seed, 'evm', 0)                   // draft key type: a testnet key
const publicKey = await signer.getPublicKey()                               // 32 bytes: store it with signer.family and signer.keyType

// Later, with the stored key: it is checked against the seed, and a mismatch throws.
LeanSphincsSigner.fromSeed(seed, 'evm', 0, storedPublicKey)

// A transaction hash binds its chain, account and nonce, but does not show them: name the chain.
const signature = await signer.sign(txHash, { context: 'evm-frame', chain: 'eip155:11155111' })  // 7,740 bytes
leanSphincsVerify(publicKey, txHash, signature)                             // true

// Anything else goes through pqDigest, which adds them. The signer reads the chain from the digest.
const tron = LeanSphincsSigner.fromSeed(seed, 'tron', 0)                    // another family, another key
const digest = pqDigest({ domain: 'vault', chain: 'tron:nile', account: vault, nonce: 4n, payload })
await tron.sign(digest, { context: 'vault' })

await signer.sign(txHash, { context: 'evm-frame', chain: 'eip155:1' })      // throws: locked to testnets
await signer.sign(digest, { context: 'vault' })                             // throws: the EVM key signs for no Tron vault

signer.dispose()
```

## Speed

Measured on an Apple M4 Max, single thread (2026-12-04):

| | Node 26 (V8) | Hermes (React Native 0.81.5) |
|---|---|---|
| Key generation | 0.3–0.5 s | 18 s (prototype) |
| Sign | 0.5–0.9 s (about half with the top tree the signer keeps) | 17–33 s (prototype) |
| Verify | 1 ms | 100 ms (this package, in `pnpm test:hermes`) |

So this package **signs** on V8 (Node, the browser extension) and **verifies** everywhere. On a phone a native module signs and this package checks the result before release: `externalLeanSphincsSigner({ publicKey, family, sign })`.

## What is pinned

`LEAN_SPHINCS_VERSION` is `lean-sphincs/v0+c4474ed`: the scheme, this package's format version, and the EthLib commit of the vectors. Upstream says the parameter set is not definitive. When it changes, the version changes, the vectors change, and accounts rotate to a key of the new version.

The derivation is [ERC-8499](https://eips.ethereum.org/EIPS/eip-8499) (Draft): `R = HKDF-Extract("HBKD/v1", bip39Seed)`, then `seed = HKDF-Expand(R, 0x01 ‖ be32(account) ‖ be16(L) ‖ len8(keyType) ‖ keyType, L)` with SHA-512. No BIP-32, no path, no purpose number. `hbkdRoot` and `hbkdStatelessSeed` reproduce the ERC's own test vectors.

The ERC defines the key types of SLH-DSA and no other. No proposal defines a leanSPHINCS key type yet, so this package uses its own, named by their definer as the ERC asks (the project's root domain): `leanSphincsKeyType(family)` = `anywallet.tech/lean-sphincs/draft-0-testnet/<family>`.

- They say `draft` and `testnet`. The ERC requires another string for another procedure, so a final key type is a different string, and a key derived here can never be a key of the final scheme.
- The key type is stored with every key (`signer.keyType`, with `signer.family`, `signer.derivation` and `signer.account`). A change to the draft is a new string, never an edit.

## One key per chain family

An account has seven leanSPHINCS keys, one for each chain family of the SDK: `evm`, `solana`, `ton`, `tron`, `btc`, `near`, `zcash` (`PQ_CHAIN_FAMILIES`; `pqFamilyOf(chain)` reads the family from a CAIP-2 id).

| Family | Key type | Chains |
|---|---|---|
| `evm` | `…/draft-0-testnet/evm` | every `eip155:` network: one key, one address on all of them |
| `tron`, `solana`, `ton`, `near` | `…/draft-0-testnet/tron`, … | the chain's lean vault (Step 3) |
| `btc`, `zcash` | `…/draft-0-testnet/btc`, `…/zcash` | no account yet: the key an address is committed to |

- **Why.** ERC-8499 has no chain in a key's name, so one key type gives an account one key for every chain, and that key would appear in every chain's account or vault: anyone could link a user's Tron vault to their Ethereum account. A key type may not name two procedures, but two key types may name one. Seven strings give seven keys, the ERC stays as it is, and every one is still restored from the same phrase.
- **A signer signs for its own family only.** `LeanSphincsSigner` and `externalLeanSphincsSigner` take the family when they are made, and refuse a chain of another family, and a context that family does not have (`evm-frame` and `evm-userop` exist for `evm`; `vault` for `tron`, `solana`, `ton`, `near`; `pq-message` for all).
- **How far that goes.** A key derived from the wallet seed (`fromSeed`) belongs to its family by construction: the family is in the key type, so another family is another key. A bare secret seed (`fromSecretSeed`) and a key held elsewhere (`externalLeanSphincsSigner`) come with the caller's word only. The package holds the caller to it for as long as it runs: once a public key has a family, a signer for the same key in another family is refused. It cannot see another session or another device, so the wallet stores the family next to the key (`signer.family`) and restores it from there.
- **What a signature of one family is worth in another: nothing.** A vault checks its own family's key.
- **A commitment covers one family.** `commitBindings` refuses bindings of two families: a root over both would link their keys the day two leaves are opened. The family is part of every leaf salt, so the seven commitments of a wallet share no value even when one `salt` is used for all. Publishing them from one address links them all the same; that is the publisher's to avoid.
- **One spelling of an EVM account.** A digest and a commitment leaf hash an EVM address in lowercase (`canonicalAccount`), so its checksum spelling gives the same bytes. Any other account is hashed as it is written; Step 3 fixes one spelling per chain.

## What the signer trusts

Only the seed.

- **The public key is computed, not read.** `LeanSphincsSigner` runs key generation when it is built (about 0.3 s on V8). A public key from stored metadata can be passed as the last argument of `fromSeed` and `fromSecretSeed`: it is compared with the computed key, and a mismatch throws before anything can be signed. Stored metadata can be changed without the seed, so it is never the signer's source.
- **The secret is the signer's own copy.** `fromSecretSeed` copies the 32 bytes it is given. The caller's array is not changed and is the caller's to zeroize; writing to it afterwards does nothing to the signer.
- **The top tree never comes from outside.** A signer keeps the top tree it built from its own seed, so later signatures cost about half. `leanSphincsKeygen` returns it as an opaque handle with no data in it, and `leanSphincsSign` refuses a handle that key generation did not return for the same seed in the same session. A tree of another key is not harmless: its root goes into the message digest, so signing over it opens FORS leaves of the real key for a digest that key never produced.
- **Every signature is verified under the computed key before it is released**, for the local signer and for an external one.
- **What is checked is what is signed.** The signer works on its own copy of the message and the options. The copy is of the bytes the array holds (`plainBytes`), not of what its methods answer: `Uint8Array.from`, a spread and `slice()` all go through properties that whoever made the array can replace, and a signer that copied that way could be shown one message while it signed another. The same holds for every key, signature, payload and proof this package reads, and anything that is not a `Uint8Array` is refused. An external backend is asked only after every check has passed, with copies, and nothing is released after `dispose()`, even for a call in flight.
- **A digest is a digest only while it holds its bytes.** `pqDigest` remembers the array it returned, with its domain, its chain and its bytes. The signer signs it only as that array, unchanged, in the context of its domain (`vault` or `pq-message`). leanSPHINCS signs in four contexts (`evm-frame`, `evm-userop`, `vault`, `pq-message`) and in no other.
- **The signer object is frozen**, and so are its class and its prototype: no method can be replaced for every signer at once. A signer is built by `fromSeed` and `fromSecretSeed` only; the constructor refuses any other caller. `signer.publicKey` is a copy on every read.

`describePqSigner` from `@anywalletkit/conformance` runs against both signers, with the EthLib signing vectors as known answers (`tests/conformance.test.ts`). The findings of the two reviews of 2026-12-04 each have a test that fails without the fix: `tests/review-2026-12-04.test.ts` and `tests/audit-2026-12-04.test.ts`.

## The testnet lock

`PQ_TESTNET_ONLY` is `true`. While it is, every place that ties a key to a chain calls `assertPqTestnet(chain)`:

| Where | What is refused |
|---|---|
| `LeanSphincsSigner.sign`, `externalLeanSphincsSigner(...).sign` | A signature without a chain, or for a chain that is not in `PQ_TESTNET_CHAINS`. For a `pqDigest` the chain is read from the digest, so it cannot be misstated. An external signer is not even asked. |
| `commitBindings` | A binding for a mainnet address. |
| Later: the account and vault address builders of Steps 2 and 3 | An address on a mainnet. |

`PQ_TESTNET_CHAINS` is an allowlist: the SDK's default testnets (`DEFAULT_TESTNETS` of `@anywalletkit/networks`; a test keeps the two equal). A chain that is not listed is refused, so an unknown network is locked by default. There is no option that opens the lock. It opens in one place, in the release that takes the leanSPHINCS key type a published proposal defines, pins its vectors in `conformance`, and follows an independent audit.

What the lock cannot do: stop someone who copies a public key into other code, or who edits this file. The scheme functions (`leanSphincsKeygen`, `leanSphincsSign`, `leanSphincsVerify`) and the derivation take no chain and are not behind it. It stops accidents, and it keeps the SDK from ever producing or using a mainnet key of a draft key type.

## Open until Step 2

A transaction hash does not show its chain. In `evm-frame` and `evm-userop` the signer therefore goes by the chain the caller states, and signs any 32 bytes for a stated EVM testnet: a copy of a `pq-message` digest for an EVM mainnet passes there, because a digest is recognised as the array `pqDigest` returned, not by its bytes. Per-family keys already make such a signature worthless outside the EVM family. The rest closes in Step 2: the EVM path takes the transaction and computes the hash inside the signer, so the chain comes from what is signed. `tests/review-2026-12-04.test.ts` pins this limit with a test that has to fail on the day it is closed.

## Not here yet

SLH-DSA (FIPS 205) and a chunked `signAsync` for service workers. The React Native native module is built by the maintainers as `pq-hash-react-native`; it plugs in through `externalLeanSphincsSigner`. See `rfcs/0001/IMPLEMENTATION.md`.
