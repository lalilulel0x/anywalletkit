/**
 * Post-quantum signers (RFC 0001). A separate interface from {@link Signer} on purpose: a chain
 * manager calls `requireCurve` on what it is handed, so a post-quantum key behind `Signer` would
 * reach code that expects an ECDSA or EdDSA signature. Nothing takes a `PqSigner` unless it was
 * written for one.
 *
 * Core holds the interface and the wrapper for keys kept elsewhere. The schemes themselves live in
 * `@anywalletkit/pq-hash`.
 *
 * | context                    | scheme         | message                                              |
 * |----------------------------|----------------|------------------------------------------------------|
 * | `evm-frame`                | `lean-sphincs` | EIP-8141 signature hash (32 bytes)                   |
 * | `evm-userop`               | `lean-sphincs` | the account's operation hash (32 bytes)              |
 * | `vault`                    | `lean-sphincs` | a vault digest built by `pq-hash` (32 bytes)         |
 * | `pq-message`               | `lean-sphincs` | a message digest built by `pq-hash` (32 bytes)       |
 * | `solana-recovery-register` | `slh-dsa-*`    | what the recovery-key program specifies              |
 * | `solana-recovery-sign`     | `slh-dsa-*`    | what the recovery-key program specifies              |
 */
import { SignerError } from './errors.js'

/**
 * Signature schemes a {@link PqSigner} can carry. The first four are hash-based. `ml-dsa-*` and
 * `falcon-512` are lattice schemes: they exist because some chains verify them, and a signer for
 * one is built only with an explicit opt-in.
 */
export type PqAlgorithm =
  | 'lean-sphincs'
  | 'slh-dsa-sha2-128s'
  | 'slh-dsa-sha2-128f'
  | 'slh-dsa-shake-128s'
  | 'ml-dsa-44'
  | 'ml-dsa-65'
  | 'falcon-512'

/** What a scheme's security rests on: hash functions only, or a structured lattice problem. */
export type PqAssumption = 'hash' | 'lattice'

/** The assumption behind `algorithm`. Policies use it to refuse lattice signatures by default. */
export function pqAssumption(algorithm: PqAlgorithm): PqAssumption {
  return algorithm === 'ml-dsa-44' || algorithm === 'ml-dsa-65' || algorithm === 'falcon-512' ? 'lattice' : 'hash'
}

/** Per-call options for {@link PqSigner.sign}. */
export interface PqSignOptions {
  /** What is being signed (see the table in this module's summary). Required: there is no default. */
  context: string
  /**
   * CAIP-2 id of the chain the signature is for. A signer may require it: a 32-byte hash does not
   * say which network it belongs to, and a signer that is limited to some networks has to be told.
   */
  chain?: string
}

/**
 * Turns bytes into post-quantum signatures; the only object that may hold a post-quantum secret
 * key. Same rules as {@link Signer}: the secret is never an own property, `dispose()` zeroizes.
 */
export interface PqSigner {
  /** Where the key lives: derived from a seed, or outside the SDK. */
  readonly kind: 'seed' | 'external'
  /** The signature scheme. */
  readonly algorithm: PqAlgorithm
  /**
   * The pinned parameter set, e.g. `lean-sphincs/v0+c4474ed`. A changed specification is a new
   * version: keys and signatures of two versions are not interchangeable.
   */
  readonly version: string
  /**
   * Signatures one key may produce under the scheme's security proof (2^30 for leanSPHINCS).
   * Informational: stateless schemes keep no counter. A server that signs at volume counts its own.
   */
  readonly lifetime: bigint
  /** The public key (32 bytes for the hash-based schemes). */
  getPublicKey(): Promise<Uint8Array>
  /** Sign `message`. `lean-sphincs` signs exactly 32 bytes. */
  sign(message: Uint8Array, options: PqSignOptions): Promise<Uint8Array>
  /** Zeroize key material. Idempotent; the signer is unusable afterwards. */
  dispose(): void
}

/** Checks a signature. Supplied by the package that implements the scheme. */
export type PqVerify = (publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array) => boolean

