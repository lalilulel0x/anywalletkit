import { SignerError, externalPqSigner, type PqSignOptions, type PqSigner } from '@anywalletkit/core'
import { HBKD_VERSION, PQ_CHAIN_FAMILIES, derivePqSecretSeed, leanSphincsKeyType, pqFamilyOf, type PqChainFamily } from './derive.js'
import { pqDigestChain, pqDigestDomain } from './digest.js'
import { assertPqTestnet } from './testnets.js'
import { plainBytes, toHex } from './keccak.js'
import { LEAN_SPHINCS, LEAN_SPHINCS_VERSION, leanSphincsKeygen, leanSphincsSign, leanSphincsVerify, type LeanSphincsTopTree } from './lean-sphincs.js'

/** The contexts leanSPHINCS signs in (the table in `@anywalletkit/core`'s `pq-signer.ts`), and the chain families each exists in. */
const CONTEXTS: ReadonlyMap<string, readonly PqChainFamily[]> = new Map([
  // Ethereum's own transactions: the EVM networks and nothing else.
  ['evm-frame', ['evm']],
  ['evm-userop', ['evm']],
  // A lean vault: the chains that get one (RFC 0001, section 7.2). The EVM networks have the standard account instead.
  ['vault', ['tron', 'solana', 'ton', 'near']],
  ['pq-message', PQ_CHAIN_FAMILIES],
])

/**
 * Contexts whose 32 bytes are not a chain's own transaction hash. For these the signer accepts
 * only a digest built by `pqDigest` for that same context, which binds the chain, the account and
 * a nonce.
 */
const DIGEST_CONTEXTS: readonly string[] = ['vault', 'pq-message']

function familyOrThrow(family: PqChainFamily): PqChainFamily {
  if (!PQ_CHAIN_FAMILIES.includes(family)) throw new SignerError(`A leanSPHINCS key belongs to one chain family (${PQ_CHAIN_FAMILIES.join(', ')}); got '${String(family)}'.`)
  return family
}

/**
 * The checks every leanSPHINCS signature passes before any secret is touched or any backend is
 * asked: a context this scheme signs in, 32 bytes, a digest of this package where the context
 * needs one, a chain of the key's own family, and a chain this package may act for.
 *
 * In a digest context the chain is the one the digest names, so it cannot be misstated. In the
 * other contexts the 32 bytes are a chain's own transaction hash, which does not show its chain:
 * the caller states it in `options.chain`, and whoever builds the transaction passes its chain id.
 * There the family check and the lock rest on that statement: they stop a wallet's own mistakes,
 * not a caller that lies. Step 2 ends that: its EVM path takes the transaction and hashes it here.
 *
 * Returns copies of the message and the options. What was checked is what gets signed, whatever
 * the caller does with its own objects afterwards, and whatever it put on them before: the copy is
 * of the array's storage, and a digest is recognised by comparing that same storage.
 */
function checkRequest(message: Uint8Array, options: PqSignOptions, family: PqChainFamily): { message: Uint8Array; options: PqSignOptions } {
  const context: unknown = options?.context
  const stated: unknown = options?.chain
  if (typeof context !== 'string' || context === '') throw new SignerError('A post-quantum signature needs a context.')
  const families = CONTEXTS.get(context)
  if (!families) throw new SignerError(`leanSPHINCS signs in the contexts ${[...CONTEXTS.keys()].map((c) => `'${c}'`).join(', ')}; not in '${context}'.`)
  if (!families.includes(family)) throw new SignerError(`The '${context}' context exists in the chain families ${families.join(', ')}; this is the key of '${family}'.`)
  // The bytes that are signed: one copy of the array's own storage, made before any check reads it.
  // Not `Uint8Array.from`, which copies through an iterator the caller can replace.
  const bytes = plainBytes(message)
  if (!bytes || bytes.length !== 32) {
    throw new SignerError(`leanSPHINCS signs a 32-byte digest in a Uint8Array; got ${bytes ? `${bytes.length} bytes` : typeof message}.`)
  }
  if (stated !== undefined && typeof stated !== 'string') throw new SignerError('The chain of a signature is a CAIP-2 id.')
  const domain = pqDigestDomain(message)
  const named = pqDigestChain(message)
  let chain = stated
  if (DIGEST_CONTEXTS.includes(context)) {
    if (domain === undefined || named === undefined) {
      throw new SignerError(`A '${context}' signature needs a digest built by pqDigest: leanSPHINCS checks no context of its own.`)
    }
    if (domain !== context) throw new SignerError(`The digest was built by pqDigest for '${domain}', not for '${context}'.`)
    if (chain !== undefined && chain !== named) throw new SignerError(`The digest is for '${named}', not for '${chain}'.`)
    chain = named
  } else if (domain !== undefined) {
    throw new SignerError(`A digest built by pqDigest for '${domain}' is signed in the '${domain}' context, not in '${context}'.`)
  }
  assertPqTestnet(chain, `A leanSPHINCS '${context}' signature`)
  // One key per chain family: a key that signed for two would link the account's addresses across them.
  if (pqFamilyOf(chain) !== family) {
    throw new SignerError(`This is the leanSPHINCS key of the '${family}' family; '${chain}' belongs to ${pqFamilyOf(chain) ? `'${pqFamilyOf(chain)}'` : 'no family it knows'}. Each chain family has its own key.`)
  }
  return { message: bytes, options: Object.freeze({ context, chain }) }
}

