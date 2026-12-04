import { SignerError, externalPqSigner, type PqSignOptions, type PqSigner } from '@anywalletkit/core'
import { HBKD_VERSION, LEAN_SPHINCS_KEY_TYPE, derivePqSecretSeed } from './derive.js'
import { pqDigestChain, pqDigestDomain } from './digest.js'
import { assertPqTestnet } from './testnets.js'
import { toHex } from './keccak.js'
import { LEAN_SPHINCS, LEAN_SPHINCS_VERSION, leanSphincsKeygen, leanSphincsSign, leanSphincsVerify, type LeanSphincsTopTree } from './lean-sphincs.js'

/** The contexts leanSPHINCS signs in (the table in `@anywalletkit/core`'s `pq-signer.ts`). */
const CONTEXTS: readonly string[] = ['evm-frame', 'evm-userop', 'vault', 'pq-message']

/**
 * Contexts whose 32 bytes are not a chain's own transaction hash. For these the signer accepts
 * only a digest built by `pqDigest` for that same context, which binds the chain, the account and
 * a nonce.
 */
const DIGEST_CONTEXTS: readonly string[] = ['vault', 'pq-message']

/**
 * The checks every leanSPHINCS signature passes before any secret is touched or any backend is
 * asked: a context this scheme signs in, 32 bytes, a digest of this package where the context
 * needs one, and a chain this package may act for.
 *
 * In a digest context the chain is the one the digest names, so it cannot be misstated. In the
 * other contexts the 32 bytes are a chain's own transaction hash, which does not show its chain:
 * the caller states it in `options.chain`, and whoever builds the transaction passes its chain id.
 * There the lock rests on that statement: it stops a wallet's own mistakes, not a caller that lies.
 *
 * Returns copies of the message and the options. What was checked is what gets signed, whatever
 * the caller does with its own objects afterwards.
 */