/** Options for {@link externalPqSigner}. */
export interface ExternalPqSignerOptions {
  algorithm: PqAlgorithm
  version: string
  lifetime: bigint
  publicKey: Uint8Array
  /** The scheme's verifier. Every signature the backend returns is checked with it before release. */
  verify: PqVerify
  /** Asks the backend, HSM or device for a signature. Throw `UserRejectedError` when it declines. */
  sign: (message: Uint8Array, options: PqSignOptions) => Promise<Uint8Array>
  /** Called once before every signature, with the running count: a place to enforce a signature budget. */
  onSign?: (count: bigint) => void | Promise<void>
  /** Called once by the signer's `dispose()`. */
  dispose?: () => void
}

const TYPED_ARRAY = Object.getPrototypeOf(Uint8Array.prototype) as object
const tagOf = Object.getOwnPropertyDescriptor(TYPED_ARRAY, Symbol.toStringTag)!.get as (this: unknown) => string | undefined

/**
 * A plain copy of a `Uint8Array`'s own bytes, or `undefined` for anything else. It reads the
 * array's storage: `Uint8Array.from` would copy through an iterator, and `instanceof`, `length`
 * and `subarray` are properties, all of which a caller or a backend can replace on its object.
 */
function plainBytes(value: unknown): Uint8Array | undefined {
  try {
    if (tagOf.call(value) !== 'Uint8Array') return undefined
    return new Uint8Array(value as Uint8Array)
  } catch {
    return undefined
  }
}

/**
 * Wrap a signing callback (HSM, MPC, backend) as a {@link PqSigner}. The signature that comes back
 * is verified against `publicKey` before it is returned: a backend that answers with another key's
 * signature, or with a faulty one, does not get through. The backend gets copies of the message and
 * the options, and nothing is released once `dispose()` has been called, even for a call in flight.
 *
 * The options are read once, here: changing the object afterwards changes nothing. What is
 * released is the signer's own copy of the bytes that were verified, not the backend's array.
 */
export function externalPqSigner(options: ExternalPqSignerOptions): PqSigner {
  const { algorithm, version, lifetime, verify, sign, onSign, dispose } = options
  // A real copy: `slice()` of a Node Buffer is a view of the caller's memory.
  const publicKey = plainBytes(options.publicKey)
  if (!publicKey) throw new SignerError('A public key is a Uint8Array.')
  if (typeof verify !== 'function' || typeof sign !== 'function') throw new SignerError('An external signer needs a verifier and a signing callback.')
  let disposed = false
  let count = 0n
  const alive = (): void => {
    if (disposed) throw new SignerError('This signer has been disposed.')
  }
  return Object.freeze({
    kind: 'external' as const,
    algorithm,
    version,
    lifetime,
    async getPublicKey() {
      alive()
      return new Uint8Array(publicKey)
    },
    async sign(message: Uint8Array, signOptions: PqSignOptions) {
      alive()
      const context: unknown = signOptions?.context
      if (typeof context !== 'string' || context === '') throw new SignerError('A post-quantum signature needs a context.')
      // Copies: the caller keeps running while the backend is asked, and what is released has to be
      // a signature of what was asked for, under the options that were given.
      const asked = plainBytes(message)
      if (!asked) throw new SignerError('A message to sign is a Uint8Array.')
      const askedOptions: PqSignOptions = Object.freeze({ ...signOptions, context })
      count += 1n
      await onSign?.(count)
      alive()
      // The backend's answer is copied once. The copy is what is verified and what is released.
      const signature = plainBytes(await sign(new Uint8Array(asked), askedOptions))
      alive()
      let ok = false
      try {
        ok = signature !== undefined && verify(new Uint8Array(publicKey), new Uint8Array(asked), new Uint8Array(signature)) === true
      } catch {
        ok = false
      }
      if (!ok || !signature) throw new SignerError(`External signer returned a signature that does not verify against its public key ('${algorithm}').`)
      return signature
    },
    dispose() {
      if (disposed) return
      disposed = true
      dispose?.()
    },
  })
}