/**
 * The chain family each public key was first used for, in this session. A key derived from the
 * BIP-39 seed belongs to its family by construction: the family is in the key type. A bare secret
 * seed and a key held elsewhere only come with the caller's word, so the word is held to: once a
 * public key has a family here, a signer for the same key in another family is refused. This
 * cannot see across sessions or devices; there the wallet that stores the key stores its family.
 */
const FAMILY_OF_KEY = new Map<string, PqChainFamily>()

function bindFamily(publicKey: Uint8Array, family: PqChainFamily): void {
  const id = toHex(publicKey)
  const bound = FAMILY_OF_KEY.get(id)
  if (bound !== undefined && bound !== family) {
    throw new SignerError(`This leanSPHINCS public key is already the key of the '${bound}' family in this session; it cannot also be the key of '${family}'. Each chain family has its own key.`)
  }
  FAMILY_OF_KEY.set(id, family)
}

/** Only the factories of this module can construct a signer: TypeScript's `private` is gone at run time. */
const INTERNAL = Symbol('LeanSphincsSigner')

/** The secret seed of every signer, outside the object: never an own property. */
const SECRETS = new WeakMap<LeanSphincsSigner, Uint8Array>()
/** The top tree of every signer, built from its own seed at construction: later signatures cost half. */
const TOP_TREES = new WeakMap<LeanSphincsSigner, LeanSphincsTopTree>()
/** The public key of every signer, computed from its seed. Outside the object, so nothing can replace it. */
const PUBLIC_KEYS = new WeakMap<LeanSphincsSigner, Uint8Array>()

function seedOf(signer: LeanSphincsSigner): Uint8Array {
  const seed = SECRETS.get(signer)
  if (!seed) throw new SignerError('This signer has been disposed.')
  return seed
}

/**
 * A leanSPHINCS key held locally: the key of one account in one chain family. The 32-byte secret
 * seed lives in one `Uint8Array` of the signer's own, zeroized by `dispose()`.
 *
 * The signer trusts nothing but the seed. Its public key and its top tree are computed from the
 * seed when it is built (one key generation, about 0.3 s on V8), never taken from stored data: a
 * public key from the keyring's metadata is only compared with the computed one, and a mismatch
 * ends construction. Every signature is then verified under that key before it is returned, which
 * stops a faulty computation from releasing a signature that helps a forger.
 *
 * It signs only for chains of its own family, so the same public key never appears in two.
 *
 * Signing takes about half a second on V8. On Hermes it takes tens of seconds: phones sign through
 * the native module and use this package to verify (RFC 0001, section 5.5).
 */
