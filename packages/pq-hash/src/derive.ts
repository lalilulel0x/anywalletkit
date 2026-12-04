/**
 * Post-quantum keys from the BIP-39 seed the wallet already has (RFC 0001, section 5.3).
 *
 * SLIP-10 in shape, hardened segments only, with its own master key string per algorithm, so a
 * post-quantum key shares nothing with the ECDSA or EdDSA key of the same account:
 *
 *   I       = HMAC-SHA512(key = "anywalletkit pq seed v1/" ‖ algorithm, data = seed)
 *   child_i = HMAC-SHA512(key = chainCode, data = 0x00 ‖ key ‖ ser32(i + 2^31))
 *   path    = m / PQ_PURPOSE' / coinType' / account' / keyIndex'
 *
 * The 32 bytes at the end of the path are the scheme's secret seed. Nothing new has to be backed
 * up: the mnemonic covers every key, and a stateless scheme is safe to restore any number of times.
 *
 * PROVISIONAL. The purpose number and the master key string are this RFC's proposal, not a
 * standard (open question Q2). Keys derived here are for testnets until they are fixed.
 */
import { hmac } from '@noble/hashes/hmac.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { parsePath, type PqAlgorithm } from '@anywalletkit/core'

/** Provisional purpose number of post-quantum paths. */
export const PQ_PURPOSE = 8141

/**
 * SLIP-44 coin types of the chain families the SDK supports. A post-quantum key uses the coin type
 * of the chain it protects, so every chain gets its own key from the same seed.
 */
export const PQ_COIN_TYPE = Object.freeze({ evm: 60, solana: 501, ton: 607, tron: 195, btc: 0, near: 397, zcash: 133 } as const)

const HARDENED = 0x80000000
const MASTER = 'anywalletkit pq seed v1/'

/** `m/PQ_PURPOSE'/coinType'/account'/keyIndex'`. `keyIndex` rotates the key of one account. */
export function pqPath(coinType: number, account = 0, keyIndex = 0): string {
  for (const n of [coinType, account, keyIndex]) {
    if (!Number.isInteger(n) || n < 0 || n >= HARDENED) throw new RangeError(`Bad path index ${n}.`)
  }
  return `m/${PQ_PURPOSE}'/${coinType}'/${account}'/${keyIndex}'`
}

/**
 * The 32-byte secret seed of `algorithm` at `path`. The caller owns the result and zeroizes it.
 * Every intermediate key and chain code is wiped.
 */
export function derivePqSecretSeed(seed: Uint8Array, algorithm: PqAlgorithm, path: string): Uint8Array {
  if (seed.length < 16 || seed.length > 64) throw new RangeError('A BIP-39 seed is 16 to 64 bytes.')
  const indexes = parsePath(path)
  if (indexes.length === 0) throw new Error(`A post-quantum key needs a path below the master: ${path}`)
  for (const index of indexes) if (index < HARDENED) throw new Error(`Post-quantum paths are hardened only: ${path}`)
  let I = hmac(sha512, new TextEncoder().encode(MASTER + algorithm), seed)
  let key = I.slice(0, 32)
  let chainCode = I.slice(32)
  I.fill(0)
  try {
    for (const index of indexes) {
      const data = new Uint8Array(1 + 32 + 4)
      data.set(key, 1)
      new DataView(data.buffer).setUint32(33, index, false)
      I = hmac(sha512, chainCode, data)
      data.fill(0)
      key.fill(0)
      chainCode.fill(0)
      key = I.slice(0, 32)
      chainCode = I.slice(32)
      I.fill(0)
    }
    return key.slice()
  } finally {
    key.fill(0)
    chainCode.fill(0)
  }
}
