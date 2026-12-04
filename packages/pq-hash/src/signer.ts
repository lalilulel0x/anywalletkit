import { SignerError, externalPqSigner, type PqSignOptions, type PqSigner } from '@anywalletkit/core'
import { derivePqSecretSeed } from './derive.js'
import { isPqDigest } from './digest.js'
import { toHex } from './keccak.js'
import { LEAN_SPHINCS, LEAN_SPHINCS_VERSION, leanSphincsKeygen, leanSphincsSign, leanSphincsVerify, type LeanSphincsTopTree } from './lean-sphincs.js'

/**
 * Contexts whose 32 bytes are not a chain's own transaction hash. For these the signer accepts
 * only a digest built by `pqDigest`, which binds the chain, the account and a nonce.
 */
const DIGEST_CONTEXTS: readonly string[] = ['vault', 'pq-message']

/** The secret seed of every signer, outside the object: never an own property. */
const SECRETS = new WeakMap<LeanSphincsSigner, Uint8Array>()
/** The top tree of every signer: public values, kept so that later signatures cost half. */
const TOP_TREES = new WeakMap<LeanSphincsSigner, LeanSphincsTopTree>()

function seedOf(signer: LeanSphincsSigner): Uint8Array {
  const seed = SECRETS.get(signer)
  if (!seed) throw new SignerError('This signer has been disposed.')
  return seed
}

/**
 * A leanSPHINCS key held locally. The 32-byte secret seed lives in one `Uint8Array`, zeroized by
 * `dispose()`. Every signature is verified before it is returned, which stops a faulty computation
 * from releasing a signature that helps a forger.
 *
 * Signing takes about half a second on V8. On Hermes it takes tens of seconds: phones sign through
 * the native module and use this class to verify (RFC 0001, section 5.5).
 */
export class LeanSphincsSigner implements PqSigner {
  readonly kind = 'seed' as const
  readonly algorithm = 'lean-sphincs' as const
  readonly version = LEAN_SPHINCS_VERSION
  readonly lifetime = LEAN_SPHINCS.lifetime
  /** Derivation path of this key, or `key` for a bare secret seed. */
  readonly path: string
  /** Public key, available without a call. */
  readonly publicKey: Uint8Array

  private constructor(secretSeed: Uint8Array, path: string, known?: { publicKey: Uint8Array; topTree?: LeanSphincsTopTree }) {
    this.path = path
    if (known) {
      this.publicKey = known.publicKey.slice()
      if (known.topTree) TOP_TREES.set(this, known.topTree)
    } else {
      const { publicKey, topTree } = leanSphincsKeygen(secretSeed)
      this.publicKey = publicKey
      TOP_TREES.set(this, topTree)
    }
    SECRETS.set(this, secretSeed)
  }

  /**
   * The key at `path` under the 64-byte BIP-39 seed (see `derivePqSecretSeed`). Keeps no copy of the
   * seed. Pass `known.publicKey` from the keyring's metadata to skip key generation (about 0.3 s).
   */
  static fromSeed(seed: Uint8Array, path: string, known?: { publicKey: Uint8Array; topTree?: LeanSphincsTopTree }): LeanSphincsSigner {
    return new LeanSphincsSigner(derivePqSecretSeed(seed, 'lean-sphincs', path), path, known)
  }

  /** Wrap a 32-byte secret seed. Takes ownership of `secretSeed` (zeroized on dispose). */
  static fromSecretSeed(secretSeed: Uint8Array, known?: { publicKey: Uint8Array; topTree?: LeanSphincsTopTree }): LeanSphincsSigner {
    if (secretSeed.length !== LEAN_SPHINCS.secretSeedBytes) throw new SignerError(`A leanSPHINCS secret seed is 32 bytes; got ${secretSeed.length}.`)
    return new LeanSphincsSigner(secretSeed, 'key', known)
  }

  /** Public view only, for logs and serializers. */
  toJSON(): { kind: 'seed'; algorithm: 'lean-sphincs'; version: string; path: string; publicKey: string } {
    return { kind: this.kind, algorithm: this.algorithm, version: this.version, path: this.path, publicKey: toHex(this.publicKey) }
  }

  async getPublicKey(): Promise<Uint8Array> {
    seedOf(this)
    return this.publicKey.slice()
  }

  /**
   * Sign a 32-byte `message`.
   *
   * @throws {@link SignerError} after `dispose()`, without a context, for a message that is not 32
   * bytes, or, in the 'vault' and 'pq-message' contexts, for bytes not built by `pqDigest`.
   */
  async sign(message: Uint8Array, options: PqSignOptions): Promise<Uint8Array> {
    const seed = seedOf(this)
    if (typeof options?.context !== 'string' || options.context === '') throw new SignerError('A post-quantum signature needs a context.')
    if (message.length !== LEAN_SPHINCS.messageBytes) throw new SignerError(`leanSPHINCS signs a 32-byte digest; got ${message.length} bytes.`)
    if (DIGEST_CONTEXTS.includes(options.context) && !isPqDigest(message)) {
      throw new SignerError(`A '${options.context}' signature needs a digest built by pqDigest: leanSPHINCS checks no context of its own.`)
    }
    const signature = leanSphincsSign(seed, message, TOP_TREES.get(this))
    if (!leanSphincsVerify(this.publicKey, message, signature)) {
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
 * implementations have to agree.
 */
export function externalLeanSphincsSigner(options: ExternalLeanSphincsSignerOptions): PqSigner {
  if (options.publicKey.length !== LEAN_SPHINCS.publicKeyBytes) throw new SignerError(`A leanSPHINCS public key is 32 bytes; got ${options.publicKey.length}.`)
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
      if (message.length !== LEAN_SPHINCS.messageBytes) throw new SignerError(`leanSPHINCS signs a 32-byte digest; got ${message.length} bytes.`)
      if (DIGEST_CONTEXTS.includes(signOptions?.context) && !isPqDigest(message)) {
        throw new SignerError(`A '${signOptions.context}' signature needs a digest built by pqDigest: leanSPHINCS checks no context of its own.`)
      }
      return inner.sign(message, signOptions)
    },
  }
}