export class LeanSphincsSigner implements PqSigner {
  readonly kind = 'seed' as const
  readonly algorithm = 'lean-sphincs' as const
  readonly version = LEAN_SPHINCS_VERSION
  readonly lifetime = LEAN_SPHINCS.lifetime
  /** The chain family the key belongs to. The signer signs for no chain of another. */
  readonly family: PqChainFamily
  /** How the key was derived from the BIP-39 seed: ERC-8499's version (`HBKD/v1`), or `none` for a bare secret seed. */
  readonly derivation: string
  /** The ERC-8499 key type the key was derived under; `null` for a bare secret seed. */
  readonly keyType: string | null
  /** The ERC-8499 account of the key; `null` for a bare secret seed. */
  readonly account: number | null
  /** `secretSeed` is the signer's own array from here on: the factories hand in a fresh one. */
  private constructor(token: symbol, secretSeed: Uint8Array, family: PqChainFamily, account: number | null, expectedPublicKey?: Uint8Array) {
    if (token !== INTERNAL) throw new SignerError('Make a LeanSphincsSigner with LeanSphincsSigner.fromSeed or LeanSphincsSigner.fromSecretSeed.')
    this.family = family
    this.derivation = account === null ? 'none' : HBKD_VERSION
    this.keyType = account === null ? null : leanSphincsKeyType(family)
    this.account = account
    const { publicKey, topTree } = leanSphincsKeygen(secretSeed)
    if (expectedPublicKey !== undefined) {
      const expected = plainBytes(expectedPublicKey)
      let diff = expected && expected.length === publicKey.length ? 0 : 1
      if (expected && diff === 0) for (let i = 0; i < publicKey.length; i++) diff |= expected[i]! ^ publicKey[i]!
      if (diff !== 0) {
        secretSeed.fill(0)
        throw new SignerError('The stored leanSPHINCS public key is not the key of this seed: the stored data is wrong, or it is another seed, account or chain family. No signer was made; do not use the stored key or any address built from it.')
      }
    }
    try {
      bindFamily(publicKey, family)
    } catch (error) {
      secretSeed.fill(0)
      throw error
    }
    PUBLIC_KEYS.set(this, publicKey)
    TOP_TREES.set(this, topTree)
    SECRETS.set(this, secretSeed)
    // Nothing on the object can be replaced or shadowed afterwards.
    Object.freeze(this)
  }

  /** The public key, computed from the seed. Available without a call; each read is a copy. */
  get publicKey(): Uint8Array {
    const publicKey = PUBLIC_KEYS.get(this)
    if (!publicKey) throw new SignerError('Not a LeanSphincsSigner.')
    return new Uint8Array(publicKey)
  }

  /**
   * The key of `account` in `family` under the 64-byte BIP-39 seed, derived as ERC-8499 does (see
   * `derivePqSecretSeed`): a testnet key of that family's draft key type. Keeps no copy of the seed.
   *
   * `expectedPublicKey` is the public key the keyring stored for this account and family, if it
   * has one. It is checked against the key the seed gives, before anything can be signed.
   *
   * @throws {@link SignerError} for a seed that is not 64 bytes, an account outside 0 … 2^32 − 1,
   * a family the SDK does not have, and when `expectedPublicKey` is not the key of this seed,
   * account and family.
   */
  static fromSeed(seed: Uint8Array, family: PqChainFamily, account = 0, expectedPublicKey?: Uint8Array): LeanSphincsSigner {
    familyOrThrow(family)
    let secretSeed: Uint8Array
    try {
      secretSeed = derivePqSecretSeed(seed, 'lean-sphincs', account, family)
    } catch (error) {
      throw error instanceof RangeError ? new SignerError(error.message) : error
    }
    return new LeanSphincsSigner(INTERNAL, secretSeed, family, account, expectedPublicKey)
  }

  /**
   * A signer for a 32-byte secret seed, as the key of `family`. The signer keeps a copy of its
   * own: `secretSeed` stays the caller's, is not changed here, and is the caller's to zeroize.
   * Writing to it afterwards does nothing to the signer.
   *
   * Nothing in a bare seed says which family it is for: `family` is the caller's word. It is held
   * to within a session (the same key is refused for a second family), and no further. Keys for
   * real use come from {@link LeanSphincsSigner.fromSeed}, where the family is in the derivation.
   *
   * @throws {@link SignerError} for a seed that is not 32 bytes in a `Uint8Array`, a family the
   * SDK does not have, and a wrong `expectedPublicKey` (see {@link LeanSphincsSigner.fromSeed}).
   */
  static fromSecretSeed(secretSeed: Uint8Array, family: PqChainFamily, expectedPublicKey?: Uint8Array): LeanSphincsSigner {
    const own = plainBytes(secretSeed)
    if (!own || own.length !== 32) {
      own?.fill(0)
      throw new SignerError(`A leanSPHINCS secret seed is 32 bytes in a Uint8Array; got ${own ? `${own.length} bytes` : typeof secretSeed}.`)
    }
    try {
      familyOrThrow(family)
    } catch (error) {
      own.fill(0)
      throw error
    }
    return new LeanSphincsSigner(INTERNAL, own, family, null, expectedPublicKey)
  }

