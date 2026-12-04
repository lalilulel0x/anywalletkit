import { keccak_256 } from '@noble/hashes/sha3.js'

const utf8 = new TextEncoder()

/** Keccak-256 of the concatenation of `parts`; strings are UTF-8. */
export function keccak256(...parts: Array<Uint8Array | string>): Uint8Array {
  const h = keccak_256.create()
  for (const part of parts) h.update(typeof part === 'string' ? utf8.encode(part) : part)
  return h.digest()
}

/** `value` as a 32-byte big-endian integer. */
export function uint256(value: bigint): Uint8Array {
  if (value < 0n || value >= 1n << 256n) throw new RangeError('Not a uint256.')
  const out = new Uint8Array(32)
  const hex = value.toString(16).padStart(64, '0')
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16)
  return out
}

/** Lowercase hex without a prefix. */
export function toHex(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return s
}
