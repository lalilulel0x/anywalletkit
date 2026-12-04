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

/** What {@link sealability} found, with the reason in a sentence an app can show. */
export interface SealabilityInfo {
  sealability: Sealability
  why: string
}

/** The exposure key of an account: one per private key, not one per network. */
export function exposureKey(chain: string, address: string): string {
  const ns = namespaceOf(chain)
  // One EVM key is the same address on every EVM network: a signature on any of them exposes all.
  if (ns === 'eip155') return `eip155:${address.toLowerCase()}`
  if (ns === 'bip122' && /^(bc1|tb1|bcrt1)/i.test(address)) return `bip122:${address.toLowerCase()}`
  return `${ns}:${address}`
}

function namespaceOf(chain: string): string {
  const ns = chain.split(':')[0] ?? ''
  return ns === 'bitcoin' ? 'bip122' : ns
}

/** Whether `address` on `chain` (CAIP-2) can keep its public key hidden. */
export function sealability(chain: string, address: string): SealabilityInfo {
  switch (namespaceOf(chain)) {
    case 'eip155':
      return { sealability: 'sealable', why: 'The address is a hash of the public key. It stays hidden until the first transaction or message signature, on any EVM network.' }
    case 'tron':
      return { sealability: 'sealable', why: 'The address is a hash of the public key. It stays hidden until the first transaction or message signature.' }
    case 'bip122':
    case 'zcash':
      if (/^(bc1p|tb1p|bcrt1p)/i.test(address)) return { sealability: 'unsealable', why: 'A Taproot address is the output key itself: it is public as soon as funds arrive.' }
      if (/^(bc1q|tb1q|bcrt1q|[13mn2]|t1|t3|tm)/.test(address)) return { sealability: 'sealable', why: 'The address is a hash of the public key or script. It stays hidden until the address is spent from.' }
      return { sealability: 'unknown', why: 'Unknown address type.' }
    case 'solana':
      return { sealability: 'unsealable', why: 'A Solana address is the Ed25519 public key.' }
    case 'near':
      return { sealability: 'unsealable', why: 'A NEAR implicit account is the public key in hex, and a named account lists its keys on-chain.' }
    case 'ton':
      return { sealability: 'sealable', why: 'The address is a hash of the wallet code and key. It stays hidden until the first outgoing transfer or TON Connect session.' }
    default:
      return { sealability: 'unknown', why: 'Unknown chain.' }
  }
}
