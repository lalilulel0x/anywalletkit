# @anywalletkit/pq-hash

> **Experimental, unaudited, not published.** Part of [RFC 0001](../../rfcs/0001-pqai-hash-signatures.md). Testnets only. The leanSPHINCS parameter set and the derivation path below are not final; both are pinned by a version string so a change is never silent.

Hash-based post-quantum signatures for Any Wallet Kit.

- **leanSPHINCS** in TypeScript: Lean Ethereum's stateless signature scheme, on Keccak-256 only. Written from the specification and checked byte for byte against the known-answer vectors of the Lean 4 reference ([`ethereum/EthLib`](https://github.com/ethereum/EthLib)), in `vectors/lean-sphincs.json`.
- **`LeanSphincsSigner`**: a `PqSigner` (from `@anywalletkit/core`) that keeps its 32-byte secret outside the object, verifies every signature before releasing it, and zeroizes on `dispose()`.
- **Keys from the seed you already have**: `derivePqSecretSeed` and `pqPath` (SLIP-10 shape, hardened only). Nothing new to back up.
- **`pqDigest`**: the 32 bytes to sign when they are not a transaction hash, bound to a chain, an account and a nonce.
- **`commitBindings`**: one Merkle root that binds every legacy address to its leanSPHINCS key.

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
import { LeanSphincsSigner, PQ_COIN_TYPE, leanSphincsVerify, pqDigest, pqPath } from '@anywalletkit/pq-hash'

// One key per chain and account, from the wallet's BIP-39 seed.
const signer = LeanSphincsSigner.fromSeed(seed, pqPath(PQ_COIN_TYPE.evm))   // m/8141'/60'/0'/0'
const publicKey = await signer.getPublicKey()                               // 32 bytes: store it, it is public

// A transaction hash already names its chain, account and nonce.
const signature = await signer.sign(txHash, { context: 'evm-frame' })       // 7,740 bytes
leanSphincsVerify(publicKey, txHash, signature)                             // true

// Anything else goes through pqDigest, which adds them.
const digest = pqDigest({ domain: 'vault', chain: 'tron:0x2b6653dc', account: vault, nonce: 4n, payload })
await signer.sign(digest, { context: 'vault' })

signer.dispose()
```

## Speed

Measured on an Apple M4 Max, single thread (2026-12-04):

| | Node 26 (V8) | Hermes (React Native 0.81.5) |
|---|---|---|
| Key generation | 0.3–0.5 s | 18 s (prototype) |
| Sign | 0.5–0.9 s (about half with the cached top tree) | 17–33 s (prototype) |
| Verify | 1 ms | 100 ms (this package, in `pnpm test:hermes`) |

So this package **signs** on V8 (Node, the browser extension) and **verifies** everywhere. On a phone a native module signs and this package checks the result before release: `externalLeanSphincsSigner({ publicKey, sign })`.

## What is pinned

`LEAN_SPHINCS_VERSION` is `lean-sphincs/v0+c4474ed`: the scheme, this package's format version, and the EthLib commit of the vectors. Upstream says the parameter set is not definitive. When it changes, the version changes, the vectors change, and accounts rotate to a key of the new version.

The derivation (`m/8141'/coin'/account'/keyIndex'`, master key `anywalletkit pq seed v1/<algorithm>`) is this RFC's proposal, not a standard.

## Not here yet

SLH-DSA (FIPS 205), a chunked `signAsync` for service workers, and the React Native native module. See `rfcs/0001/IMPLEMENTATION.md`.
