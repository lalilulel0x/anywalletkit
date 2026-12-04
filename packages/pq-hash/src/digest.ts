/**
 * The 32 bytes a leanSPHINCS key signs when they are not a transaction hash.
 *
 * leanSPHINCS verification checks no context string, so the message itself has to say where it is
 * valid. `pqDigest` binds a payload to a purpose, a chain, an account and a nonce:
 *
 *   keccak256( keccak256("anywalletkit/pq-digest/v1/" ‖ domain)
 *            ‖ keccak256(chain) ‖ keccak256(account) ‖ uint256(nonce) ‖ keccak256(payload) )
 *
 * Five 32-byte words, so a contract on any chain can rebuild it with one Keccak call per field.
 * An EVM account is hashed in lowercase (`canonicalAccount`); any other account as it is written.
 * The signer refuses a 'vault' or 'pq-message' signature over bytes this module did not build.
 *
 * PROVISIONAL: a vault specification fixes the final layout (RFC 0001, section 7).
 */
import { canonicalAccount } from './derive.js'
import { keccak256, plainBytes, uint256 } from './keccak.js'

/** What a digest is for. A signature for one domain is not valid for the other. */
export type PqDigestDomain = 'vault' | 'pq-message'

/** The fields a digest binds. */
export interface PqDigestInput {
  domain: PqDigestDomain
  /** CAIP-2 chain id the signature is valid on. */
  chain: string
  /** The account or vault the signature acts for, in the chain's canonical form. */
  account: string
  /** The account's next nonce. A vault accepts each nonce once. */
  nonce: bigint
  /** What is authorized: the call, the transfer, the message. */
  payload: Uint8Array
}

/** Every digest this module built: what it was built for, and a copy of its bytes. */
const BUILT = new WeakMap<Uint8Array, { domain: PqDigestDomain; chain: string; bytes: Uint8Array }>()

/**
 * The digest of `input`. The returned array is remembered with its domain, its chain and its
 * bytes, so the signer can tell that an array came from here and still holds what was built.
 */
export function pqDigest(input: PqDigestInput): Uint8Array {
  // Each field is read once: what is checked is what is hashed and what is remembered.
  const { domain, chain, account, nonce, payload } = input
  if (domain !== 'vault' && domain !== 'pq-message') throw new RangeError(`Unknown digest domain '${String(domain)}'.`)
  if (typeof chain !== 'string' || !/^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/.test(chain)) throw new RangeError(`Not a CAIP-2 chain id: ${String(chain)}`)
  if (typeof account !== 'string' || account === '') throw new RangeError('A digest needs the account it acts for.')
  if (typeof nonce !== 'bigint') throw new RangeError('A nonce is a bigint.')
  const body = plainBytes(payload)
  if (!body) throw new RangeError('A payload is a Uint8Array.')
  const digest = keccak256(keccak256('anywalletkit/pq-digest/v1/', domain), keccak256(chain), keccak256(canonicalAccount(chain, account)), uint256(nonce), keccak256(body))
  BUILT.set(digest, { domain, chain, bytes: Uint8Array.from(digest) })
  return digest
}

/** What `bytes` was built for, when it is an array {@link pqDigest} returned and nobody wrote to it since. */
function builtFor(bytes: Uint8Array): { domain: PqDigestDomain; chain: string } | undefined {
  const built = BUILT.get(bytes)
  // The array's own storage, not its `length` or its iterator: the same copy the signer signs.
  const now = built && plainBytes(bytes)
  if (!built || !now || now.length !== built.bytes.length) return undefined
  let diff = 0
  for (let i = 0; i < built.bytes.length; i++) diff |= now[i]! ^ built.bytes[i]!
  return diff === 0 ? built : undefined
}

/**
 * True for an array returned by {@link pqDigest}: the same object, not a copy, and with the bytes
 * it was returned with. An array that was written to afterwards is no longer a digest.
 */
export function isPqDigest(bytes: Uint8Array): boolean {
  return builtFor(bytes) !== undefined
}

/** The chain a digest built by {@link pqDigest} names; `undefined` for any other bytes. */
export function pqDigestChain(bytes: Uint8Array): string | undefined {
  return builtFor(bytes)?.chain
}

/** The domain a digest built by {@link pqDigest} is for; `undefined` for any other bytes. */
export function pqDigestDomain(bytes: Uint8Array): PqDigestDomain | undefined {
  return builtFor(bytes)?.domain
}
