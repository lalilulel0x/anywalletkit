import { SignerError, externalPqSigner, type PqSignOptions, type PqSigner } from '@anywalletkit/core'
import { HBKD_VERSION, LEAN_SPHINCS_KEY_TYPE, derivePqSecretSeed } from './derive.js'
import { isPqDigest, pqDigestChain } from './digest.js'
import { assertPqTestnet } from './testnets.js'
import { toHex } from './keccak.js'
import { LEAN_SPHINCS, LEAN_SPHINCS_VERSION, leanSphincsKeygen, leanSphincsSign, leanSphincsVerify, type LeanSphincsTopTree } from './lean-sphincs.js'

/**
 * Contexts whose 32 bytes are not a chain's own transaction hash. For these the signer accepts
 * only a digest built by `pqDigest`, which binds the chain, the account and a nonce.
 */
const DIGEST_CONTEXTS: readonly string[] = ['vault', 'pq-message']

/**
 * The checks every leanSPHINCS signature passes before any secret is touched: 32 bytes, a digest of
 * this package in the digest contexts, and a chain this package may act for.
 *
 * In a digest context the chain is the one the digest names, so it cannot be misstated. In the
 * other contexts the 32 bytes are a chain's own transaction hash, which does not show its chain:
 * the caller states it in `options.chain`, and whoever builds the transaction passes its chain id.
 */
function checkRequest(message: Uint8Array, options: PqSignOptions): void {
  if (typeof options?.context !== 'string' || options.context === '') throw new SignerError('A post-quantum signature needs a context.')
  if (message.length !== LEAN_SPHINCS.messageBytes) throw new SignerError(`leanSPHINCS signs a 32-byte digest; got ${message.length} bytes.`)
  let chain = options.chain
  if (DIGEST_CONTEXTS.includes(options.context)) {
    const named = pqDigestChain(message)
    if (!isPqDigest(message) || named === undefined) {
      throw new SignerError(`A '${options.context}' signature needs a digest built by pqDigest: leanSPHINCS checks no context of its own.`)
    }
    if (chain !== undefined && chain !== named) throw new SignerError(`The digest is for '${named}', not for '${chain}'.`)
    chain = named
  }
  assertPqTestnet(chain, `A leanSPHINCS '${options.context}' signature`)
}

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
  /** How the key was derived from the BIP-39 seed: ERC-8499's version (`HBKD/v1`), or `none` for a bare secret seed. */
  readonly derivation: string
  /** The ERC-8499 key type the key was derived under; `null` for a bare secret seed. */
  readonly keyType: string | null
  /** The ERC-8499 account of the key; `null` for a bare secret seed. */
  readonly account: number | null
  /** Public key, available without a call. */
  readonly publicKey: Uint8Array

  private constructor(secretSeed: Uint8Array, account: number | null, known?: { publicKey: Uint8Array; topTree?: LeanSphincsTopTree }) {
    this.derivation = account === null ? 'none' : HBKD_VERSION
    this.keyType = account === null ? null : LEAN_SPHINCS_KEY_TYPE
    this.account = account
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
   * The key of `account` under the 64-byte BIP-39 seed, derived as ERC-8499 does (see
   * `derivePqSecretSeed`): a testnet key of the draft key type. Keeps no copy of the seed. Pass
   * `known.publicKey` from the keyring's metadata to skip key generation (about 0.3 s).
   */
  static fromSeed(seed: Uint8Array, account = 0, known?: { publicKey: Uint8Array; topTree?: LeanSphincsTopTree }): LeanSphincsSigner {
    return new LeanSphincsSigner(derivePqSecretSeed(seed, 'lean-sphincs', account), account, known)
  }

  /** Wrap a 32-byte secret seed. Takes ownership of `secretSeed` (zeroized on dispose). */
  static fromSecretSeed(secretSeed: Uint8Array, known?: { publicKey: Uint8Array; topTree?: LeanSphincsTopTree }): LeanSphincsSigner {
    if (secretSeed.length !== LEAN_SPHINCS.secretSeedBytes) throw new SignerError(`A leanSPHINCS secret seed is 32 bytes; got ${secretSeed.length}.`)
    return new LeanSphincsSigner(secretSeed, null, known)
  }

  /** Public view only, for logs and serializers. */
  toJSON(): { kind: 'seed'; algorithm: 'lean-sphincs'; version: string; derivation: string; keyType: string | null; account: number | null; publicKey: string } {
    return { kind: this.kind, algorithm: this.algorithm, version: this.version, derivation: this.derivation, keyType: this.keyType, account: this.account, publicKey: toHex(this.publicKey) }
  }

  async getPublicKey(): Promise<Uint8Array> {
    seedOf(this)
    return this.publicKey.slice()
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
    checkRequest(message, options)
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
 * implementations have to agree. Like the local signer it acts only for testnets while the package
 * is locked (`PQ_TESTNET_ONLY`).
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
      checkRequest(message, signOptions)
      return inner.sign(message, signOptions)
    },
  }
}
