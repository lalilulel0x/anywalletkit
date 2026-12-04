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
 * The signer refuses a 'vault' or 'pq-message' signature over bytes this module did not build.
 *
 * PROVISIONAL: a vault specification fixes the final layout (RFC 0001, section 7).
 */
import { keccak256, uint256 } from './keccak.js'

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

/** Every digest this module built, with the chain it names. */
const BUILT = new WeakMap<Uint8Array, string>()

/** The digest of `input`. The returned array is remembered: see {@link isPqDigest}. */
export function pqDigest(input: PqDigestInput): Uint8Array {
  if (input.domain !== 'vault' && input.domain !== 'pq-message') throw new RangeError(`Unknown digest domain '${String(input.domain)}'.`)
  if (!/^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/.test(input.chain)) throw new RangeError(`Not a CAIP-2 chain id: ${input.chain}`)
  if (input.account === '') throw new RangeError('A digest needs the account it acts for.')
  const digest = keccak256(
    keccak256('anywalletkit/pq-digest/v1/', input.domain),
    keccak256(input.chain),
    keccak256(input.account),
    uint256(input.nonce),
    keccak256(input.payload),
  )
  BUILT.set(digest, input.chain)
  return digest
}

/** True for an array returned by {@link pqDigest} (the same object, not a copy). */
export function isPqDigest(bytes: Uint8Array): boolean {
  return BUILT.has(bytes)
}

/** The chain a digest built by {@link pqDigest} names; `undefined` for any other bytes. */
export function pqDigestChain(bytes: Uint8Array): string | undefined {
  return BUILT.get(bytes)
}
