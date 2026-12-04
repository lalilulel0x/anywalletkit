/**
 * Can an address hide its public key? (RFC 0001, section 4.1.)
 *
 * An attacker who can turn a public key into a private key needs the public key first. An address
 * that is only a hash of the key keeps it hidden until the key signs something. An address that is
 * the key itself never does.
 */

/**
 * `sealable`: the public key stays hidden until the first signature.
 * `unsealable`: the address, or the chain state behind it, shows the public key from the start.
 * `unknown`: not a shape this table knows; treat as exposed.
 */
export type Sealability = 'sealable' | 'unsealable' | 'unknown'

/**
 * Why an address can or cannot hide its key, as a code an app can translate and style:
 * - `key-hash`: EVM, Tron. The address is a hash of the key, hidden until the first transaction or message signature.
 * - `key-or-script-hash`: Bitcoin SegWit v0 and legacy, Zcash transparent. Hidden until the address is spent from.
 * - `taproot-output-key`: a Taproot address is the output key itself.
 * - `address-is-key`: Solana. The address is the public key.
 * - `keys-on-chain`: NEAR. An implicit account is the key, a named account lists its keys on-chain.
 * - `code-and-key-hash`: TON. Hidden until the first outgoing transfer or TON Connect session.
 * - `unknown-address-type`, `unknown-chain`: not a shape this table knows.
 */
export type SealabilityCode =
  | 'key-hash'
  | 'key-or-script-hash'
  | 'taproot-output-key'
  | 'address-is-key'
  | 'keys-on-chain'
  | 'code-and-key-hash'
  | 'unknown-address-type'
  | 'unknown-chain'

/** What {@link sealability} found: the reason as a code, and in a sentence an app can show as it is. */
export interface SealabilityInfo {
  sealability: Sealability
  /** The reason, for apps that write their own text. */
  code: SealabilityCode
  /** The reason in an English sentence: the default text for `code`. */
  why: string
}

/**
 * The exposure key of an account: one per private key, not one per network, and one for every spelling
 * of an address (a TON account raw or friendly, a Tron account in base58 or hex).
 */
export function exposureKey(chain: string, address: string): string {
  const ns = namespaceOf(chain)
  // One EVM key is the same address on every EVM network: a signature on any of them exposes all.
  if (ns === 'eip155') return `eip155:${address.toLowerCase()}`
  if (ns === 'bip122' && /^(bc1|tb1|bcrt1)/i.test(address)) return `bip122:${address.toLowerCase()}`
  // TON Connect names an account `0:<hex>`, the wallet shows it as `UQ…` / `EQ…`; Tron APIs answer in hex.
  // An exposure recorded under one spelling must be found under the other.
  if (ns === 'ton') return `ton:${tonRawAddress(address) ?? address}`
  if (ns === 'tron') return `tron:${tronHexAddress(address) ?? address}`
  return `${ns}:${address}`
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** TON: raw `wc:hex`, or a friendly address (48 characters of base64 / base64url: tag, workchain, hash, CRC) → `wc:hex` lowercase. */
function tonRawAddress(address: string): string | null {
  const raw = /^(-?\d{1,3}):([0-9a-fA-F]{64})$/.exec(address)
  if (raw) return `${Number(raw[1])}:${raw[2]!.toLowerCase()}`
  if (!/^[A-Za-z0-9+/_-]{48}$/.test(address)) return null
  const bytes = new Uint8Array(36)
  let buffer = 0
  let bits = 0
  let at = 0
  for (const ch of address.replace(/-/g, '+').replace(/_/g, '/')) {
    buffer = ((buffer << 6) | B64.indexOf(ch)) & 0xffffff
    bits += 6
    if (bits >= 8) { bits -= 8; bytes[at++] = (buffer >> bits) & 0xff }
  }
  const workchain = bytes[1]! > 127 ? bytes[1]! - 256 : bytes[1]!
  return `${workchain}:${toHex(bytes.subarray(2, 34))}`
}

/** Tron: base58 `T…`, hex `41…` or `0x41…` → the 21-byte hex `41…` lowercase. */
function tronHexAddress(address: string): string | null {
  if (/^(0x)?41[0-9a-fA-F]{40}$/.test(address)) return address.replace(/^0x/, '').toLowerCase()
  if (!/^[1-9A-HJ-NP-Za-km-z]{25,40}$/.test(address)) return null
  let value = 0n
  for (const ch of address) value = value * 58n + BigInt(B58.indexOf(ch))
  // 25 bytes: the 0x41 prefix, the 20-byte hash and a 4-byte checksum (not verified: this is a key for comparison).
  const hex = value.toString(16)
  return hex.length === 50 && hex.startsWith('41') ? hex.slice(0, 42) : null
}

function namespaceOf(chain: string): string {
  const ns = chain.split(':')[0] ?? ''
  return ns === 'bitcoin' ? 'bip122' : ns
}

/** Whether `address` on `chain` (CAIP-2) can keep its public key hidden. */
export function sealability(chain: string, address: string): SealabilityInfo {
  switch (namespaceOf(chain)) {
    case 'eip155':
      return { sealability: 'sealable', code: 'key-hash', why: 'The address is a hash of the public key. It stays hidden until the first transaction or message signature, on any EVM network.' }
    case 'tron':
      return { sealability: 'sealable', code: 'key-hash', why: 'The address is a hash of the public key. It stays hidden until the first transaction or message signature.' }
    case 'bip122':
    case 'zcash':
      if (/^(bc1p|tb1p|bcrt1p)/i.test(address)) return { sealability: 'unsealable', code: 'taproot-output-key', why: 'A Taproot address is the output key itself: it is public as soon as funds arrive.' }
      if (/^(bc1q|tb1q|bcrt1q|[13mn2]|t1|t3|tm)/.test(address)) return { sealability: 'sealable', code: 'key-or-script-hash', why: 'The address is a hash of the public key or script. It stays hidden until the address is spent from.' }
      return { sealability: 'unknown', code: 'unknown-address-type', why: 'Unknown address type.' }
    case 'solana':
      return { sealability: 'unsealable', code: 'address-is-key', why: 'A Solana address is the Ed25519 public key.' }
    case 'near':
      return { sealability: 'unsealable', code: 'keys-on-chain', why: 'A NEAR implicit account is the public key in hex, and a named account lists its keys on-chain.' }
    case 'ton':
      return { sealability: 'sealable', code: 'code-and-key-hash', why: 'The address is a hash of the wallet code and key. It stays hidden until the first outgoing transfer or TON Connect session.' }
    default:
      return { sealability: 'unknown', code: 'unknown-chain', why: 'Unknown chain.' }
  }
}