  /** Public view only, for logs and serializers. */
  toJSON(): { kind: 'seed'; algorithm: 'lean-sphincs'; version: string; family: PqChainFamily; derivation: string; keyType: string | null; account: number | null; publicKey: string } {
    return { kind: this.kind, algorithm: this.algorithm, version: this.version, family: this.family, derivation: this.derivation, keyType: this.keyType, account: this.account, publicKey: toHex(this.publicKey) }
  }

  async getPublicKey(): Promise<Uint8Array> {
    seedOf(this)
    return new Uint8Array(PUBLIC_KEYS.get(this)!)
  }

  /**
   * Sign a 32-byte `message` for a testnet of this key's chain family. `options.chain` is required
   * unless the message is a digest built by `pqDigest`, which names its chain.
   *
   * @throws {@link SignerError} after `dispose()`, without a context, in a context that does not
   * exist in this key's family, for a message that is not 32 bytes, in the 'vault' and
   * 'pq-message' contexts for bytes not built by `pqDigest`, and for a chain that is missing, of
   * another family, or not a testnet (`PQ_TESTNET_ONLY`).
   */
  async sign(message: Uint8Array, options: PqSignOptions): Promise<Uint8Array> {
    seedOf(this)
    const request = checkRequest(message, options, this.family)
    // Read again after the checks: they read the caller's options, and a getter there may have run `dispose()`.
    const seed = seedOf(this)
    const signature = leanSphincsSign(seed, request.message, TOP_TREES.get(this))
    if (!leanSphincsVerify(PUBLIC_KEYS.get(this)!, request.message, signature)) {
      signature.fill(0)
      TOP_TREES.delete(this)
      throw new SignerError('leanSPHINCS produced a signature that does not verify; nothing was released.')
    }
    return signature
  }

  /** Zeroize the secret seed. Idempotent; signing afterwards throws. */
  dispose(): void {
    SECRETS.get(this)?.fill(0)
    SECRETS.delete(this)
    TOP_TREES.delete(this)
  }
}

/** Options for {@link externalLeanSphincsSigner}. */
export interface ExternalLeanSphincsSignerOptions {
  publicKey: Uint8Array
  /** The chain family the key belongs to. The backend is asked for no chain of another. */
  family: PqChainFamily
  /** Asks the backend, HSM or native module for a signature of the 32-byte message. */
  sign: (message: Uint8Array, options: PqSignOptions) => Promise<Uint8Array>
  /** Called before every signature with the running count: enforce a budget well below 2^30 here. */
  onSign?: (count: bigint) => void | Promise<void>
  dispose?: () => void
}

/**
 * A leanSPHINCS key held elsewhere: an HSM, a backend, or the React Native native module. Every
 * signature it returns is verified here, in TypeScript, before it is released, so two independent
 * implementations have to agree. Like the local signer it acts only for testnets of its own chain
 * family while the package is locked (`PQ_TESTNET_ONLY`), and the backend is asked only after
 * every check has passed, with copies of the message and the options.
 */
export function externalLeanSphincsSigner(options: ExternalLeanSphincsSignerOptions): PqSigner & { readonly family: PqChainFamily } {
  // Every option is read once: what was checked is what the signer is made of.
  const { sign, onSign, dispose } = options
  const publicKey = plainBytes(options.publicKey)
  if (!publicKey || publicKey.length !== 32) throw new SignerError('A leanSPHINCS public key is 32 bytes in a Uint8Array.')
  const family = familyOrThrow(options.family)
  // The family of a key held elsewhere is the caller's word; it is held to within this session.
  bindFamily(publicKey, family)
  const inner = externalPqSigner({
    algorithm: 'lean-sphincs',
    version: LEAN_SPHINCS_VERSION,
    lifetime: LEAN_SPHINCS.lifetime,
    publicKey,
    verify: leanSphincsVerify,
    sign,
    ...(onSign ? { onSign } : {}),
    ...(dispose ? { dispose } : {}),
  })
  return Object.freeze({
    ...inner,
    family,
    async sign(message: Uint8Array, signOptions: PqSignOptions) {
      // The backend is asked only for what passed the checks: copies, not the caller's objects.
      const request = checkRequest(message, signOptions, family)
      return inner.sign(request.message, request.options)
    },
  })
}

// The getters and methods every signer shares cannot be replaced either.
Object.freeze(LeanSphincsSigner.prototype)
Object.freeze(LeanSphincsSigner)
