# RFC: Hash-based post-quantum ("PQAI") signatures and Bunker mode for Any Wallet Kit

> **Form fields** (Module proposal template)
>
> | Field | Answer |
> |---|---|
> | Protocol | leanSPHINCS (Lean Ethereum) hash-based signatures as the one post-quantum scheme behind every chain; EIP-8141 frame transactions; chain-native schemes (SLH-DSA, FIPS 205) only as a second lock; plus "Bunker mode" key-exposure hygiene |
> | Module type | other (core signer extension + two new packages) |
> | Chains | All seven families. leanSPHINCS accounts and vaults: Ethereum/EVM first, then Tron, Solana, TON, NEAR. Bunker mode and seed-proof certificates: all seven, including Bitcoin and Zcash |
> | Where it lives | This repository, as core packages (by agreement): `packages/bunker`, `packages/pq-hash`, `packages/pq-hash-react-native` (native signer), `packages/seed-proof` (research track), plus changes in `core`, `keyring`, `kit`, `conformance` and the `wallet-*` packages. No contract code in this repository (7.3). |
>
> **Status (2026-12-04).** Checked against the leanSPHINCS specification and its known-answer vectors, the EIP drafts, and Vitalik Buterin's execution-layer plan of the same day. Sources are primary: EIPs, SIMDs, NEPs, specifications, repositories and the authors' own posts. Most of the standards involved are **drafts** and still moving. The proposal pins each one by commit and keeps everything experimental until it is final. The roadmap is Section 13.
>
> **Review (2026-12-04, [issue 83](https://github.com/ultratestbro/anywalletkit/issues/83) and [pull request 82](https://github.com/ultratestbro/anywalletkit/pull/82)).** The maintainers accepted `PqSigner` as a separate interface (Q1), a native signing module as an exception, which they are building themselves (Q5), and the draft key type with the testnet lock (Q2). Their review found that the signer trusted stored public data; that is fixed (5.3, and Section 11, item 12). In a second round they decided **one key type string per chain family** (Q2; 5.3, and Section 11, item 11), so an account has one leanSPHINCS key per family and nothing links its addresses across families. `packages/bunker` is on `main` and released as `@anywalletkit/bunker` 0.1.0; it is no longer part of this pull request. `PqSigner` and `pq-hash` stay on `feat/pqai` until a final key type and an audit plan exist; no auditor is chosen yet, and the testnet lock stays until there is one. Lean vaults (Section 7) are taken up after Step 2 (Q12). Open until Step 2: in the EVM contexts the signer goes by the chain the caller states (Section 11, item 13). A second independent review pass of the same day (automated, with a fresh reviewer asked to break the code; not the independent audit the lock waits for) found one way to make a signer sign other bytes than the ones it checked, and several smaller ones; all are fixed, each with a test that fails without the fix (Section 11, item 14), and `describePqSigner` was hardened against the kinds of wrong signer that review got past it (Section 10).
>
> **Step 1 exists as code.** Bunker mode is released: `@anywalletkit/bunker` 0.1.0, on `main`. This pull request carries the rest: the `PqSigner` interface in `core`, leanSPHINCS in TypeScript (`packages/pq-hash`, matching the reference vectors), the suite every post-quantum signer runs (`conformance`), a runnable example of every step (`examples/pqai`, which uses the released Bunker mode) and a Hermes check. `pq-hash` is private and unpublished. [`rfcs/0001/IMPLEMENTATION.md`](0001/IMPLEMENTATION.md) lists every file, and the files each later step changes.

---

## 0. TL;DR

**The goal in one sentence:** make this the wallet whose accounts stay safe on any chain, by putting every chain's funds behind Ethereum's leanSPHINCS, so that a user's safety does not depend on whether another chain's own post-quantum plan works. A chain's own scheme is welcome as a second lock on top. It is never the foundation.

1. **Why now.** On 2026-11-30 Anthropic published four lattice-cryptanalysis papers with Lean proofs ([anthropics/formal-math](https://github.com/anthropics/formal-math/tree/main/lattices)). The lead result is a quantum attack on the module-lattice problems behind ML-KEM and ML-DSA. It is not practical (the paper's own title calls it "galactic") and it does not cover Falcon's keys (analyses: [Trail of Bits](https://blog.trailofbits.com/2026/12/01/answering-your-questions-about-anthropics-lattice-cryptography-results/), [PQShield](https://pqshield.com/publications/did-anthropic-break-pqc-no-far-from-it-and-here-is-why/)). What changed is that AI-driven research now produces new results in this field. Ethereum's answer is **hash-only** signatures ([Drake](https://x.com/drakefjustin/status/2127538864520671319), [Buterin](https://x.com/VitalikButerin/status/2128671226604495203)). That is what this RFC means by **PQAI**: signatures whose security rests only on hash functions. A quantum computer does not break that assumption, and neither does an AI finding new structure in a lattice.
2. **The design rule: one scheme on every chain.** Each chain now has its own post-quantum plan, and they do not agree. Solana offers two lattice schemes and one hash-based one. NEAR ships a lattice scheme. Bitcoin, TON, Tron and Zcash have none (1.2). A wallet that follows each plan inherits each one's assumptions, dates and mistakes. This RFC does the opposite. Every account gets **leanSPHINCS keys from the one seed it already has**, one per chain family (5.3). leanSPHINCS is Ethereum's scheme: Keccak-256 only, with a machine-checked security proof. Wherever a chain can run a Keccak verifier, funds sit behind such a key (Section 7). A chain's own scheme is used as a **second lock on top**, never as the only lock (Section 8). The goal: an account in this wallet stays safe even if its chain's own plan is late or turns out to be wrong.
3. **Step 1, now: Bunker mode and the leanSPHINCS signer.** Nothing here waits for any chain.
   - **Bunker mode** (Section 4). Track which keys have exposed their public key. Stop protected accounts from signing things that would expose it. Rotate protected funds to never-used ("sealed") addresses. Tell users which accounts can never be sealed (Solana, NEAR implicit, Taproot). This is what Justin Drake asked large holders to do ([post](https://x.com/drakefjustin/status/2128545577956782355)), and it uses only the policy layer the kit already has.
   - **`@anywalletkit/pq-hash`** (Section 5). A leanSPHINCS signer (stateless, 32 B public key, 7,740 B signature, 2^30 signatures per key) behind a `PqSigner` that lives next to the existing `Signer`. Keys are derived from the **same BIP-39 seed**, so existing backups already cover them. The TypeScript implementation in this pull request reproduces the reference vectors byte for byte. Measured: signing takes 0.3–0.9 s on V8 but **17–33 s on Hermes**, so phones sign through a small native module and verify in TypeScript (5.4, 5.5).
   - After Step 1, every account on every chain has a leanSPHINCS public key, and can commit to it on Ethereum (9.3). No mainnet funds depend on it yet.
4. **Step 2, after Ethereum's PQAI update** (Section 6). Follow Ethereum's own plan ([Buterin, 2026-12-04](https://x.com/VitalikButerin/status/2128671226604495203)): a **standardized, formally verified leanSPHINCS smart-contract account**, usable before Hegotá through an EVM verifier, then cheaper through EIP-8141 frames and EIP-8288 aggregation. The SDK does **not** ship its own account contract. It supplies the key, the signing, the fee and review logic, and the migration flows. **When the gap closes:**
   - for funds that can move to a new account: when the standard account is published and audited. No fork is needed. It costs about 270–330k gas per L1 transaction today and about 520k once Glamsterdam's calldata floor ([EIP-7976](https://eips.ethereum.org/EIPS/eip-7976)) is live, less on L2s;
   - for an address that must stay the same: when `SETCODEFROM` (EIP-8298) activates. Today it is only "Considered for Inclusion" for Hegotá, and Hegotá has no activation date ([EIP-8081](https://eips.ethereum.org/EIPS/eip-8081)).
5. **Step 3, every other chain on the same scheme and the same seed** (Sections 7–9).
   - **Lean vaults.** leanSPHINCS needs only Keccak-256, and Tron, Solana, TON and NEAR all give contracts a Keccak-256 primitive. Funds move into a contract account whose only authority is the leanSPHINCS key. No chain has to agree to anything.
   - **Chain-native schemes as a second lock**, for example an SLH-DSA-128s recovery key on Solana (target 2027-03-31). Required in addition to leanSPHINCS, never instead of it.
   - **Seed-rooted ownership proofs** for what cannot move (Bitcoin, Zcash, accounts that did not migrate in time): a hash-only proof that binds an old address to its leanSPHINCS key. It protects funds only once a chain accepts it.
6. **The roadmap, with triggers and sources, is Section 13.** The ask is Step 1.
7. **Non-goals.** No stateful schemes (XMSS / leanXMSS / WOTS) for wallet keys. No lattice signatures by default, and never as an account's only protection. No mainnet funds behind `pq-hash` or any vault before an independent audit.

---

## 1. Motivation

### 1.1 Two threats with the same fix

| Threat | What breaks | What still holds |
|---|---|---|
| Cryptographically relevant quantum computer | ECDSA/secp256k1, Ed25519, BLS (Shor) | Hash functions. Grover's algorithm only halves the security bits. |
| AI-accelerated cryptanalysis | Anything with exploitable algebraic structure. Anthropic's papers show this is now happening for structured lattices ([papers and proofs](https://github.com/anthropics/formal-math/tree/main/lattices); analyses by [Trail of Bits](https://blog.trailofbits.com/2026/12/01/answering-your-questions-about-anthropics-lattice-cryptography-results/) and [PQShield](https://pqshield.com/publications/did-anthropic-break-pqc-no-far-from-it-and-here-is-why/)). | One-wayness and collision resistance of well-studied hashes (Keccak, SHA-2). These have a minimal assumption and decades of cryptanalysis behind them. |

Falcon (NTRU lattices) and ML-DSA (module lattices) are **not broken**. The Anthropic result is "galactic" at the standard parameters, and Falcon's degree-512/1024 rings are not covered. Still, three things point the same way:

- the security margin of structured lattices just became less certain;
- Falcon signing relies on floating-point Gaussian sampling that is hard to implement safely (`@noble/post-quantum` calls its Falcon signing side-channel protection "materially weaker", [README](https://github.com/paulmillr/noble-post-quantum));
- Ethereum's own PQ roadmap is hash-only for consensus (leanXMSS) and proposes leanSPHINCS for accounts ([pq.ethereum.org](https://pq.ethereum.org/), [EIPs#12616](https://github.com/ethereum/EIPs/pull/12616)).
- The Ethereum Foundation chose **Keccak-256** as the one hash for this work, over Poseidon/Poseidon2, BLAKE3, BLAKE2 and SHA2-256, and over SHA3-256 because `KECCAK256` is already in the protocol ([PQAI #1](https://blog.ethereum.org/2026/11/24/pqai-1), 2026-11-24). Its reasons: the largest body of cryptanalysis of any unbroken hash, and practical collision attacks that reach 5 of 24 rounds. The leanSPHINCS specification says the same: it "runs on Keccak-256", Ethereum's variant with padding byte `0x01` ([leanVM `doc/lean_sphincs`](https://github.com/leanEthereum/leanVM/tree/main/doc/lean_sphincs)).

A wallet SDK that wants signatures it won't have to replace again should default to hash-based schemes, and to the same one everywhere.

### 1.2 What each chain plans, and why the wallet does not wait for it

| Chain | Its own post-quantum plan | Assumption | Status (primary sources) |
|---|---|---|---|
| Ethereum | leanSPHINCS accounts: a standardized, formally verified smart-contract account, plus EIP-8141 frames, `SETCODEFROM`, an optional native leanSPHINCS frame, and EIP-8288 aggregation | **Hash only** (Keccak-256), Lean 4 proof | Plan stated 2026-12-04 ([Buterin](https://x.com/VitalikButerin/status/2128671226604495203)). EIP-8141 and EIP-7805 are Scheduled for Inclusion in Hegotá, EIP-8298 only Considered, and there is no activation date ([EIP-8081](https://eips.ethereum.org/EIPS/eip-8081)). The native scheme is an open draft ([EIPs#12616](https://github.com/ethereum/EIPs/pull/12616)); a client team measured four competing designs ([lambdaclass](https://github.com/lambdaclass/pq-hegota-comparison)). [EIP-8288](https://eips.ethereum.org/EIPS/eip-8288) is a Draft. We found no public specification of the standard account. |
| Ethereum (not in the stated plan) | Lattice precompiles: EIP-8051 (ML-DSA), EIP-8052 (Falcon) | Lattice | Drafts |
| Solana | Recovery keys pre-registered for an Ed25519 account, under Falcon-512, ML-DSA-44 or SLH-DSA-128s. Seed-ownership proofs (Ed25519-PoKoS). Hash-based consensus later. | Two lattice schemes, one hash-based | Native program planned for Q1 2027, target 2027-03-31; Keccak-p[1600] syscall Q1 2027; consensus end of 2027 ([Solana Foundation](https://solana.com/news/solana-is-going-post-quantum), [SIMD-0579](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0579-keccak-p1600-syscall.md)). Transaction v1 allows 4,096 B ([SIMD-0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md)); 8,192 B is proposed ([SIMD-0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md)). |
| NEAR | ML-DSA-65 transaction signatures | **Lattice only** | [NEP-645](https://github.com/near/NEPs/blob/master/neps/nep-0645.md), merged 2026-07-21, stabilized at protocol version 85. No hash-based scheme. |
| Bitcoin | BIP-360 P2MR output type (SegWit v2, `bc1z`). It adds no signature scheme. SHRINCS / OP_CHECKSHRINCS are proposals. | None yet | Draft ([BIP-360](https://github.com/bitcoin/bips/blob/master/bip-0360.mediawiki), [SHRINCS](https://blog.blockstream.com/shrincs-324-byte-stateful-post-quantum-signatures-with-static-backups/)) |
| TON, Tron, Zcash | None found | n/a | n/a |

Only one of these plans is hash-only, has a machine-checked proof, and is built for user accounts: Ethereum's. The others are post-quantum but not PQAI (lattice), or have no scheme at all, and every date in the table can slip. So this RFC does not make a user's safety depend on any one of them.

What the wallet needs is the same on every chain. First, hash-based keys of one scheme, derived and backed up like every other key. Second, a way to keep today's ECDSA/Ed25519 keys **unexposed** until funds are behind that key. Third, a way to put funds behind it without waiting for the chain. This RFC adds all three, built the way this repo already works: a `Signer` that is the only holder of a key, zeroize by design, conformance vectors, Hermes as the release gate.

---

## 2. Threat model, goals, non-goals

**Adversary.** Within the next few years, someone who can recover an ECDSA/Ed25519 private key from its **public key**. They might use a quantum computer, or classical math found with AI help. Early on, each break costs a lot, so attackers start with the biggest exposed balances. That is the reason for Drake's "<$10M: no action currently required" line ([post](https://x.com/drakefjustin/status/2128545577956782355)).

**Assets.** Funds controlled by keys this SDK derives or imports.

**Goals.**
- G1. Know, per account and chain, whether the public key is exposed, and never expose a protected one by accident.
- G2. Sign with **one** hash-based scheme, leanSPHINCS, on every chain where the protocol or a contract can verify it, with keys recoverable from the existing BIP-39 backup.
- G3. Keep the guarantees the SDK already gives (a key exists only in a `Signer`, `dispose()` zeroizes, nothing secret is an own property, the signature is verified before it is released, Node and Hermes are both green).
- G4. Be easy to swap: every scheme and encoding is pinned by version and commit, so a draft that changes is a new scheme id, not a silent change in behaviour.
- G5. Keep every seed-derived account **provable by its seed** on every chain, and give a holder one chain-agnostic way to bind each old address to its new PQ key (Section 9).
- G6. Never depend on one chain's own post-quantum plan. A chain-native scheme may add a lock. It is never the only one (Section 8).

**Non-goals.**
- N1. Stateful hash signatures (XMSS, leanXMSS, LMS, SHRINCS's stateful path, reusable WOTS) for wallet keys. Phones get restored from iCloud/Google backups, reinstalled and cloned, and RFC 10033 calls restoring from a backup "a form of reuse" ([RFC 10033](https://www.rfc-editor.org/rfc/rfc10033.html)). Section 5.6 has the details.
- N2. Lattice schemes as a default, or as the only protection of any account. They are available only through an explicit `allowLattice` opt-in, as an additional required signature (5.7, 8.1).
- N3. Validator or consensus signing (leanXMSS / leanVM aggregation is node software).
- N4. PQ key encapsulation and transport (ML-KEM). Out of scope.

---

## 3. Where this hooks into the code today

| Concern | Today | File |
|---|---|---|
| Who holds keys | `Signer` / `LocalSigner` / `externalSigner` / `privateKeySigner`. `SignerCurve = 'secp256k1' \| 'ed25519'`. `SignScheme` has four values. Secrets live in a module `WeakMap`. | `packages/core/src/signer.ts` |
| Derivation | BIP-32 (secp256k1) and SLIP-10 (ed25519, hardened only), wiping each node as it goes | `packages/core/src/derive.ts` |
| Accounts per chain | `CHAIN_SPECS` (curve, root, `accountPath`) | `packages/keyring/src/chains.ts` |
| Sources and metadata | `SourceType = 'mnemonic' \| 'privateKey' \| 'tonMnemonic'`. `KeyringState.version: 1`. Public metadata only. | `packages/keyring/src/keyring.ts` |
| Every signature passes through | `applyPolicies` → `WriteIntent` (`kind`, `message`, `blindHash`, `destinations`…) → `confirm` | `packages/kit/src/policies.ts` |
| EIP-7702 for sites | Refused outright ("Sites never get one from this wallet") | `packages/extension-kit/src/signing.ts:260` |
| Backups | `seed-vault` envelope, `backup-cloud`. The seed is the only secret. | `packages/seed-vault/src/envelope.ts` |
| Vectors | Pinned derivation vectors | `packages/conformance/vectors/derivation.json` |

Two consequences shape the design:

- **A new `Signer` curve would quietly enter every chain manager's `requireCurve` path.** So PQ keys get their own interface (`PqSigner`). No chain package can be handed a PQ signer it doesn't understand, and no PQ signer can be handed to an ECDSA path.
- **The kit already sees every signature before it happens.** Bunker mode needs no new hook. It is a `Policies` composition plus a ledger.

---

## 4. Step 1a: Bunker mode (`@anywalletkit/bunker`)

> **Released.** `packages/bunker` is on `main` as `@anywalletkit/bunker` 0.1.0, with the maintainers' changes on top of the first version: a ledger with one entry per key and reason, saved in order; `ledgerFailure: 'continue'` for writes the package does not guard; `judgeBunker` and `bunkerGate`, the same rules without a kit `WriteIntent`; scan reports with codes; a sweep target that stops when it cannot tell; one exposure key for every spelling of a TON or Tron address. `@anywalletkit/extension-kit/bunker` brings the rules to browser extensions. The package's README is the reference for its API; the sketch in 4.2 is the first design, kept for the reasoning.

No new cryptography and no chain upgrade needed. Value is immediate for custodians, treasuries, and apps whose users hold large balances.

### 4.1 Exposure is per chain, and some keys can never be sealed

| Chain (SDK path) | Address is… | Public key revealed by | Can be sealed? |
|---|---|---|---|
| EVM `m/44'/60'/0'/0/i` | `keccak(pubkey)[12:]` | Any transaction from it (on **any** EVM chain or L2), any `personal_sign` / EIP-712 / Permit / Permit2 / SIWE / CoW order / Snapshot vote, an EIP-7702 authorization | **Yes**, until the first signature of any kind |
| Tron `m/44'/195'/0'/0/i` | hash of pubkey | Any transaction or TIP-191 message | Yes |
| Bitcoin BIP-84 p2wpkh `m/84'/0'/0'/0/i` | `hash160(pubkey)` | Spending from the address (witness), BIP-137 message | Yes, per address. Change must go to a fresh address. |
| Bitcoin BIP-86 Taproot | **The tweaked output key itself** | Receiving: the key is in the output script | **No.** Exposed when funds arrive. |
| Zcash transparent `m/44'/133'/0'/0/i` | `hash160(pubkey)` | Spending | Yes, per address |
| Solana `m/44'/501'/i'/0'` | **The Ed25519 public key** | Always | **No** |
| NEAR implicit `m/44'/397'/i'` | **Hex of the public key** | Always | **No** (named accounts: the key is on-chain once added) |
| TON V5R1 `m/44'/607'/i'` | `hash(StateInit)`; the StateInit holds the key | The first outgoing transfer (deploys the StateInit), `get_public_key` afterwards, and **every TON Connect session** (`ton_getPublicKey` / `ton_proof`, which `walletconnect-ton` requires) | Yes, until the first outgoing transfer or dApp connection |

The rows that cannot be sealed are product facts, not bugs. The SDK should say them out loud: "This Solana account cannot be protected by Bunker mode. Move funds to a leanSPHINCS vault (Section 7) and register a recovery key when Solana ships them (8.2)."

### 4.2 API sketch

```ts
import { ExposureLedger, scanExposure, bunkerPolicies, nextSealedIndex } from '@anywalletkit/bunker'

// 1. A ledger of what this device signed, kept next to KeyringStorage (public data: addresses + reasons, no secrets).
const ledger = await ExposureLedger.load(storage)

// 2. Chain truth plus device truth. EVM: getTransactionCount on every registered network (an L2 tx exposes the L1 key too);
//    BTC/Zcash: any spent output from the address; Tron: any outgoing tx; Taproot/Solana/NEAR/TON: 'unsealable'.
const report = await scanExposure(wallet, { ledger, accounts: keyring.listAccounts() })
// → [{ accountId, chain, address, status: 'sealed' | 'exposed' | 'unsealable' | 'unknown', reasons: [...] }]

// 3. Policies that compose with the app's own (the kit already merges allow/block lists and confirm).
const policies = bunkerPolicies(ledger, {
  protect: (intent) => report.isProtected(intent.from),   // which accounts are in the bunker
  mode: 'enforce',                                         // or 'warn' → confirm gets intent.bunker
  inner: appPolicies,
})
```

What `bunkerPolicies` does for a **protected** account:

| Write | Behaviour |
|---|---|
| `kind: 'message'`, `'typedData'`, any `blindHash` | **Refused** (`PolicyViolationError('bunker')`): an off-chain signature exposes the key while the nonce stays 0 |
| EIP-7702 authorization / type-4 tx | Refused |
| `send` that is not a full sweep | Refused in `enforce` mode. The key is exposed the moment it is broadcast, so whatever it leaves behind is protected by an exposed key. |
| Full sweep to an address that is not sealed (by `scanExposure` and the ledger) | Refused |
| Full sweep to `nextSealedIndex()` | Allowed. Recorded in the ledger **before** signing (write-ahead), so a crash between sign and broadcast still marks the key as exposed. |

Every signature through the kit (protected or not) is appended to the ledger. That is how an address with nonce 0 is still known to be exposed after a SIWE login.

`nextSealedIndex(keyring, sourceId, chain)` walks indexes from the highest used one and returns the first whose address has nonce 0 / no history **and** no ledger entry.

### 4.3 Readiness for emergency-fork recovery

Buterin's emergency hard-fork design recovers funds by proving knowledge of the **hash pre-image behind the address**, for example a STARK over the BIP-32 derivation from the seed ([ethresear.ch](https://ethresear.ch/t/how-to-hard-fork-to-save-most-users-funds-in-a-quantum-emergency/18901)). It is not adopted, but it shapes what the SDK should warn about:

- `SourceType: 'privateKey'` accounts **have no seed pre-image**. If a fork freezes ECDSA, the only thing that can prove ownership is the key itself, and the attacker has that too. `scanExposure` reports `recoverable: false` for them, and the docs advise against keeping bunker funds in imported keys.
- Seeds with a BIP-39 passphrase stay recoverable as long as the user still has the passphrase. The SDK only stores the `hasPassphrase` flag, so the UI should remind the user.

### 4.4 What Bunker mode does not fix

- **The broadcast window.** The sweep itself puts the public key in the mempool. If breaking a key ever takes seconds, a sweep can be front-run. Option: let apps pass a private-submission RPC per network. The SDK pins no service.
- **Amount thresholds.** The SDK has no price opinion. Apps decide who is in the bunker. The docs cite Drake's $10M line as an industry signal, not a rule.

**Deliverables:** `packages/bunker` (scanner per chain family, ledger, policies, `nextSealedIndex`), docs page, conformance suite `describeBunker` (fixtures: a nonce-0 address with a SIWE entry is exposed; Taproot is unsealable; a ledger write happens before a sweep is signed; a crash after signing leaves the key marked exposed).

---

## 5. Step 1b: `@anywalletkit/pq-hash` and the core `PqSigner`

### 5.1 Which hash-based scheme

| Scheme | Sig | PK | Lifetime | Verify | Sign cost | State | Fit |
|---|---|---|---|---|---|---|---|
| **leanSPHINCS** (spec in [`leanVM/doc/lean_sphincs`](https://github.com/leanEthereum/leanVM), Lean 4 reference in [`ethereum/EthLib`](https://github.com/ethereum/EthLib)) | **7,740 B** | **32 B** | 2^30 | 515 Keccak-f; **12,600 → 13,200 gas** as a native 8141 scheme (#12616); 3,000 under EIP-8288 | ~5.25·10^5 Keccak-f | **Stateless**, deterministic | **Default on every chain** |
| SLH-DSA-SHA2-128s (FIPS 205) | 7,856 B | 32 B | 2^64 | 1.1 ms JS | 1,068 ms (noble, M4/V8) | Stateless | Second lock where a chain verifies it natively (Solana recovery keys, 8.2) |
| SLH-DSA-SHA2-128f | 17,088 B | 32 B | 2^64 | 3 ms JS | 47 ms | Stateless | Off-chain / fast-sign uses |
| leanXMSS | 2,404 B | 32 B | 2^32 | 186 Keccak-f | ~2^20 grinding | **Stateful** | Validators only (N1, N3) |
| SPHINCS- / earlier leanSphincs candidates (`-s` 4,164 B, `-f` 4,660 B) | 3.7–5.7 KB | 32 B | ≤ 2^26 (not proven) | 39–127k gas (pure EVM) | varies | Stateless | Not standardized, earlier forgery bug (B-01) ([repo](https://github.com/SoarinSkySagar/SPHINCS-)). **Not shipped.** |

Why leanSPHINCS, on every chain:
- It is the scheme Ethereum is standardizing for accounts (the standard account, 8141 scheme 0x3, 8288 aggregation).
- Verification needs **only Keccak-256**, at most 515 permutations. Every smart-contract chain this SDK supports gives contracts a Keccak-256 primitive (7.2).
- One scheme means one derivation, one implementation, one set of vectors and one audit, instead of one of each per chain. (An account has one key per chain family, all from the same phrase: 5.3.)
- The secret key is **one 32-byte `SK.seed`**: `SK.prf` and `PK.seed` are hashes of it. Derivation and zeroizing are as simple as for Ed25519.
- It is stateless and deterministic, and signs a **32-byte message**, the same contract `LocalSigner` already enforces for secp256k1 (`assert32`).
- Its unforgeability bound is machine-checked in Lean 4 (classical ROM, q_s ≈ 2^30.14). The QROM target (~64 bits) is **not** proven.

What it costs compared with SLH-DSA: 2^30 signatures per key instead of 2^64, no NIST standard behind it, and a parameter set that is not final.

**The scheme is not final, so it is pinned.** The leanVM README says of leanSPHINCS: "This is not the definitive parameter set." The spec was edited on 2026-12-04, and a public competition (sig.golf) is still looking for better parameters. Drafts already disagree with each other: #12616 pins EthLib at one commit and describes the public key as root then seed with 492 verification permutations, while the current vectors and EIP-8288 use seed then root with 515. So **the scheme id carries the EthLib commit**: `lean-sphincs/v0+<EthLib commit>`. A changed spec is a new id with new vectors, and an account must be able to rotate to a key under the new id (6.3).

### 5.2 Core: `PqSigner` (new, beside `Signer`)

```ts
// packages/core/src/pq-signer.ts
export type PqAlgorithm =
  | 'lean-sphincs'          // leanSPHINCS, 32-byte message
  | 'slh-dsa-sha2-128s'     // FIPS 205, any message (pure mode, empty context unless the chain says otherwise)
  | 'slh-dsa-sha2-128f'
  | 'slh-dsa-shake-128s'
  // lattice tier: only with allowLattice (5.7)
  | 'ml-dsa-44' | 'ml-dsa-65' | 'falcon-512'

export interface PqSignOptions {
  /** What is signed — same idea as SignOptions.context: 'evm-frame', 'evm-userop', 'vault', 'solana-recovery-register', 'solana-recovery-sign', 'pq-message'. */
  context: string
}

export interface PqSigner {
  readonly kind: 'seed' | 'external'
  readonly algorithm: PqAlgorithm
  /** Pinned parameter-set / spec version, e.g. 'lean-sphincs/v0+3f2a…'. Part of every vector and of AccountMeta. */
  readonly version: string
  /** Signatures a key may produce under its proof (2^30 for leanSPHINCS, 2^64 for SLH-DSA). Informational; no state is kept (5.6). */
  readonly lifetime: bigint
  getPublicKey(): Promise<Uint8Array>                  // 32 B for the hash-based schemes
  sign(message: Uint8Array, options: PqSignOptions): Promise<Uint8Array>
  dispose(): void
}
```

Rules, mirroring the existing `signer.ts`:
- Secrets live in a module `WeakMap`, never as own properties. `toJSON()` shows only public fields.
- **Verify before release.** Every `sign` verifies its own output before returning it. Verification costs about 1 ms (SLH-DSA-128s) to tens of ms (leanSPHINCS in TS), compared with about a second to sign. This blocks the known fault attacks on SPHINCS-family signers, which turn a faulty signature into a forgery ("grafting trees"). It also catches a wrong output from any implementation.
- `externalPqSigner({ algorithm, version, publicKey, sign })` verifies the remote signature against `publicKey`, as `externalSigner` does today. This is for HSMs and backends that hold PQ keys.
- `lean-sphincs` throws `SignerError` unless the message is exactly 32 bytes.
- **Domain separation is the caller's job, and the SDK enforces it.** leanSPHINCS verification does not check a context string (the spec: "it does not check the context"), so the 32 bytes must already bind the chain, the account and a nonce. For transactions the chain's signature hash does that. For anything else, `PqSigner` only accepts a digest built by an SDK helper that hashes a typed prefix, the chain id and the account address with the payload.
- **Signature count.** A wallet user cannot reach 2^30 signatures, so no state is kept (5.6). A server signer can (the draft EIP notes a paymaster must count its own). `externalPqSigner` and backend bots get an optional `onSign` counter hook, and the docs say to rotate keys well before the limit.

### 5.3 Derivation from the existing BIP-39 seed

The derivation is [ERC-8499](https://eips.ethereum.org/EIPS/eip-8499), "Hash-Based Key Derivation from BIP-39" (Draft, merged 2026-11-27). It is Ethereum's own answer for the hash-based keys of accounts: HMAC-SHA512 only, no BIP-32, **no path and no purpose number**. A key is named by an account and a key type:

```
R    = HKDF-Extract(salt = "HBKD/v1", IKM = bip39Seed)                        // 64 bytes
seed = HKDF-Expand(R, 0x01 ‖ be32(account) ‖ be16(L) ‖ len8(t) ‖ t, L)        // SHA-512; t = key type
SK.seed = seed (L = 32)   // leanSPHINCS: the whole secret key
                          // SLH-DSA: L = 3n, cut into SK.seed ‖ SK.prf ‖ PK.seed, as the ERC defines
```

`packages/pq-hash/src/derive.ts` implements it and reproduces the ERC's own test vectors (roots, stateless seeds, SLH-DSA seeds, rejected inputs).

- **One key per account and chain family.** ERC-8499 has no chain in a key's name. With one key type, account `n` would have one leanSPHINCS key for every chain, and that key would be named by every account and vault it protects: anyone could link a user's Tron vault to their Ethereum account. Today's wallets do not do that (BIP-44 gives each coin type its own key). The ERC forbids two procedures under one key type string, not two strings for one procedure. So each chain family has its own key type string, and account `n` has seven keys: one for the EVM networks (the same key and the same address on all of them), and one each for Tron, Solana, TON, NEAR, Bitcoin and Zcash. All seven are restored from the same phrase by any tool that implements the ERC and knows the strings. The maintainers chose this over one key for every chain (Q2).
  - **A signer belongs to one family.** `LeanSphincsSigner` and `externalLeanSphincsSigner` are made for a family and refuse a chain of another, and a context that family does not have (`evm-frame` and `evm-userop`: EVM; `vault`: Tron, Solana, TON, NEAR; `pq-message`: all). The SDK therefore never puts one public key in two families.
  - **What a signature is valid for** is still fixed by the signed bytes: a transaction hash, or `pqDigest`, which names the chain, the account and the nonce (Section 11, item 11).
  - **The price** is one key generation per family in use (0.3–0.5 s on V8; on a phone, the native signer), and seven strings to standardize instead of one (5.3.1).
- **Rotation** takes the key of the next unused `account`, as the ERC describes for a key that is replaced (6.3, 7.3). The account or vault names its current key; the keyring records which ERC-8499 account each wallet account uses.
- **No new backup.** `seed-vault`, `backup-cloud` and `secure-storage-react-native` stay unchanged: the seed already covers every PQ key. Because the scheme is stateless, restoring a backup is always safe (unlike XMSS, Section 5.6).
- **The stored public key is for display, never the signer's source.** leanSPHINCS key generation is 271,361 Keccak-f permutations (the top tree; 0.3–0.5 s on V8, measured), so the keyring stores each PQ public key and address in public metadata and can list accounts while it is locked. Whoever can write that metadata can change it without the seed. So at unlock the signer computes the key again from the seed (one key generation), compares the stored one, and refuses a mismatch; the keyring shows no receive address of a key it has not checked in this session (Section 11, item 12).
- **The top tree is kept in memory, and never stored.** The same top tree (2,047 nodes, 32 KB) is needed for every signature and is more than half of the signing work, so a signer keeps the one it built from the seed at unlock (5.5). Its nodes are public values, but a tree that does not belong to the seed is not harmless: the tree's root goes into the message digest, so a signature made over a foreign tree opens FORS leaves of the real key for a digest that key never produced, and a foreign tree that is consistent in itself gives a signature that verifies under the foreign root. An earlier revision of this RFC allowed the tree in stored metadata and said a bad cache could only give an invalid signature. The maintainers showed otherwise while porting the scheme. `leanSphincsSign` now takes only an opaque handle that key generation returned for the same seed in the same session, and `LeanSphincsSigner` takes no tree at all.

The stored metadata:

```ts
// AccountMeta (KeyringState version 2; migration adds the empty record)
pq?: Partial<Record<PqChainFamily, { algorithm: PqAlgorithm; version: string; derivation: 'HBKD/v1'; keyType: string; account: number; publicKey: string; addresses?: Partial<Record<ChainKey, string>> }>>
```

#### 5.3.1 What is not settled, and how it gets settled

ERC-8499 defines the key types of SLH-DSA and no other. A key type the ERC does not define "MUST start with the name of its definer and `/`: `eip-` or `erc-` with the number of the proposal that defines it, or a domain name that the definer controls". **No proposal defines a leanSPHINCS key type yet.** We checked the places it could be:

| Where | What it says about deriving a leanSPHINCS key from a phrase |
|---|---|
| The leanSPHINCS scheme for frame transactions ([EIPs#12616](https://github.com/ethereum/EIPs/pull/12616)) | Nothing. A 32-byte public key and a 7,740-byte signature. |
| The specification, the Rust crate and its bindings ([leanVM](https://github.com/leanEthereum/leanVM)), the Lean 4 reference ([EthLib](https://github.com/ethereum/EthLib)) | Nothing. Key generation takes 32 uniform bytes. |
| [ERC-8517](https://eips.ethereum.org/EIPS/eip-8517) (Draft) | Validator and builder seeds only, under a tree of its own. ERC-8499 puts those keys out of its scope. |
| [SLIP-0027](https://github.com/satoshilabs/slips/blob/master/slip-0027.md) (Draft, merged 2026-12-01) | A registry of ML-DSA, ML-KEM, SLH-DSA, XMSS and LMS under SLIP-21 labels. No leanSPHINCS. It rejects the "new master key string, hardened only" route of SLIP-0010. |
| Bitcoin ([BIP-360](https://github.com/bitcoin/bips/blob/master/bip-0360.mediawiki)) | No derivation, and no signature scheme yet. |

So there is nothing to register, and a purpose number is the wrong tool: [BIP-43](https://github.com/bitcoin/bips/blob/master/bip-0043.mediawiki) purposes belong to BIP-32 paths, and neither Draft uses one. (An earlier revision of this RFC used a SLIP-10-style tree under `m/8141'/…`. 8141 is the number of the frame-transaction EIP, not a registered purpose, and "HMAC-SHA512 over the BIP-39 seed, under its own label" is one of the divergences ERC-8499 was written to end.)

**Until a proposal defines the key type**, `pq-hash` derives leanSPHINCS keys under key types of its own, as the ERC allows a definer to: `anywallet.tech/lean-sphincs/draft-0-testnet/<family>` (`leanSphincsKeyType(family)`), with `<family>` one of `evm`, `solana`, `ton`, `tron`, `btc`, `near`, `zcash`, the SDK's own family names. The definer name is the project's root domain, which is what the maintainers asked for: a docs host is a hosting detail. Once a real key is derived, a change to the key type moves every key. So the draft is built to never produce a real key:

- **Every key type says `draft` and `testnet`.** ERC-8499 requires another string for another procedure, so a final key type is a different string. No key of the draft is ever a key of the final scheme, and nobody has to keep the draft alive for mainnet funds. A change to the draft is a new string, never an edit. The key type is stored with every key.
- **Locked to testnets in code**, not only in the README (`packages/pq-hash/src/testnets.ts`). While `PQ_TESTNET_ONLY` is `true`, every place that ties a key to a chain calls `assertPqTestnet(chain)`:
  - both signers refuse a signature without a chain or for a chain outside `PQ_TESTNET_CHAINS`. For a `pqDigest` the chain is read from the digest, so it cannot be misstated. For a transaction hash, which does not show its chain, the caller states it (`PqSignOptions.chain`); the Step 2 transport passes the chain id it built the transaction with. An external signer (native module, HSM) is not even asked;
  - `commitBindings` refuses a binding for a mainnet address, because a published commitment is for good;
  - the account and vault address builders of Steps 2 and 3 must make the same call before they compute an address.

  The list is an allowlist, equal to the SDK's default testnets (`DEFAULT_TESTNETS` in `networks`; a test keeps them equal), so an unknown chain is locked by default. There is no option that opens the lock. What it cannot do: stop someone who copies a public key into other code or edits the file. The scheme functions and the derivation take no chain and are not behind it, and for a transaction hash the lock rests on the chain the caller states. It stops accidents, and it keeps the SDK from producing or using a mainnet key of a draft key type.

**How it gets settled**, in this order of preference:

1. The proposal that standardizes the leanSPHINCS account (or the scheme itself, once its parameter set is final) defines the key type, `eip-N/…` or `erc-N/…`. We ask for it on ERC-8499's discussion thread and in EIPs#12616, and adopt it unchanged **as the key type of the EVM family**: an Ethereum account's key is then the one every Ethereum wallet restores.
2. The other six families need strings too, and an Ethereum proposal has no reason to name Tron or Solana. Two ways, in order of preference: the same proposal lets a key type carry a chain-family suffix (one sentence in it, and every wallet agrees on the names); or a short ERC of ours, with the other wallets that ship leanSPHINCS as co-authors, lists one key type per family and final parameter set, with vectors. If nobody defines the EVM one either, that ERC defines all seven.
3. If ERC-8499 itself changes before it is Final (its key-type naming changed on the day it was merged), we follow it. The draft key type costs nothing to move.

The lock opens in one release, which does all of this at once: takes the published key type, pins its vectors in `conformance/vectors/derivation.json` under a new `pq` section, and follows the audit. Draft keys are not migrated: they were testnet keys.

### 5.4 Implementation

**An implementation is in this pull request.** `packages/pq-hash/src/lean-sphincs.ts` is leanSPHINCS (key generation, signing, verification) in under 500 lines of TypeScript, comments included, written from the spec. It reproduces the reference known-answer vectors **byte for byte**: 2 key-generation and 3 signing vectors from EthLib, as vendored in leanVM. Its verifier takes exactly the 515 permutations the spec states, and it rejects tampered signatures. It is unaudited, and the package is private.

The measurements in 5.5 decide the split:

- **`@anywalletkit/pq-hash` (pure TypeScript).** Key generation, signing and verification. It signs wherever JavaScript runs on a JIT: Node (backend bots) and the browser extension (`extension-kit` targets Chromium, which is V8). It **verifies** everywhere, Hermes included.
- **`@anywalletkit/pq-hash-react-native` (native, new, built by the maintainers).** Key generation and signing on phones: one portable C file (Keccak-f and the scheme) behind an Expo module, built like `secure-storage-react-native`. Pure-TypeScript signing on Hermes takes 17–33 s on a desktop-class CPU (5.5), so it cannot ship. The maintainers' first milestone, as they report it in [issue 83](https://github.com/ultratestbro/anywalletkit/issues/83): the C core gives the 5 reference vectors byte for byte, agrees with this package on 256 of 256 random cross-checks in both directions (C signs and TypeScript verifies, and the reverse), is clean under ASan and UBSan, and signs in about 119 ms on an M2 (57 ms with the kept top tree). It is not yet built into an app or measured on a device. Its wrapper checks the public key against the seed and keeps a top tree only from the same session, as the TypeScript signer does.
- **The TypeScript verifier checks every native signature before it is released** (5.2). Two independent implementations must agree on every signature, which catches a miscompiled or faulted native signer.
- **SLH-DSA (and the opt-in lattice tier):** `@noble/post-quantum@0.7.1`, pinned exactly. It is self-audited only and makes **no constant-time claim** ([README](https://github.com/paulmillr/noble-post-quantum)). Hash-based signing leaks less through side channels than Falcon: secrets only enter PRF calls, and there is no secret-dependent floating point.
- **Cross-implementation checks (CI, Node only):** EthLib's known-answer vectors (key generation, signing, verification, pinned by `SHA256SUMS`); the Rust reference through `@kevaundray/lean-pq` ([npm](https://www.npmjs.com/package/@kevaundray/lean-pq), N-API, Node only) on random messages; SLH-DSA against NIST ACVP vectors; an EVM verifier on anvil (6.4).

The README says native code lives only in the optional storage packages. A native signer is a new exception to that rule, and the maintainers accepted it (Q5).

### 5.5 Performance (measured)

Measured on 2026-12-04 with the prototype, single thread, Apple M4 Max. "Unrolled" is a Keccak-f written on local 32-bit variables; "naive" indexes a typed array. The Hermes VM is the one from `react-native@0.81.5`, the binary this repo's `pnpm test:hermes` uses, run with `-O`.

| Operation | Node 26 (V8), `@noble/hashes` Keccak | Node 26 (V8), unrolled | Hermes, unrolled | Hermes, naive |
|---|---|---|---|---|
| Key generation | 0.48 s | 0.29 s | **18 s** | 55 s |
| Sign | 0.87–0.96 s | 0.53 s | **33 s** | 101 s |
| Sign, top tree kept from key generation (5.3) | 0.40–0.48 s | 0.28 s | **17 s** | 52 s |
| Verify | 1.0 ms | 0.6 ms | **35 ms** | 104 ms |

What this means:

- **V8 is fine.** Bots and the extension can sign in pure TypeScript.
- **The Hermes interpreter is about 60 times slower than V8 on this workload**, and a mid-range Android phone is slower than an M4 Max. Pure-TypeScript signing cannot meet any usable budget on a phone.
- **Verification on Hermes is cheap** (35 ms with the unrolled Keccak; 100 ms for the package as shipped, in this repo's `pnpm test:hermes`), so verify-before-release stays in TypeScript on every platform.
- A C implementation signs in about 165 ms on Apple Silicon according to a third-party repository ([lean-sphincs-evm](https://github.com/CruzMolina/lean-sphincs-evm)); we have not measured that ourselves.
- **Not measured:** real phones; Hermes V1 (the default from React Native 0.84, which ships to npm as a compiler only, with no standalone VM to run); WebAssembly on Hermes.

| Gate | Target | How |
|---|---|---|
| Sign on a phone (native module), p95 | ≤ 1 s on the reference Android device (Q5) | On-device harness, recorded per release |
| Verify on Hermes (TypeScript) | ≤ 300 ms on the reference Android device | `pnpm test:hermes` plus the on-device harness |
| Sign on V8 (TypeScript) | ≤ 1.5 s cold, ≤ 0.7 s with the top tree kept | `pnpm test` benchmark |
| Key generation | Once per account and unlock. The key stored in `AccountMeta.pq` is for display and is checked against it (5.3) | — |
| UI thread | Never blocked | The native module runs off the JS thread. The TypeScript signer exposes a chunked `signAsync` that yields every N permutations, for the extension's service worker. |

### 5.6 Why no stateful schemes for wallet keys

RFC 10033 ([text](https://www.rfc-editor.org/rfc/rfc10033.html)):
- "double-signing with the same OTS key allows forgeries";
- the state must be updated before the signature is released;
- never roll back: restoring a backup, a VM snapshot or a clone is reuse;
- multi-device use needs disjoint reservations.

A wallet seed gets restored onto new phones, synced across devices, and recovered from iCloud. Each of those silently rolls the state back. A real example of how badly one-time keys fail: `solana-winternitz` 0.1.x shipped **without the Winternitz checksum**, so a single observed signature allowed forgery. It was fixed in 0.2/0.3, which are incompatible with 0.1; the crate's own README now says the 0.1.x releases "must not be used" ([README](https://github.com/blueshift-gg/solana-winternitz), [crates.io](https://crates.io/crates/solana-winternitz)).

leanSPHINCS's 2^30 and SLH-DSA's 2^64 lifetimes are far beyond any wallet's lifetime, so **no counter is kept**. If a later PR adds a stateful scheme (for example SHRINCS for Bitcoin), it must copy SHRINCS's rule: a key restored from the seed comes back marked `LOST` and signs only statelessly ([Blockstream](https://blog.blockstream.com/shrincs-324-byte-stateful-post-quantum-signatures-with-static-backups/)).

### 5.7 The lattice tier: opt-in only

`ml-dsa-44`, `ml-dsa-65` and `falcon-512` exist only because chains offer them (Solana recovery keys, NEAR, the EVM precompile drafts).
- A `PqSigner` for them can only be built with `{ allowLattice: true }`.
- The kit's `WriteIntent.pq.assumption` is `'lattice'`, so a `confirm` screen can say so.
- `policies.requireHashBased` (default `true` once Step 1 ships) refuses lattice signatures unless the app turns it off.
- A lattice key is accepted only as an **additional required signature** next to leanSPHINCS, never as a key that can act alone (8.1).

---

## 6. Step 2: Ethereum's PQAI update — follow the standard leanSPHINCS account

### 6.1 The plan this follows

On 2026-12-04 Vitalik Buterin described the execution-layer transition ([post](https://x.com/VitalikButerin/status/2128671226604495203)). In short:

- **Protocol:** EIP-8141 (frames) plus a few companion EIPs: a way to permanently set the code of existing accounts (`SETCODEFROM`), and a leanSPHINCS frame. He calls the frame "not strictly necessary", because the scheme can be verified in the EVM, but useful for forward compatibility with EIP-8288.
- **Wallet:** "The bulk of the work is on the wallet side." A standardized, formally verified leanSPHINCS smart-contract account, which should work before Hegotá with an EVM implementation, be designed for mempools and FOCIL, and support the usual account-abstraction features.
- **Users:** wait for that wallet and switch to it. Multisig owners switch their signers to it.

What follows for this SDK:

1. **The SDK does not design, deploy or audit its own account contract.** It integrates the standard one when it is published. A wallet-SDK-specific account would split users across incompatible accounts and would need its own audit and formal verification.
2. **The SDK owns everything around the contract:** the key (Step 1), building and signing that account's transactions, fees, the review sheet, policies, and the migration flows.
3. **Every EVM network, not only L1.** The account is EVM bytecode and needs no protocol change, so it can run on every network in `networks`. L2s come first in practice, because 7,740 bytes of signature are cheaper there.

### 6.2 What is settled and what is not

| Piece | State on 2026-12-04 | What the SDK does about it |
|---|---|---|
| leanSPHINCS itself | Specified, with Lean 4 proofs in EthLib. "Not the definitive parameter set" (leanVM README). | Pinned scheme id (5.1). Key rotation is a required flow (6.3). |
| The standard account | "Efforts in progress". We found **no public specification or repository**. | Step 2 starts when it is published. Until then the SDK builds only what does not depend on it. |
| EVM verifier cost | A third-party Yul verifier of EthLib's leanSPHINCS runs in 114.6k gas, and a standalone transaction costs about 270–330k gas today because of the EIP-7623 calldata floor on 7,740 bytes ([lean-sphincs-evm](https://github.com/CruzMolina/lean-sphincs-evm), unaudited). Buterin's own range is 100–300k. [EIP-7976](https://eips.ethereum.org/EIPS/eip-7976) raises the floor to 64 gas per byte. It is Scheduled for Inclusion in Glamsterdam ([EIP-7773](https://eips.ethereum.org/EIPS/eip-7773): active on Sepolia since 2026-10-06, no mainnet date yet). After it the same transaction pays at least about 520k gas (519,064 by [sphincs.art](https://sphincs.art/v3-beta/)). | The fee estimate and the review sheet show the real cost. L2s are cheaper. |
| Public mempool | EIP-8141 caps validation at `MAX_VERIFY_GAS = 100,000`, signature checks included ([EIP-8141](https://eips.ethereum.org/EIPS/eip-8141)). An EVM verifier at ~115k is above that, so with today's constants a pure-EVM leanSPHINCS account would not be relayed by the public mempool. A native scheme (12,600 gas) would. Clients are tracking smart-wallet senders in the mempool ([besu#12112](https://github.com/besu-eth/besu/issues/12112)). | Transport is an adapter (6.3). Until this is resolved the SDK must support a bundler or private submission. Open question Q4. |
| Native wire format | [#12616](https://github.com/ethereum/EIPs/pull/12616) is a draft "sketch": scheme `0x3`, a 7,740 B signature, and the **32-byte public key itself as `signer`**. There is no address derived from a leanSPHINCS key; the account's code compares the key. Four alternative designs were implemented and measured, including "proof frames" under an EIP number that is not in the EIPs repository yet ([lambdaclass](https://github.com/lambdaclass/pq-hegota-comparison)). | Not hard-coded. One adapter per format, selected by network feature flag. |
| Hegotá | [EIP-8081](https://eips.ethereum.org/EIPS/eip-8081) (Draft): EIP-8141 and EIP-7805 (FOCIL) are Scheduled for Inclusion. The activation table is empty: **there is no date**. | Feature flags per network. Nothing in the SDK is tied to a date. |
| `SETCODEFROM` | [EIP-8298](https://eips.ethereum.org/EIPS/eip-8298), Draft, opcode `0xA7`. For Hegotá it is **only "Considered for Inclusion"** (EIP-8081). | The EOA migration flow (6.3) ships when it activates, in whichever fork that is. Until then the SDK does not promise same-address migration. |
| Aggregation | [EIP-8288](https://eips.ethereum.org/EIPS/eip-8288), Draft, requires 8141: 3,000 gas per signature, up to 16 signatures per transaction, and the signature bytes replaced by a recursive STARK. One client team's comparison places it in the fork after Hegotá ([lambdaclass](https://github.com/lambdaclass/pq-hegota-comparison)). | No wallet change: the wallet signs the same thing. |

### 6.3 What the SDK builds

1. **`PqEvmAccount implements IWalletAccount`** over the standard account.
   - Its address is the **account's** address: a new contract's address, or the user's existing EOA address after `SETCODEFROM`. It is not computed from the PQ key.
   - `sendTransaction` builds the transaction for the active transport and calls the `PqSigner`.
   - `sign()` / `signTypedData()` follow whatever message standard the account defines (ERC-1271 style). Until one exists they throw `NotImplementedError`.
2. **Transports** behind one interface (`PqEvmTransport`), chosen per network by feature flag:
   - before Hegotá: whatever the standard account specifies (not yet public);
   - EIP-8141 frame transactions, with the account's `VERIFY` code or a native scheme;
   - EIP-8288 aggregation later.
   Frame-transaction encoding is hand-written and byte-checked against execution-specs fixtures, like the hand-written NEAR borsh. If viem ships it first, we use viem and keep the vectors.
3. **Migration flows.**
   - **New account:** deploy the standard account with PQ key `Q`.
   - **Existing EOA, same address:** one ECDSA-signed transaction runs migration code that stores `Q` and calls `SETCODEFROM` on the standard account's code. After it is included, ECDSA can no longer originate transactions for that address (EIP-3607), and EIP-7702 can no longer re-delegate it ([EIP-8298](https://eips.ethereum.org/EIPS/eip-8298)). This needs the fork that activates EIP-8298 (6.2). It is **irreversible**, so the kit classifies it as its own write kind and the review sheet shows a danger screen. `extension-kit` keeps refusing code-setting requests that come from sites.
   - **With Bunker mode:** for a sealed address, that migration transaction is the first and last ECDSA signature the key ever makes.
   - **Multisig:** replace each owner with that owner's leanSPHINCS account. Safe support is already on this repo's roadmap.
   - **EIP-7702 delegation alone is never shown as post-quantum safe.** The ECDSA key can still sign and re-delegate.
4. **Key rotation.** The account must allow replacing `Q` (a changed parameter set, a compromised device, a server signer near 2^30). The SDK derives the next key from the same seed (the next ERC-8499 `account`, 5.3).
5. **Fees.** The 7,740-byte signature dominates the cost. Today that is the EIP-7623 floor. Under EIP-8141 the draft prices signature bytes by length, so "a wallet can compute the exact intrinsic gas before any signature exists" (#12616). The kit's `maxFee` policy applies as it does to ECDSA writes.
6. **Review and policies.** `tx-preview-evm` decodes frames (which frame calls what, who pays). `WriteIntent` gains `pq?: { algorithm, version, assumption: 'hash' | 'lattice' }`. `networks` gets per-network `features` flags; mainnet stays off until the standard account and the scheme are final.

### 6.4 What the SDK does not build

- Its own account contract or verifier contract.
- Mainnet support for unaudited third-party contracts (existing leanSPHINCS Safe guards and 7702 delegates are labelled as stopgaps by their own authors).
- A testnet-only cross-check is in scope: sign with the TypeScript and native signers, verify with an EVM verifier on anvil, as a third independent implementation.

---

## 7. Step 3: leanSPHINCS on every other chain (lean vaults)

### 7.1 The idea

Ethereum's plan puts funds in an account whose only authority is a leanSPHINCS key, checked by code. Nothing in that idea is specific to Ethereum. Verifying a leanSPHINCS signature takes at most 515 Keccak-f permutations and no other primitive; a third-party EVM verifier is about 1.9 KB of bytecode ([lean-sphincs-evm](https://github.com/CruzMolina/lean-sphincs-evm)). So the same account can exist on any chain that has programmable accounts and Keccak-256.

A **lean vault** is an on-chain account that:

- holds the assets itself (not the user's ECDSA/Ed25519 account);
- stores one leanSPHINCS public key `Q` and a nonce;
- executes a payload only with a valid leanSPHINCS signature over a digest of five hashed fields: a domain tag, the chain id, the vault address, the nonce and the payload (`pqDigest` in `packages/pq-hash`);
- lets `Q` be replaced, signed by the current `Q`;
- has **no other way in**: no owner key, no upgrade key.

Anyone can submit the signed payload and pay the fee. That submitter is an ordinary ECDSA/Ed25519 account. If its key is broken, the attacker can spend the fee money and nothing else: the payload is fixed by the signature and the nonce.

Two pieces of Lean Ethereum's work carry this, and both rest on one assumption: Keccak-256, that is, the Keccak-f[1600] permutation behind it ([PQAI #1](https://blog.ethereum.org/2026/11/24/pqai-1)):

- **leanSPHINCS**: the signature, with its specification and security proof in Lean 4 ([EthLib](https://github.com/ethereum/EthLib)). Bindings for Python, Node.js, Java, Go, Zig and Nim are released from [leanVM](https://github.com/leanEthereum/leanVM), so custodians and backends on any chain can use the same key.
- **leanVM**: a hash-based zkVM that already aggregates leanSPHINCS signatures (690 per second on an M4 Max, by its README). It is the path to cheaper batches later, and one candidate prover for Section 9. Its README says it is not production ready.

### 7.2 Chain by chain

| Chain | Keccak-256 for contracts (source) | What holds the funds | How 7,740 bytes get there | Known / not known |
|---|---|---|---|---|
| EVM L1 and L2s | `KECCAK256` opcode | The standard leanSPHINCS account (Section 6) | Calldata today, frame signature after EIP-8141 | Third-party verifier: 114.6k gas |
| Tron | TVM opcode `0x20`; the TVM's opcodes are the EVM's plus TRON-specific additions ([docs](https://developers.tron.network/docs/opcodes)) | The same account bytecode, if it runs unchanged on the TVM | Calldata | Energy cost and transaction size limit not measured |
| Solana | `sol_keccak256` syscall ([agave](https://github.com/anza-xyz/agave/blob/master/syscalls/src/lib.rs)); a Keccak-p[1600] syscall is planned for Q1 2027 ([SIMD-0579](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0579-keccak-p1600-syscall.md), status "Idea"; it would make verification cheaper and is not needed for it) | A vault program: SOL, token accounts and stake authority held by program-derived addresses keyed by `Q` | Larger than a 4,096 B transaction: written to a buffer account in chunks, then executed. One transaction may be enough if [SIMD-0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md) (8,192 B) activates. | Compute units not measured |
| TON | `HASHEXT_KECCAK256` ([TVM assembler](https://github.com/ton-blockchain/ton/blob/master/crypto/fift/lib/Asm.fif)) | A wallet contract. Every TON wallet is already a contract that checks its own signature, so this is a new wallet code with `Q` in its StateInit. Its address is a hash that includes `Q`. | External message body, as a chain of cells | Gas not measured. TON Connect expects an Ed25519 key. |
| NEAR | `keccak256` host function ([near-sdk](https://docs.rs/near-sdk/latest/near_sdk/env/fn.keccak256.html)) | A contract account with no full-access key | Function-call arguments | Gas not measured |
| Bitcoin, Zcash transparent | No general contracts | **Not possible** without a fork | n/a | Bunker mode and Section 9 only |

The Winternitz vault on Solana ([repo](https://github.com/blueshift-gg/solana-winternitz-vault)) already shows the pattern: a program checks a hash-based signature with the Keccak syscall and releases funds held by a program-derived address. It uses one-time keys, so the SDK does not support it (5.6). A lean vault is the same pattern with a stateless key.

### 7.3 What the SDK builds, and what it does not

1. **`PqVaultAccount implements IWalletAccount`** for `wallet-tron`, `wallet-solana`, `wallet-ton` and `wallet-near`. Its address is the vault's. `sendTransaction` builds the payload, builds the digest with the domain-separation helper (5.2), signs with the `PqSigner`, and submits. By default the account's own classical key submits, since it only pays fees.
2. **No contract code in this repository.** Vault code is pinned by code hash or program id, the way protocol packages already pin third-party contracts (for example `protocol-staking-liquid-near` pins by account id and code hash). An unpinned or upgraded vault is refused.
3. **Reference vaults live in their own repository** (Q12). One per virtual machine: EVM/Tron bytecode, a Solana program, a TON contract, a NEAR contract. Each must reproduce EthLib's known-answer vectors on its chain's testnet, with its cost measured and published. On Ethereum a standard account is coming, so the SDK follows it (6.1). On the other chains none is, so someone has to port it. If a chain's own ecosystem publishes an audited leanSPHINCS account, the SDK switches to that one.
4. **Mainnet only after an audit of that chain's vault.** Until then `networks` keeps the feature flag off and everything runs on testnets.
5. **With Bunker mode:** the sweep out of a sealed address goes straight into the vault. Accounts that can never be sealed (Solana, NEAR implicit) are exactly the ones that gain most from a vault.

### 7.4 Limits

- **Bitcoin and Zcash transparent addresses.** No contracts, so a wallet cannot do this alone. Bunker mode and the seed-proof certificate (Section 9) are what is left.
- **Things tied to the native key.** A vault protects what can be moved into it. Validator identities, names, and positions in protocols that only accept a wallet's own signature stay on the classical key until the chain itself acts (Section 8).
- **dApp connections.** WalletConnect on Solana, TON Connect and NEAR wallet selectors expect the chain's native key. A vault is first a place to hold and transfer funds. dApp use needs each ecosystem's contract-wallet conventions.
- **Upgrade keys are a second door.** A Solana program with an upgrade authority, or a NEAR account with a full-access key, can be changed by that classical key. A vault must be immutable, or upgradable only by `Q`.
- **New code.** The Lean proof covers the scheme, not a contract written for another chain. Each vault needs its own audit.
- **Consensus.** A vault protects against a broken account key. The chain's own validator signatures are outside a wallet's reach.

---

## 8. Chain-native schemes: a second lock on top

### 8.1 The rule: a second lock, never a second door

A second signature scheme helps only when **both** signatures are required. A second key that can act **alone** makes the account as weak as the weaker of the two schemes. So:

- leanSPHINCS is always required.
- A chain-native key is added only where it can be an additional requirement, or where it is itself hash-based.
- Where a chain offers a lattice key that would act alone, the SDK does not register it unless the app sets `allowLattice` and the user confirms a screen that says so.

### 8.2 Solana

Solana plans a native program in which users pre-register recovery keys under several schemes; if a scheme breaks, the network stops accepting it and moves to a key the user still holds ([Solana Foundation](https://solana.com/news/solana-is-going-post-quantum)). Offered: Falcon-512, ML-DSA-44, SLH-DSA-128s. Planned for Q1 2027, target 2027-03-31.

- **The SDK registers an SLH-DSA-128s recovery key** for the Ed25519 account: it is hash-based (FIPS 205). This covers what a vault cannot hold (7.4) and the account that pays fees.
- **Falcon-512 and ML-DSA-44 are not registered by default.** A recovery key takes over the account by itself, so a lattice recovery key would be a second door (8.1).
- **Second lock on the vault.** A vault can also require the owner account's own signature on the transaction (`nativeCosigner`). Then, after Solana's transition, both leanSPHINCS and the recovery scheme guard the vault.
- **Open.** Which SLH-DSA variant and context string the program verifies (SHA2 or SHAKE, pure or pre-hash) is not published (Q6). The scheme id pins it.
- **Size.** 7,856 B does not fit a 4,096-byte v1 transaction. Registration and recovery signatures are written in chunks to a buffer account, or follow whatever the program specifies. `wallet-solana` gets one chunked writer, shared with the vault (7.2). Every chunk's instruction is checked by the existing serialized guard, and `tx-preview-solana` gets a decoder for the recovery program.
- **Signing time.** About 1 s on M4/V8 (noble's own benchmark). We did not measure SLH-DSA on Hermes, but the leanSPHINCS result (5.5) says to expect tens of seconds there. So on phones registration goes through the native module (which then also needs SLH-DSA-SHA2 from a vetted C implementation) or is done from a desktop or backend. Registration is one-off, which makes the second option acceptable as a start.
- Solana also plans seed-ownership proofs (Ed25519-PoKoS). See 9.2.

### 8.3 NEAR

NEAR's native scheme is ML-DSA-65 ([NEP-645](https://github.com/near/NEPs/blob/master/neps/nep-0645.md), protocol version 85). It is a lattice scheme, so it is never an account's only protection.

- A NEAR vault account holds **no full-access key of any scheme**. A full-access key can replace the contract.
- An ML-DSA-65 key can be the key that calls the vault, restricted to the vault's `execute` method (a function-call access key). That makes it a second lock: an attacker needs both ML-DSA-65 and leanSPHINCS. Whether NEP-645 keys can be function-call keys is to be confirmed (Q13).
- Related proposals, both open: [NEP-649](https://github.com/near/NEPs/pull/649) (ML-DSA-65 key derivation from BIP-39) and [NEP-666](https://github.com/near/NEPs/pull/666) (a post-quantum signature verification interface).

### 8.4 Bitcoin, Zcash, TON, Tron

- **Bitcoin.** Bunker mode now. Prefer BIP-84 over BIP-86 for bunker storage, because Taproot is exposed when funds arrive. Sweep change to a fresh address. P2MR address support when BIP-360 activates. A PQ signature scheme only once a soft fork defines one (SHRINCS, OP_CHECKSHRINCS and SLH-DSA variants are all proposals). If a soft fork adds a hash-based opcode, the leanSPHINCS key from Step 1 is the candidate key where the opcode allows it.
- **Zcash transparent.** Bunker mode and the certificate.
- **TON, Tron.** No native scheme, so the lean vault is the whole answer. A protected TON account must refuse TON Connect until it has moved to a leanSPHINCS wallet contract (4.1).

---

## 9. What cannot move: seed-rooted ownership proofs

### 9.1 The gap

Sections 6 to 8 protect funds that move behind a leanSPHINCS key. Three things are left out:

- Bitcoin and Zcash transparent addresses, where no contract can hold funds;
- accounts whose owner did not migrate before a break;
- anything bound to the old address itself.

For these the wallet needs one more tool, and it should not depend on which chain moves first.

### 9.2 The observation: the seed is a hash-based root of trust on every chain

For every account the keyring derives from a mnemonic, the path from the user's secret to the address goes through hash functions until the very last step:

```
mnemonic ──PBKDF2-HMAC-SHA512──▶ seed (64 B) ──HMAC-SHA512 (BIP-32 / SLIP-10, per path level)──▶ child key ──curve──▶ public key ──▶ address
```

An attacker who breaks the curve (Shor, or a classical AI-found attack) gets the **private key** of an exposed public key. They do **not** get the seed: that would need inverting HMAC-SHA512 / PBKDF2.
- On Ed25519 chains (Solana, TON, NEAR) the separation goes one step further. The attacker recovers the scalar `a = clamp(SHA-512(k))[:32]`, which is enough to forge signatures, but not the 32-byte RFC 8032 seed `k` itself ([ePrint 2025/1368](https://eprint.iacr.org/2025/1368)).
- TON-native 24-word sources (`tonMnemonic`) are also PBKDF2/HMAC-rooted. Only `privateKey` sources have no hash pre-image.

So **"I know the seed that derives this address"** stays a statement only the owner can prove, on every chain, even after the curve falls. A zero-knowledge proof of that statement is post-quantum and AI-resilient if the proof system's soundness rests **only on hashes**: a STARK / FRI-based proof, never wrapped in a pairing SNARK such as Groth16. This idea has been proposed for Ethereum's emergency fork ([Buterin](https://ethresear.ch/t/how-to-hard-fork-to-save-most-users-funds-in-a-quantum-emergency/18901)) and for EdDSA chains, with a proof of concept at ~6.2 s proving, ~2.3 s verifying and a 5.4 MB proof ([ePrint 2025/1368](https://eprint.iacr.org/2025/1368)). It has also been extended to HD wallets, with the proof split into a per-key derivation proof and a per-message signing proof ([ePrint 2026/1508](https://eprint.iacr.org/2026/1508)).

Solana has announced this as part of its plan: Ed25519-PoKoS, a zero-knowledge proof of ownership of Ed25519 keys that stays usable after a curve break. It covers seed-derived keys, and developers are asked to plan support for it ([Solana Foundation](https://solana.com/news/solana-is-going-post-quantum)). We found no public specification yet. The SDK's certificate (9.3) is built so that the chain-specific proof can be swapped in.

### 9.3 What the SDK ships: the wallet half, which needs no chain's permission

1. **Hygiene that keeps the proof possible (Step 1, now).**
   - `scanExposure` reports `seedRooted: true | false` per account. Imported private keys are `false`, and the UI says plainly that they cannot be rescued by a seed proof.
   - **Never export an extended public key (xpub) for a non-hardened path** (EVM `…/0/i`, BTC `…/0/i`, Tron, Zcash) from a protected source. An xpub plus **one** child private key gives the parent private key and every sibling (BIP-32), and a quantum attacker gets that child private key from any exposed public key. The `/0/i` levels are non-hardened in the standard paths this SDK uses for compatibility (Section 4.1).
   - Keep the seed and the BIP-39 passphrase recoverable: no "convert this account to an imported key" flows for protected sources.
2. **A leanSPHINCS key for every chain (Step 1).** The same derivation as 5.3 gives one leanSPHINCS public key `Q` per account and chain family, including the families with no PQ scheme yet (Bitcoin, Zcash). It is a 32-byte value that a vault, a recovery program or a future fork can name.
3. **The migration certificate (new: `@anywalletkit/seed-proof`, research track).**

```ts
interface MigrationCertificate {
  version: 'awk-seed-proof/v0'
  chain: string                 // CAIP-2, e.g. 'bip122:000000000019d6689c085ae165831e93'
  address: string               // the legacy address A
  path: string                  // derivation path (public; it reveals nothing secret)
  pq: { algorithm: PqAlgorithm; version: string; publicKey: string }   // the new key Q
  context: string               // domain separation: chain rule / recovery program / fork id + nonce
  proofSystem: string           // pinned prover + version; hash-based soundness only
  proof: Uint8Array
}
// Statement: ∃ seed : address_chain(derive_curve(seed, path)) = A  ∧  pq_pub(derive_pq(seed, path)) = Q
// Public inputs: chain, A, path, Q, context.  Witness: the 64-byte seed (never leaves the device).
```

   - **Prover:** Node / desktop first. Proving is rare (once per account, at migration time) and needs the seed, so there is **no remote prover**: a server would need the seed. Mobile proving comes later if Hermes or WASM performance allows.
   - **Verifier:** pure TS, so a custodian, a bridge, an exchange, a court or a chain's tooling can check a certificate without our code holding anything secret.
   - The statement is the same shape for every chain. Only `address_chain` (keccak / hash160 / Ed25519 / TON StateInit hash / NEAR hex) and `derive_curve` (BIP-32 or SLIP-10) differ, and those are the derivations the conformance vectors already pin.
4. **Optional pre-commitment (front-running defence).** Before any break, a holder can publish a **salted hash commitment** per chain family, a Merkle root over every `(chain, A, Q)` binding of that family, timestamped on Ethereum by default (a calldata transaction from an already-exposed account), so that one chain is the common clock for every other chain's bindings. An OpenTimestamps proof on Bitcoin is an alternative. It reveals nothing and costs no exposure. A later chain rule can prefer bindings committed before the break. This is the commit–delay–reveal approach proposed for Bitcoin ([Stewart et al. 2018](https://pmc.ncbi.nlm.nih.gov/articles/PMC6030263), [bitcoin-dev](https://groups.google.com/g/bitcoindev/c/LpWOcXMcvk8)). The SDK builds the commitment and its inclusion proofs. Where to publish it is the app's choice. One commitment covers one family (`commitBindings` refuses two): a root over two families would link their keys the day two of its leaves are opened, and the family is part of every leaf salt, so the commitments of one wallet share no value. Roots published from one address are linked by that address, whatever is in them: a wallet that wants its families unlinked publishes each root from an address of that family's own, or through a relayer.

### 9.4 What it needs from chains, stated plainly

This is nobody's main path. Ethereum's is account migration (Section 6), and its emergency seed-proof fork has not been adopted. Here it is a fallback for accounts that did not migrate in time, and the only wallet-side preparation available where no vault is possible.

A certificate **protects nothing until a chain accepts it**: an emergency fork that freezes curve spends and accepts seed proofs, a soft fork (Bitcoin), or a recovery program (Solana has announced one). None is live today. What the SDK can promise is that when any chain adopts such a rule, every seed-derived account in it is **ready**, with one certificate format across all chains, and that nothing the wallet did in the meantime (an exported xpub, an imported key, a lost passphrase) made the account unprovable.

| Chain | leanSPHINCS account or vault | Chain-native second lock | Seed-proof certificate | Bunker mode |
|---|---|---|---|---|
| EVM (L1, L2s) | Standard account (Step 2) | Not needed: leanSPHINCS is the native scheme | Ready (BIP-32 secp256k1) | Sealable |
| Tron | Vault (same bytecode, to be tested) | None | Ready | Sealable |
| Solana | Vault program | SLH-DSA-128s recovery key (target 2027-03-31) | Ready (SLIP-10, `k` not recoverable from `a`); Solana plans its own proof | Unsealable |
| TON | Wallet contract | None | Ready (BIP-39 or TON-native words) | Until the first transfer or TON Connect session |
| NEAR | Vault contract | ML-DSA-65 (lattice), as a cosigner only | Ready | Implicit accounts unsealable |
| Bitcoin | Not possible (no contracts) | None yet (BIP-360 P2MR has no scheme) | Ready | BIP-84 sealable, Taproot not |
| Zcash transparent | Not possible | None | Ready | Sealable |
| Any imported private key | As above | As the chain allows | **Not possible** (no seed) | As the chain allows |

---

## 10. Conformance and testing

| Suite | Content |
|---|---|
| `describePqSigner` (in this pull request: `packages/conformance/src/pq-signer-suite.ts`) | What every `PqSigner` promises: it states its scheme, version and limit; its public key is the same before and after every signature and is handed out as a copy; a signature verifies under that key and fails for a flipped bit in the message, the signature or the public key, the third signature as well as the first, each a new array; the caller's message and options are left as they were; it signs the bytes a `Uint8Array` holds, whatever the array's own methods answer, and refuses anything else; a signature without a context is refused; leanSPHINCS refuses any message that is not 32 bytes; 16 bytes in a row of a secret cannot be read from the object, from what it returns (with the buffers behind it) or from the errors it throws, in any encoding the suite knows; `dispose()` ends it for good, and a call in flight gives a right signature or a refusal. What it cannot see is listed in its doc comment (a secret behind a method it does not call, whether `dispose()` wiped the key, the rules of a chain beyond the refusals passed in), and a signer tests those itself. Known answers and the requests a signer must refuse are passed in. `pq-hash` runs it for both of its signers with EthLib's signing vectors and its own refusals (a mainnet, a hash without its chain, a digest `pqDigest` did not build). The suite's own tests run it against 46 signers that break one promise each, 26 of them by keeping the secret readable in a different way, and each one fails. Still to add: SLH-DSA from NIST ACVP; derivation vectors (seed → `SK.seed` → public key) in `conformance`'s vector file once the key type is final; the native signer, in the maintainers' pull request. |
| Cross-implementation (Node CI) | TypeScript signer vs Rust (N-API) on 10k random messages; TypeScript and native signers vs an EVM verifier on anvil (6.4); frame-transaction serialization vs execution-specs fixtures. |
| Hermes (`pnpm test:hermes`) | Derivation and **verification** of every PQ algorithm against the vectors, with timings recorded. Signing is not run on Hermes (5.5); the native signer is tested on devices. |
| `describePqVault` (new, Step 3) | Per chain, on its testnet or local validator: the vault verifier accepts EthLib's signing vectors and rejects single-bit flips; a replayed nonce fails; a payload for another vault or chain id fails; key rotation works and the old key then fails; a vault whose code hash is not pinned is refused; cost recorded. |
| `describeBunker` (new) | Exposure fixtures per chain family (recorded RPC answers); the ledger write happens before signing; refusal matrix of 4.2. |
| `describeSeedProof` (new, research track) | Certificate round trip for every chain family at `abandon … about` indexes 0–4; a wrong address, path, Q or context fails; a proof from a different seed fails; the verifier rejects any proof system outside the pinned list. |
| Live (devnet) | Once the standard account is published: one leanSPHINCS transaction per release on the current devnet, receipt recorded (as the repo already does with real-money swaps). |

---

## 11. Security considerations

1. **Draft churn.** Every external spec is a draft (8141, 8298, 8288, leanSPHINCS and its parameter set, the standard account, the Solana program). A changed parameter set means a new scheme id, new vault code and a key rotation on every chain at once: that is the price of one scheme everywhere, and the reason rotation is a required feature of every account and vault. Defence: versioned scheme ids, vectors pinned to commits, `features` flags per network, mainnet off until final.
2. **Unaudited cryptography.** `pq-hash` and its native twin are new code. It must not hold mainnet funds before an independent audit (budget and auditor: Q7). Until then it is published with `experimental` in its exports and its registry entry.
3. **Side channels in JS.** No constant-time guarantee in JS. Hash-based schemes reduce exposure (secrets only enter PRF calls). Verify-before-release (5.2) covers faults.
4. **Randomness.** leanSPHINCS is deterministic. SLH-DSA uses the deterministic variant by default. Hedged randomness, if used, goes through `crypto.getRandomValues`, which `runtime-hermes` already checks.
5. **The mixed-key period.** A PQ account is only as strong as its weakest key: a 7702-delegated EOA or a NEAR account with an Ed25519 full-access key is not PQ-only. The SDK reports `pqOnly: boolean` per account and the review sheet shows it.
6. **Reading the review sheet.** A 7,740-byte signature has nothing to show. What the user sees is the decoded transaction plus the scheme, exactly as for ECDSA.
7. **Proof-system assumptions.** A seed proof is only PQAI if its soundness is hash-only. A STARK wrapped in Groth16/PLONK-over-pairings (common in zkVMs to shrink proofs) reintroduces a curve assumption and is refused by the verifier's pinned list.
8. **Privacy.** `scanExposure` queries RPCs for every address of a source. That links them at the RPC provider. Default to the user's own RPCs (`onlyOwnRpc`) and offer a slow, randomized scan mode.
9. **One scheme is one point of failure.** If leanSPHINCS or Keccak-256 fails, every chain is affected together. On the device there is one more hash: the path from the BIP-39 seed to the leanSPHINCS secret is HKDF with HMAC-SHA512 (ERC-8499, 5.3), the primitive BIP-39 itself already uses. No chain verifies it, and breaking it means inverting a hash, not finding a collision. We accept this because the alternative is a different, less studied assumption per chain; chain-native second locks (Section 8) reduce it where they exist.
10. **Vault code.** A vault on a non-EVM chain is new contract code with no formal proof. It must be immutable or upgradable only by `Q`, pinned by code hash, and audited before mainnet (7.3, 7.4).
11. **One key on several chains.** leanSPHINCS verification checks no context, so a signature must be useless anywhere but where it was meant. Two things see to that. First, every signed 32 bytes bind their chain: an EVM transaction hash binds the chain id; everything else is a `pqDigest` over the chain, the account and the nonce, and the signer refuses a 'vault' or 'pq-message' signature over anything else. Second, a key belongs to one chain family (5.3): the signers refuse a chain of another family, so the key of an EVM account never signs for a Tron vault, and whatever it signs is worth nothing there, because that vault names another key. Inside a family the key is shared on purpose: one EVM key, the same address on every EVM network, as with ECDSA today. The 2^30 limit is shared by the chains of one key, which no wallet use approaches. What per-family keys do not hide: addresses of one family are linked to each other as before, and anything published for several families from one place (a commitment root from one address, 9.3) links them again.
12. **Stored public data.** The public key in the keyring's metadata, and anything else read from storage, can be changed by whoever can write there, without the seed. A signer that believes it signs under the wrong key or, with a stored top tree, opens one-time values of the real key for a digest that key never produced (5.3). So the signer trusts only the seed: it computes its public key and top tree from it at unlock, compares a stored public key and refuses a mismatch, and takes no top tree from outside. The same holds for a receive address: a wallet must not show one built from a stored key it has not checked in this session, or it may show an address someone else controls. And it holds for the request itself: the signer works on its own copy of the message and the options, a `pqDigest` counts only while the array still holds the bytes it was built with and only in the context of its domain, and a key held elsewhere (native module, HSM) is asked only after every check has passed.

13. **A transaction hash does not show its chain (open until Step 2).** In `evm-frame` and `evm-userop` the signer is handed 32 bytes and a chain the caller states. It checks that the chain is an EVM testnet, and it refuses an array `pqDigest` returned; it cannot tell that the bytes are a hash of a transaction on that chain. A *copy* of a `pq-message` digest for an EVM mainnet, or a mainnet transaction hash, is signed when the caller says "Sepolia". The maintainers pointed this out. The testnet lock in these two contexts therefore stops a wallet's own mistakes, not code that lies to the signer. Per-family keys bound the damage to the EVM family today. The fix belongs to Step 2 and is a rule for it: **the EVM path hands the signer the transaction, not its hash.** The signer computes the hash itself, reads the chain id from the bytes it hashes, and the `sign(hash)` form of these two contexts goes away. A test pins the limit until then and has to fail on the day it is closed (`pq-hash/tests/review-2026-12-04.test.ts`).
14. **The objects that carry bytes.** A `Uint8Array` is an object, and whoever made it can replace its iterator, its `length`, its `slice`. A signer that checks a message one way and copies it another can be shown one message while it signs a different one: the second review pass (2026-12-04) built an array that every check read as a testnet digest and that `Uint8Array.from` copied as a mainnet one, and both signers signed it. It was the one finding rated high. The rule since then, for every key, message, signature, payload and proof: one copy of the bytes the array holds is made first (`plainBytes`, which reads the storage and no property), every check and the signature use that copy, and anything that is not a `Uint8Array` is refused. Whatever comes back from a backend is copied the same way before it is verified, and the copy is what is released. `describePqSigner` hands every signer such an array (Section 10), so the native signer meets the same test. The same review found that a chain family was only a label for a key that does not come from the wallet seed (a bare secret seed, a key held elsewhere): the package now holds a public key to the first family it was used for, for as long as it runs, and the wallet stores the family with the key across sessions (5.3).

---

## 12. Alternatives considered

| Alternative | Why not (as the default) |
|---|---|
| Falcon-512 / ML-DSA-44 everywhere (small signatures, precompile drafts exist) | Structured lattices are exactly where AI-assisted cryptanalysis just produced new results. Falcon signing is hard to implement safely. Kept as an opt-in tier. |
| Wait for chains, ship nothing | Bunker mode is useful today, and devnets for 8141 / leanSPHINCS are already running. The signer, its native twin, the vectors and on-device measurements are real work that does not depend on any chain. |
| Pure TypeScript signing on React Native | Measured: 17–33 s per signature on Hermes on a desktop-class CPU (5.5). Kept for V8 and for verification only. |
| Our own leanSPHINCS smart account | Ethereum is standardizing and formally verifying one. A second one would fragment users and need its own audit (6.1). |
| Native frame scheme as the only EVM path | The frame is optional in the stated plan, its format is unsettled, and it arrives only with Hegotá. |
| Stateful leanXMSS / SHRINCS for small signatures | State plus phone backups means reuse, which means forgery (5.6). |
| Follow each chain's own post-quantum plan | Most of them are lattice-based or do not exist (1.2), each has its own key, implementation, audit and dates, and a user's safety would depend on the slowest or weakest one. Used only as a second lock (Section 8). |
| SLH-DSA (FIPS 205) as the one scheme everywhere | A NIST standard with a 2^64 limit, and a fair choice. Not chosen because Ethereum's account, its formal proofs and its aggregation are all being built around leanSPHINCS, and because it verifies with Keccak-256 alone. It stays available as a second lock. |
| Earlier smaller leanSphincs / SPHINCS- sets | Not what the EIPs specify, lifetimes not proven, a disclosed forgery bug. |

---

## 13. Roadmap

A date appears below only where a primary source states one. Everything else is a **trigger**: an event the SDK watches for, with the work it starts.

### Step 1: now

Nothing here depends on anything outside this repository. The "In this PR" column says what is already code; the rest of each row is listed file by file in [`0001/IMPLEMENTATION.md`](0001/IMPLEMENTATION.md).

| # | Deliverable | Done when | In this PR |
|---|---|---|---|
| 1a | **Bunker mode** (Section 4): `packages/bunker`, kit policy composition, `nextSealedIndex`, docs | `describeBunker` green on Node and Hermes. Exposure verified on recorded fixtures for EVM / BTC / Tron / Zcash. Unsealable chains reported. | Released from `main` as `@anywalletkit/bunker` 0.1.0 (ledger, sealability table, scan with an EVM probe and codes, policies, `judgeBunker` / `bunkerGate`, sweep target), with `@anywalletkit/extension-kit/bunker` for extensions. Not in this pull request any more; `examples/pqai` uses the released package |
| 1b | **leanSPHINCS signer** (Section 5): `PqSigner` in core, `externalPqSigner`, PQ derivation and vectors, leanSPHINCS in TypeScript and in the native module, SLH-DSA (noble), keyring `AccountMeta.pq` (state v2 and migration) | `describePqSigner` green on both signers against EthLib's vectors. Rust cross-check over 10k messages. The gates of 5.5 measured on the reference devices and published. | `PqSigner` in core; leanSPHINCS, the signer, the ERC-8499 derivation (one key type per chain family) and the testnet lock in `pq-hash`; `describePqSigner` in `conformance`, passed by both signers; verification runs in `pnpm test:hermes`. Not yet: SLH-DSA, keyring metadata. The native module is the maintainers' (5.4) |
| 1c | **One leanSPHINCS key per account and chain family**, stored as public metadata, and the optional commitment of every `(chain, address, Q)` binding of a family, anchored on Ethereum (9.3) | Derivation vectors pinned for all seven chain families. Commitment builder and inclusion proofs tested. | Seven draft key types and their derivation vectors; signers bound to one family; `commitBindings` (one family per commitment), `verifyBinding`. Not yet: keyring integration |

After Step 1 a user knows which keys are exposed, cannot expose a protected one by accident, and holds a leanSPHINCS key that signs and verifies on their device. **No mainnet funds are behind that key yet.** The one decision Step 1 needed, the native-module exception (Q5), was accepted.

### Step 2: after Ethereum's PQAI update

| # | Trigger | State on 2026-12-04 (source) | The SDK then ships | Gap closed for |
|---|---|---|---|---|
| 2a | The standard leanSPHINCS account is published, formally verified and audited | "In progress"; meant to work before Hegotá with an EVM verifier ([Buterin](https://x.com/VitalikButerin/status/2128671226604495203)). No public specification found. | `PqEvmAccount`, new-account and multisig flows, key rotation, fees, review. On every EVM network, L2s first. | **Funds that can move** (ETH, tokens, NFTs): into a new leanSPHINCS account. About 270–330k gas per L1 transaction today, about 520k after Glamsterdam (EIP-7976). No fork needed. |
| 2b | Hegotá activates with EIP-8141 | 8141 and 7805 (FOCIL) Scheduled for Inclusion; no activation date ([EIP-8081](https://eips.ethereum.org/EIPS/eip-8081)). Native scheme: open draft ([#12616](https://github.com/ethereum/EIPs/pull/12616)). | Frame transport; the native scheme if it is in the fork | **Cost and the public mempool.** 12,600 gas of verification in the draft, inside the 100,000 `MAX_VERIFY_GAS` limit. |
| 2c | `SETCODEFROM` activates | [EIP-8298](https://eips.ethereum.org/EIPS/eip-8298), Draft; only Considered for Inclusion for Hegotá | In-place EOA migration, as its own irreversible write kind | **The address itself**: same address, ECDSA origination disabled. Covers what cannot move (allowances, vesting, names, positions). |
| 2d | In-mempool aggregation activates | [EIP-8288](https://eips.ethereum.org/EIPS/eip-8288), Draft; after Hegotá | Nothing new: the wallet signs the same thing | **Cost at scale**: 3,000 gas per signature. |

**When the gap closes on Ethereum.**

- **Earliest: 2a.** For funds that can move, the gap closes the day the standard account is audited and live on a network. That needs no fork and no date from the protocol.
- **Fully: 2c.** For an address that has to stay the same, not before the fork that carries EIP-8298. It is not scheduled yet.
- **No primary source gives a date.** The activation table of EIP-8081 is empty. The SDK follows that EIP and turns on each network's feature flag when the fork is live there.
- **Until then: Bunker mode** (Step 1a) is the protection.

### Step 3: every other chain, on the same scheme and seed

**Order.** The maintainers take the SDK side of this step up after Step 2 (Q12). Nothing in Steps 1 and 2 depends on it. The reference vaults are contract code and live outside this repository (7.3), so they can be written and checked against the same reference vectors in the meantime; trigger 3a needs nothing from the SDK.

| # | Trigger | Depends on the chain? | The SDK then ships | Gap closed for |
|---|---|---|---|---|
| 3a | A reference vault per virtual machine passes EthLib's vectors on testnet, with cost measured (Tron, Solana, TON, NEAR) | **No** | `PqVaultAccount` per chain, testnet only; `describePqVault` | Nothing on mainnet yet |
| 3b | That chain's vault is audited | **No** | The mainnet flag for that chain | **Funds that can move** on that chain, including accounts Bunker mode cannot seal |
| 3c | A chain-native scheme is live: Solana recovery keys (native program Q1 2027, target 2027-03-31, [source](https://solana.com/news/solana-is-going-post-quantum)); NEAR ML-DSA-65 (live, [NEP-645](https://github.com/near/NEPs/blob/master/neps/nep-0645.md)) | Yes | Recovery-key registration (SLH-DSA-128s); the cosigner option (8.2, 8.3) | A second lock; on Solana also what a vault cannot hold |
| 3d | A chain accepts seed-ownership proofs: Solana has announced Ed25519-PoKoS; Ethereum's emergency fork is not adopted; Bitcoin has none | Yes | Certificate tooling for that chain (Section 9) | Accounts that did not move; Bitcoin and Zcash transparent addresses |

**Where funds are safe against a broken curve, by chain.**

| Chain | Today | After Step 1 | The gap closes at | Without the chain's help? |
|---|---|---|---|---|
| EVM | Bunker mode by hand | Bunker mode enforced; key ready | 2a (funds that move), 2c (same address) | 2a yes, 2c no |
| Tron | Nothing | Bunker mode; key ready | 3b | Yes |
| Solana | Nothing (cannot be sealed) | Key ready | 3b; 3c for the native account | 3b yes |
| TON | Nothing | Bunker mode until first use; key ready | 3b | Yes |
| NEAR | Lattice key only | Key ready | 3b | Yes |
| Bitcoin, Zcash transparent | Bunker mode by hand | Bunker mode enforced; key and commitment ready | Only a fork (3d) | No |

**Audit gate.** No mainnet flag turns on before an independent review of `pq-hash`, the derivation, the transaction signing and, per chain, the vault. Report public, findings fixed, then `tier: core`.

**The ask is Step 1.** Steps 2 and 3 are direction, written down so that Step 1 is built to fit them. Each deliverable is its own PR with changesets, DCO sign-off, and `pnpm test`, `pnpm test:hermes`, `pnpm lint` and `pnpm pack:check` all green.

---

## 14. Open questions for maintainers

- **Q1.** Do you agree with `PqSigner` as a separate interface rather than widening `SignerCurve`/`SignScheme` (Section 3)? **Answered: yes.**
- **Q2.** The leanSPHINCS key type under ERC-8499 (5.3.1). **Mostly answered.** The draft's definer name is the root domain, `anywallet.tech`. **One key type string per chain family** (the second of three options: one key for every chain; one string per family; a fixed rule from account and family to an account number): families stay unlinked and ERC-8499 itself does not change. It is implemented (5.3). One thing stays open, and must be settled before a final key type:
  - **Who defines the final key types:** the leanSPHINCS account proposal for the EVM family, and for the other six either a family suffix that proposal allows or a short ERC from us and other wallets (the order of preference is in 5.3.1). The family names (`evm`, `solana`, `ton`, `tron`, `btc`, `near`, `zcash`) are the SDK's today; whoever defines the strings fixes the names.
- **Q3.** The standard leanSPHINCS account: where is its specification, and which transport does it use before Hegotá? We found no public repository as of 2026-12-04.
- **Q4.** The public mempool: with `MAX_VERIFY_GAS = 100,000`, does a leanSPHINCS account need the native scheme to be relayed, and which submission path should the SDK default to until then?
- **Q5.** A native signing module for React Native (5.4): is this exception to the "pure TypeScript chain packages" rule acceptable? Which Android device is the reference for the gates in 5.5? **Answered: accepted**, and the maintainers are building the module (5.4). The reference Android device is still open.
- **Q6.** Which SLH-DSA variant and context the Solana recovery-key program verifies, how it accepts signatures larger than 4,096 B, and where Ed25519-PoKoS is specified.
- **Q7.** Audit: who, and when (before any Step 2 or Step 3 mainnet flag). **Answered for now:** no auditor is chosen and the maintainers are not starting that yet. The testnet lock stays until there is one. What an audit has to cover is listed in `0001/IMPLEMENTATION.md` ("Before mainnet").
- **Q8.** Bunker mode defaults. `warn` or `enforce`? Should `kit` offer it as a one-liner (`new Wallet(…, { bunker })`)?
- **Q9.** The seed-proof prover: which hash-only STARK stack (Ethereum's leanVM, a Plonky3/FRI zkVM without a pairing wrapper, or another), and whether `seed-proof` lives in this repo or as a separate package.
- **Q10.** Should the certificate format be proposed as a cross-chain standard (CAIP / SLIP) so that forks and recovery programs on different chains accept the same object?
- **Q11.** This pull request carries Step 1 as code next to the RFC. Would you rather review the RFC alone first, with the code as separate pull requests per package? **Answered: yes.** `bunker` went first: it is on `main` and released. The RFC is discussed in [issue 83](https://github.com/ultratestbro/anywalletkit/issues/83). `PqSigner` and `pq-hash` stay on `feat/pqai` until the key type and the audit plan are settled.
- **Q12.** Lean vaults (Section 7): do you want this SDK to drive leanSPHINCS accounts on Tron, Solana, TON and NEAR? If so, where should the reference vaults live (they are contract code, so not in this repository), and which chain goes first? **Answered: not now.** The maintainers come back to it after Step 2. Still open for then: where the reference vaults live, and which chain goes first.
- **Q13.** NEAR: can an ML-DSA-65 key (NEP-645) be a function-call access key, so that it works as a second lock on a vault (8.3)?

---

## 15. About the proposer

Proposed by **La-Li-Lu-Le-Lo** (lalilulel0x), who would maintain `bunker` and `pq-hash`.

Commitments (from the form): built on the official specs and reference implementations listed here, Apache-2.0; every commit signed off (`git commit -s`); named as maintainer in each package; `@anywalletkit/conformance` passes before review.

---

## References

Primary sources only: specifications, improvement proposals, repositories, and the authors' own posts.

Lattice cryptanalysis
- Anthropic, lattice papers and Lean proofs: https://github.com/anthropics/formal-math/tree/main/lattices
- Analyses: Trail of Bits, 2026-12-01: https://blog.trailofbits.com/2026/12/01/answering-your-questions-about-anthropics-lattice-cryptography-results/ · PQShield: https://pqshield.com/publications/did-anthropic-break-pqc-no-far-from-it-and-here-is-why/
- J. Drake on the lattice papers: https://x.com/drakefjustin/status/2127538864520671319 · Bunker mode: https://x.com/drakefjustin/status/2128545577956782355

Ethereum: plan and Lean cryptography
- V. Buterin, execution-layer PQAI plan, 2026-12-04: https://x.com/VitalikButerin/status/2128671226604495203 · privacy protocols, same day: https://x.com/VitalikButerin/status/2128766956413259954
- Ethereum Foundation, *PQAI #0: Preparing Ethereum for a post-quantum, post-AI world*, 2026-11-23: https://blog.ethereum.org/2026/11/23/pqai-0 · *PQAI #1: One hash to rule them all — Keccak-256*, 2026-11-24: https://blog.ethereum.org/2026/11/24/pqai-1
- pq.ethereum.org: https://pq.ethereum.org/
- sphincs.art (leanSPHINCS parameter explorer, linked by J. Drake; v2.1 and v3-beta): https://sphincs.art/
- EthLib (Lean 4 reference and proofs, `EthLib/Cryptography/Sphincs`): https://github.com/ethereum/EthLib
- leanVM (leanSPHINCS and leanXMSS specs in `doc/`, Rust reference, vectors, bindings): https://github.com/leanEthereum/leanVM
- `@kevaundray/lean-pq` (Node binding of the Rust reference): https://www.npmjs.com/package/@kevaundray/lean-pq
- Buterin, *How to hard-fork to save most users' funds in a quantum emergency*: https://ethresear.ch/t/how-to-hard-fork-to-save-most-users-funds-in-a-quantum-emergency/18901

Ethereum: EIPs
- EIP-8081 Hardfork Meta, Hegotá: https://eips.ethereum.org/EIPS/eip-8081
- EIP-8141 Frame Transaction: https://eips.ethereum.org/EIPS/eip-8141 · leanSPHINCS scheme, open draft: https://github.com/ethereum/EIPs/pull/12616
- EIP-8298 SETCODEFROM: https://eips.ethereum.org/EIPS/eip-8298 · EIP-8288 in-mempool aggregation: https://eips.ethereum.org/EIPS/eip-8288 · EIP-7805 FOCIL: https://eips.ethereum.org/EIPS/eip-7805
- Calldata floor: EIP-7623: https://eips.ethereum.org/EIPS/eip-7623 · EIP-7976: https://eips.ethereum.org/EIPS/eip-7976 · EIP-7773 Hardfork Meta, Glamsterdam: https://eips.ethereum.org/EIPS/eip-7773
- Accounts: EIP-3607: https://eips.ethereum.org/EIPS/eip-3607 · EIP-7702: https://eips.ethereum.org/EIPS/eip-7702 · ERC-4337: https://ercs.ethereum.org/ERCS/erc-4337 · ERC-1271: https://ercs.ethereum.org/ERCS/erc-1271
- Lattice and registry drafts: EIP-7932: https://eips.ethereum.org/EIPS/eip-7932 · EIP-8051: https://eips.ethereum.org/EIPS/eip-8051 · EIP-8052: https://eips.ethereum.org/EIPS/eip-8052

Ethereum: implementations
- Third-party EVM verifier and C signer for EthLib's leanSPHINCS (unaudited): https://github.com/CruzMolina/lean-sphincs-evm
- Four native leanSPHINCS designs measured for Hegotá: https://github.com/lambdaclass/pq-hegota-comparison
- geth staged merge: https://github.com/ethereum/go-ethereum/pull/36144 · Besu: https://github.com/besu-eth/besu/issues/12110 · mempool for smart-wallet senders: https://github.com/besu-eth/besu/issues/12112 · devnet tracker: https://github.com/ethereum/execution-specs/issues/4069
- SPHINCS- (ethresear.ch): https://ethresear.ch/t/sphincs-minus-efficient-stateless-post-quantum-signature-verification-on-the-evm/25165 · repo: https://github.com/SoarinSkySagar/SPHINCS-

Solana
- Solana Foundation, *Solana Is Going Post-Quantum*, 2026-12-03: https://solana.com/news/solana-is-going-post-quantum
- SIMD-0579 Keccak-p[1600] syscall: https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0579-keccak-p1600-syscall.md
- SIMD-0385 Transaction v1: https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md · SIMD-0296 Larger transactions: https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0296-larger-transactions.md · SIMD-0742 8,192-byte limit: https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md
- `sol_keccak256` syscall (agave): https://github.com/anza-xyz/agave/blob/master/syscalls/src/lib.rs
- Winternitz vault: https://github.com/blueshift-gg/solana-winternitz-vault · `solana-winternitz`: https://github.com/blueshift-gg/solana-winternitz

NEAR, TON, Tron, Bitcoin
- NEP-645 ML-DSA-65 transaction signatures: https://github.com/near/NEPs/blob/master/neps/nep-0645.md · NEP-649 (open): https://github.com/near/NEPs/pull/649 · NEP-666 (open): https://github.com/near/NEPs/pull/666
- NEAR `keccak256` host function: https://docs.rs/near-sdk/latest/near_sdk/env/fn.keccak256.html
- TON TVM assembler (`HASHEXT_KECCAK256`): https://github.com/ton-blockchain/ton/blob/master/crypto/fift/lib/Asm.fif
- TRON TVM opcodes: https://developers.tron.network/docs/opcodes
- BIP-360 (P2MR): https://github.com/bitcoin/bips/blob/master/bip-0360.mediawiki · SHRINCS: https://blog.blockstream.com/shrincs-324-byte-stateful-post-quantum-signatures-with-static-backups/

Seed-rooted ownership proofs
- Baldimtsi, Chalkias, Roy, Sedaghat, *Post-Quantum Readiness in EdDSA Chains*, ePrint 2025/1368: https://eprint.iacr.org/2025/1368
- ZKPoSP for HD wallets, ePrint 2026/1508: https://eprint.iacr.org/2026/1508
- Stewart, Ilie et al., *Committing to quantum resistance* (commit–delay–reveal), Royal Society Open Science 2018: https://pmc.ncbi.nlm.nih.gov/articles/PMC6030263
- bitcoin-dev, *Post-Quantum commit / reveal Fawkescoin variant as a soft fork*: https://groups.google.com/g/bitcoindev/c/LpWOcXMcvk8

Key derivation
- ERC-8499 Hash-Based Key Derivation from BIP-39 (Draft): https://eips.ethereum.org/EIPS/eip-8499 · source and history: https://github.com/ethereum/ERCs/blob/master/ERCS/erc-8499.md · discussion: https://ethereum-magicians.org/t/erc-8499-hash-based-key-derivation-from-bip-39/30375
- ERC-8517 Post-Quantum Validator Seed Derivation (Draft, validators only): https://eips.ethereum.org/EIPS/eip-8517
- SLIP-0027 Hierarchical key generation without public derivation (Draft): https://github.com/satoshilabs/slips/blob/master/slip-0027.md · SLIP-0010: https://github.com/satoshilabs/slips/blob/master/slip-0010.md
- BIP-43 Purpose Field: https://github.com/bitcoin/bips/blob/master/bip-0043.mediawiki
- RFC 5869 (HKDF): https://www.rfc-editor.org/rfc/rfc5869

Standards and libraries
- FIPS 205 (SLH-DSA): https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.205.pdf
- NIST SP 800-208: https://csrc.nist.gov/pubs/sp/800/208/final · RFC 10033, *HBS: State and Backup Management*: https://www.rfc-editor.org/rfc/rfc10033.html
- `@noble/post-quantum`: https://github.com/paulmillr/noble-post-quantum · `@noble/hashes`: https://github.com/paulmillr/noble-hashes
