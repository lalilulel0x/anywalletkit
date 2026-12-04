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

const TYPED_ARRAY = Object.getPrototypeOf(Uint8Array.prototype) as object
const tagOf = Object.getOwnPropertyDescriptor(TYPED_ARRAY, Symbol.toStringTag)!.get as (this: unknown) => string | undefined

/**
 * A plain copy of the bytes of a `Uint8Array` (a Node `Buffer` and any subclass included), or
 * `undefined` for anything else: another typed array, an array of numbers, a Proxy, a detached
 * buffer.
 *
 * It reads the array's own storage and nothing a caller can put on the object. `instanceof`, a
 * `length` property, `subarray`, `buffer` and the iterator (which `Uint8Array.from` copies through)
 * can all be replaced on an object or on its prototype, so none of them says what the bytes are.
 * Everything in this package that checks bytes and then uses them works on a copy made here, so
 * what was checked is what is used.
 */
export function plainBytes(value: unknown): Uint8Array | undefined {
  try {
    if (tagOf.call(value) !== 'Uint8Array') return undefined
    return new Uint8Array(value as Uint8Array)
  } catch {
    return undefined
  }
}
