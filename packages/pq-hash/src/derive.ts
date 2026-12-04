/**
 * Post-quantum keys from the BIP-39 seed the wallet already has (RFC 0001, section 5.3).
 *
 * The derivation is ERC-8499, "Hash-Based Key Derivation from BIP-39" (status Draft): HMAC-SHA512
 * only, no BIP-32, no path and no purpose number. A key is named by an account and a key type:
 *
 *   R    = HKDF-Extract(salt = "HBKD/v1", IKM = bip39Seed)                         64 bytes
 *   seed = HKDF-Expand(R, 0x01 ‖ be32(account) ‖ be16(L) ‖ len8(t) ‖ t, L)         SHA-512
 *
 * `t` is the key type, a string that fixes the scheme, its parameters and how a seed becomes a key
 * pair. Nothing new has to be backed up: the mnemonic covers every key, and a stateless scheme is
 * safe to restore any number of times.
 *
 * WHAT IS NOT SETTLED. ERC-8499 defines the key types of SLH-DSA and no other. A key type for
 * leanSPHINCS has to come from the proposal that defines it (`eip-N/…` or `erc-N/…`), and none
 * exists yet (RFC 0001, open question Q2). Until one does, this package derives leanSPHINCS keys
 * under a key type of its own, {@link LEAN_SPHINCS_KEY_TYPE}, which says `draft` and `testnet`:
 *
 * - ERC-8499 requires another string for another procedure, so the final key type is a different
 *   string and no key derived here is ever a key of the final scheme. A change to this draft is a
 *   new string, never an edit.
 * - The signers and the commitment act only for testnets (`testnets.ts`). The derivation itself and
 *   the scheme functions take no chain and are not behind that lock: whoever calls them with a seed
 *   is outside the SDK's signers.
 *
 * One key per account serves every chain: ERC-8499 has no chain in a key's name. What a signature
 * is valid for is fixed by the signed bytes (a transaction hash, or `pqDigest`, which names the
 * chain). A wallet that wants a separate key for some chain uses another account number for it.
 */
import { expand, extract } from '@noble/hashes/hkdf.js'
import { sha512 } from '@noble/hashes/sha2.js'
import type { PqAlgorithm } from '@anywalletkit/core'

/** The derivation's version: the HKDF salt of ERC-8499. Stored with every derived key. */
export const HBKD_VERSION = 'HBKD/v1'

/**
 * The draft key type of leanSPHINCS: named by its definer (the project's root domain), as ERC-8499
 * asks of a key type the ERC does not define. A stateless key type with a 32-byte seed (leanSPHINCS's `SK.seed`) and a limit
 * of 2^30 signatures. It names the pinned parameter set `lean-sphincs/v0+c4474ed`.
 */
export const LEAN_SPHINCS_KEY_TYPE = 'anywallet.tech/lean-sphincs/draft-0-testnet'

/** The ERC-8499 key type and seed length of each hash-based algorithm this package can derive. */
const KEY_TYPES: Partial<Record<PqAlgorithm, { keyType: string; length: number }>> = {
  'lean-sphincs': { keyType: LEAN_SPHINCS_KEY_TYPE, length: 32 },
  // Defined by ERC-8499 itself: the seed is SK.seed ‖ SK.prf ‖ PK.seed, n = 16 bytes each.
  'slh-dsa-sha2-128s': { keyType: 'SLH-DSA-SHA2-128s', length: 48 },
  'slh-dsa-sha2-128f': { keyType: 'SLH-DSA-SHA2-128f', length: 48 },
  'slh-dsa-shake-128s': { keyType: 'SLH-DSA-SHAKE-128s', length: 48 },
}

/** Seed lengths of the key types ERC-8499 defines itself (the only ones without a `/`). */
const ERC_KEY_TYPES = /^SLH-DSA-(SHA2|SHAKE)-(128|192|256)[sf]$/
const ERC_SEED_BYTES: Record<string, number> = { '128': 48, '192': 72, '256': 96 }