function checkRequest(message: Uint8Array, options: PqSignOptions): { message: Uint8Array; options: PqSignOptions } {
  const context: unknown = options?.context
  const stated: unknown = options?.chain
  if (typeof context !== 'string' || context === '') throw new SignerError('A post-quantum signature needs a context.')
  if (!CONTEXTS.includes(context)) throw new SignerError(`leanSPHINCS signs in the contexts ${CONTEXTS.map((c) => `'${c}'`).join(', ')}; not in '${context}'.`)
  if (!(message instanceof Uint8Array) || message.length !== LEAN_SPHINCS.messageBytes) {
    throw new SignerError(`leanSPHINCS signs a 32-byte digest in a Uint8Array; got ${message instanceof Uint8Array ? `${message.length} bytes` : typeof message}.`)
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
  return { message: Uint8Array.from(message), options: Object.freeze({ context, chain }) }
}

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
 * A leanSPHINCS key held locally. The 32-byte secret seed lives in one `Uint8Array`, zeroized by
 * `dispose()`.
 *
 * The signer trusts nothing but the seed. Its public key and its top tree are computed from the
 * seed when it is built (one key generation, about 0.3 s on V8), never taken from stored data: a
 * public key from the keyring's metadata is only compared with the computed one, and a mismatch
 * ends construction. Every signature is then verified under that key before it is returned, which
 * stops a faulty computation from releasing a signature that helps a forger.
 *
 * Signing takes about half a second on V8. On Hermes it takes tens of seconds: phones sign through
 * the native module and use this package to verify (RFC 0001, section 5.5).
 */
export class LeanSphincsSigner implements PqSigner {
  readonly kind = 'seed' as const
  readonly algorithm = 'lean-sphincs' as const
  readonly version = LEAN_SPHINCS_VERSION
  readonly lifetime = LEAN_SPHINCS.lifetime
  /** How the key was derived from the BIP-39 seed: ERC-8499's version (`HBKD/v1`), or `none` for a bare secret seed. */
  readonly derivation: string
  /** The ERC-8499 key type the key was derived under; `null` for a bare secret seed. */
  readonly keyType: string | null
  /** The ERC-8499 account of the key; `null` for a bare secret seed. */
  readonly account: number | null
  private constructor(secretSeed: Uint8Array, account: number | null, expectedPublicKey?: Uint8Array) {
    this.derivation = account === null ? 'none' : HBKD_VERSION
    this.keyType = account === null ? null : LEAN_SPHINCS_KEY_TYPE
    this.account = account
    const { publicKey, topTree } = leanSphincsKeygen(secretSeed)
    if (expectedPublicKey !== undefined) {
      let diff = expectedPublicKey instanceof Uint8Array && expectedPublicKey.length === publicKey.length ? 0 : 1
      if (diff === 0) for (let i = 0; i < publicKey.length; i++) diff |= expectedPublicKey[i]! ^ publicKey[i]!
      if (diff !== 0) {
        secretSeed.fill(0)
        throw new SignerError('The stored leanSPHINCS public key is not the key of this seed: the stored data is wrong, or it is another seed or account. No signer was made; do not use the stored key or any address built from it.')
      }
    }
    PUBLIC_KEYS.set(this, publicKey)
    TOP_TREES.set(this, topTree)
    SECRETS.set(this, secretSeed)
    // Nothing on the object can be replaced or shadowed afterwards.
    Object.freeze(this)
  }

  /** The public key, computed from the seed. Available without a call; each read is a copy. */
  get publicKey(): Uint8Array {
    return Uint8Array.from(PUBLIC_KEYS.get(this)!)
  }

  /**
   * The key of `account` under the 64-byte BIP-39 seed, derived as ERC-8499 does (see
   * `derivePqSecretSeed`): a testnet key of the draft key type. Keeps no copy of the seed.
   *
   * `expectedPublicKey` is the public key the keyring stored for this account, if it has one. It
   * is checked against the key the seed gives, before anything can be signed.
   *
   * @throws {@link SignerError} when `expectedPublicKey` is not the key of this seed and account.
   */
  static fromSeed(seed: Uint8Array, account = 0, expectedPublicKey?: Uint8Array): LeanSphincsSigner {
    return new LeanSphincsSigner(derivePqSecretSeed(seed, 'lean-sphincs', account), account, expectedPublicKey)
  }

  /**
   * Wrap a 32-byte secret seed. Takes ownership of `secretSeed`: it is zeroized on dispose, and
   * also when `expectedPublicKey` (see {@link LeanSphincsSigner.fromSeed}) is not its key.
   *
   * @throws {@link SignerError} for a seed that is not 32 bytes, and for a wrong `expectedPublicKey`.
   */
  static fromSecretSeed(secretSeed: Uint8Array, expectedPublicKey?: Uint8Array): LeanSphincsSigner {
    if (secretSeed.length !== LEAN_SPHINCS.secretSeedBytes) throw new SignerError(`A leanSPHINCS secret seed is 32 bytes; got ${secretSeed.length}.`)
    return new LeanSphincsSigner(secretSeed, null, expectedPublicKey)
  }

  /** Public view only, for logs and serializers. */
  toJSON(): { kind: 'seed'; algorithm: 'lean-sphincs'; version: string; derivation: string; keyType: string | null; account: number | null; publicKey: string } {
    return { kind: this.kind, algorithm: this.algorithm, version: this.version, derivation: this.derivation, keyType: this.keyType, account: this.account, publicKey: toHex(this.publicKey) }
  }

  async getPublicKey(): Promise<Uint8Array> {
    seedOf(this)
    return this.publicKey
  }

  /**
   * Sign a 32-byte `message` for a testnet. `options.chain` is required unless the message is a
   * digest built by `pqDigest`, which names its chain.
   *
   * @throws {@link SignerError} after `dispose()`, without a context, for a message that is not 32
   * bytes, in the 'vault' and 'pq-message' contexts for bytes not built by `pqDigest`, and for a
   * chain that is missing or not a testnet (`PQ_TESTNET_ONLY`).
   */
  async sign(message: Uint8Array, options: PqSignOptions): Promise<Uint8Array> {
    const seed = seedOf(this)
    const request = checkRequest(message, options)
    let signature: Uint8Array
    try {
      signature = leanSphincsSign(seed, request.message, TOP_TREES.get(this))
    } catch (error) {
      // The seed array is the caller's old one (`fromSecretSeed` took ownership): it was changed.
      if (error instanceof RangeError) throw new SignerError('The secret seed of this signer was changed after the signer was made. Nothing was signed; make a new signer.')
      throw error
    }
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
  /** Asks the backend, HSM or native module for a signature of the 32-byte message. */
  sign: (message: Uint8Array, options: PqSignOptions) => Promise<Uint8Array>
  /** Called before every signature with the running count: enforce a budget well below 2^30 here. */
  onSign?: (count: bigint) => void | Promise<void>
  dispose?: () => void
}

/**
 * A leanSPHINCS key held elsewhere: an HSM, a backend, or the React Native native module. Every
 * signature it returns is verified here, in TypeScript, before it is released, so two independent
 * implementations have to agree. Like the local signer it acts only for testnets while the package
 * is locked (`PQ_TESTNET_ONLY`), and the backend is asked only after every check has passed, with
 * copies of the message and the options.
 */
export function externalLeanSphincsSigner(options: ExternalLeanSphincsSignerOptions): PqSigner {
  if (!(options.publicKey instanceof Uint8Array) || options.publicKey.length !== LEAN_SPHINCS.publicKeyBytes) throw new SignerError('A leanSPHINCS public key is 32 bytes in a Uint8Array.')
  const inner = externalPqSigner({
    algorithm: 'lean-sphincs',
    version: LEAN_SPHINCS_VERSION,
    lifetime: LEAN_SPHINCS.lifetime,
    publicKey: options.publicKey,
    verify: leanSphincsVerify,
    sign: options.sign,
    ...(options.onSign ? { onSign: options.onSign } : {}),
    ...(options.dispose ? { dispose: options.dispose } : {}),
  })
  return {
    ...inner,
    async sign(message, signOptions) {
      // The backend is asked only for what passed the checks: copies, not the caller's objects.
      const request = checkRequest(message, signOptions)
      return inner.sign(request.message, request.options)
    },
  }
}