/**
 * The key type and seed length ERC-8499 derives `algorithm` under.
 *
 * @throws RangeError for a lattice scheme: ERC-8499 derives hash-based keys only.
 */
export function pqKeyType(algorithm: PqAlgorithm): { keyType: string; length: number } {
  const found = KEY_TYPES[algorithm]
  if (!found) throw new RangeError(`No hash-based key type for '${algorithm}': ERC-8499 derives hash-based keys only.`)
  return { ...found }
}

/**
 * The root secret of ERC-8499: `HKDF-Extract("HBKD/v1", ikm)`, 64 bytes. `ikm` is the 64-byte
 * BIP-39 seed, or at least 32 random bytes for a holder without a phrase. The caller zeroizes it.
 */
export function hbkdRoot(ikm: Uint8Array): Uint8Array {
  if (ikm.length < 32) throw new RangeError('The input of a root is the 64-byte BIP-39 seed, or at least 32 random bytes.')
  return extract(sha512, ikm, new TextEncoder().encode(HBKD_VERSION))
}

/**
 * The seed of the stateless key of type `keyType` for `account`, `length` bytes (ERC-8499,
 * "Stateless keys"). The caller owns the result and zeroizes it.
 *
 * @throws RangeError for a root that is not 64 bytes, an account outside 0 … 2^32 − 1, a length
 * outside 32 … 16320, a key type that is not 1 to 255 printable ASCII characters without a space,
 * a key type with an empty definer before its `/`,
 * and a key type without `/` that ERC-8499 does not define or whose length is not the ERC's.
 */
export function hbkdStatelessSeed(root: Uint8Array, account: number, keyType: string, length: number): Uint8Array {
  if (root.length !== 64) throw new RangeError('A root secret is 64 bytes.')
  if (!Number.isInteger(account) || account < 0 || account > 0xffffffff) throw new RangeError(`Bad account ${account}.`)
  if (!Number.isInteger(length) || length < 32 || length > 16320) throw new RangeError(`A seed is 32 to 16320 bytes; got ${length}.`)
  if (!/^[\x21-\x7e]{1,255}$/.test(keyType)) throw new RangeError('A key type is 1 to 255 printable ASCII characters, without a space.')
  if (keyType.startsWith('/')) throw new RangeError('A key type that is not of ERC-8499 starts with the name of its definer, then `/`.')
  if (!keyType.includes('/')) {
    const erc = ERC_KEY_TYPES.exec(keyType)
    if (!erc) throw new RangeError(`'${keyType}' is not a key type of ERC-8499; any other key type starts with its definer and '/'.`)
    if (length !== ERC_SEED_BYTES[erc[2]!]) throw new RangeError(`The seed of ${keyType} is ${ERC_SEED_BYTES[erc[2]!]} bytes.`)
  }
  const info = new Uint8Array(8 + keyType.length)
  const view = new DataView(info.buffer)
  info[0] = 0x01 // a stateless key
  view.setUint32(1, account, false)
  view.setUint16(5, length, false)
  info[7] = keyType.length
  for (let i = 0; i < keyType.length; i++) info[8 + i] = keyType.charCodeAt(i)
  return expand(sha512, root, info, length)
}

/**
 * The secret seed of `algorithm` for `account`, from the 64-byte BIP-39 seed: 32 bytes for
 * leanSPHINCS (a testnet key of the draft key type), 48 for the SLH-DSA sets. The caller owns the
 * result and zeroizes it; the root is wiped here.
 */
export function derivePqSecretSeed(seed: Uint8Array, algorithm: PqAlgorithm, account = 0): Uint8Array {
  if (seed.length !== 64) throw new RangeError('A BIP-39 seed is 64 bytes.')
  const { keyType, length } = pqKeyType(algorithm)
  const root = hbkdRoot(seed)
  try {
    return hbkdStatelessSeed(root, account, keyType, length)
  } finally {
    root.fill(0)
  }
}
