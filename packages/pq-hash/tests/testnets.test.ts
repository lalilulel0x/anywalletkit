import { describe, expect, it } from 'vitest'
import { SignerError } from '@anywalletkit/core'
import { CATALOG_NETWORKS, DEFAULT_TESTNETS, familyOf } from '@anywalletkit/networks'
import {
  HBKD_VERSION,
  LEAN_SPHINCS_KEY_TYPE_DRAFT,
  LeanSphincsSigner,
  PQ_TESTNET_CHAINS,
  PQ_TESTNET_ONLY,
  assertPqTestnet,
  commitBindings,
  externalLeanSphincsSigner,
  isPqChainAllowed,
  leanSphincsKeyType,
  leanSphincsSign,
  PQ_CHAIN_FAMILIES,
  pqFamilyOf,
  pqDigest,
} from '../src/index.js'

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)))
// BIP-39 seed of "abandon … about" with an empty passphrase.
const SEED = bytes('5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4')
const hash = new Uint8Array(32).fill(0xcd)
/** One mainnet per chain family. */
const MAINNETS = ['eip155:1', 'eip155:8453', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'bip122:000000000019d6689c085ae165831e93', 'ton:-239', 'tron:0x2b6653dc', 'near:mainnet', 'zcash:mainnet']

/**
 * The lock opens in one place, `PQ_TESTNET_ONLY`, and only in the release that
 *   1. takes the leanSPHINCS key type a published proposal defines (ERC-8499 asks for `eip-N/…` or
 *      `erc-N/…`), with its vectors in `conformance`, and
 *   2. follows an independent audit of this package (RFC 0001, section 5.3 and Q2).
 * Whoever changes the first test below has to be able to point at both.
 */
describe('the testnet lock', () => {
  it('is on, and the key type says it is a draft for testnets', () => {
    expect(PQ_TESTNET_ONLY).toBe(true)
    expect(LEAN_SPHINCS_KEY_TYPE_DRAFT).toMatch(/^[a-z.]+\/lean-sphincs\/draft-\d+-testnet$/)
    for (const family of PQ_CHAIN_FAMILIES) expect(leanSphincsKeyType(family)).toBe(`${LEAN_SPHINCS_KEY_TYPE_DRAFT}/${family}`)
    const signer = LeanSphincsSigner.fromSeed(SEED, 'evm')
    expect([signer.derivation, signer.keyType, signer.account, signer.family]).toEqual([HBKD_VERSION, leanSphincsKeyType('evm'), 0, 'evm'])
  })

  it("allows exactly the SDK's default testnets", () => {
    expect([...PQ_TESTNET_CHAINS].sort()).toEqual(DEFAULT_TESTNETS.map((n) => n.caip2).sort())
    for (const chain of PQ_TESTNET_CHAINS) expect(isPqChainAllowed(chain)).toBe(true)
  })

  it("names the chain families as the SDK's network table does, for every network it knows", () => {
    expect([...PQ_CHAIN_FAMILIES].sort()).toEqual([...new Set([...CATALOG_NETWORKS, ...DEFAULT_TESTNETS].map((n) => n.family))].sort())
    for (const network of [...CATALOG_NETWORKS, ...DEFAULT_TESTNETS]) {
      expect(pqFamilyOf(network.caip2), network.caip2).toBe(network.family)
      expect(pqFamilyOf(network.caip2), network.caip2).toBe(familyOf(network.caip2))
    }
    // Every testnet this package acts for has a family, so every one has a key.
    expect([...new Set(PQ_TESTNET_CHAINS.map(pqFamilyOf))].sort()).toEqual([...PQ_CHAIN_FAMILIES].sort())
  })

  it('refuses every mainnet of the catalog, an unknown chain and a missing one', () => {
    for (const { caip2 } of CATALOG_NETWORKS) expect(isPqChainAllowed(caip2), caip2).toBe(false)
    for (const chain of [...MAINNETS, 'eip155:999999999', 'cosmos:cosmoshub-4']) {
      expect(() => assertPqTestnet(chain, 'A test')).toThrow(/locked to testnets/)
    }
    expect(() => assertPqTestnet(undefined, 'A test')).toThrow(SignerError)
    expect(() => assertPqTestnet('', 'A test')).toThrow(/needs the CAIP-2 id/)
  })
})

describe('a seed-derived signer under the lock', () => {
  const signer = LeanSphincsSigner.fromSeed(SEED, 'evm')
  const tron = LeanSphincsSigner.fromSeed(SEED, 'tron')

  it('does not sign a transaction hash without a chain, or for a mainnet', async () => {
    await expect(signer.sign(hash, { context: 'evm-frame' })).rejects.toThrow(/needs the CAIP-2 id/)
    for (const chain of MAINNETS) await expect(signer.sign(hash, { context: 'evm-frame', chain })).rejects.toThrow(/locked to testnets/)
    await expect(signer.sign(hash, { context: 'evm-userop', chain: 'eip155:1' })).rejects.toThrow(/locked to testnets/)
  })

  it('takes the chain of a digest from the digest, not from the caller', async () => {
    const mainnet = pqDigest({ domain: 'vault', chain: 'tron:0x2b6653dc', account: 'TVault', nonce: 0n, payload: Uint8Array.of(1) })
    await expect(tron.sign(mainnet, { context: 'vault' })).rejects.toThrow(/locked to testnets/)
    // Saying "testnet" about a mainnet digest does not help.
    await expect(tron.sign(mainnet, { context: 'vault', chain: 'tron:nile' })).rejects.toThrow(/is for 'tron:0x2b6653dc'/)
    const testnet = pqDigest({ domain: 'vault', chain: 'tron:nile', account: 'TVault', nonce: 0n, payload: Uint8Array.of(1) })
    expect((await tron.sign(testnet, { context: 'vault' })).length).toBe(7740)
  })

  it('a bare secret seed is under the same lock', async () => {
    const bare = LeanSphincsSigner.fromSecretSeed(new Uint8Array(32).fill(9), 'evm')
    expect([bare.derivation, bare.keyType, bare.account, bare.family]).toEqual(['none', null, null, 'evm'])
    await expect(bare.sign(hash, { context: 'evm-frame', chain: 'eip155:1' })).rejects.toThrow(/locked to testnets/)
  })
})

describe('the rest of the package under the lock', () => {
  it('an external signer is never asked for a mainnet signature', async () => {
    const secret = new Uint8Array(32).fill(3)
    const local = LeanSphincsSigner.fromSecretSeed(secret, 'evm')
    let asked = 0
    const external = externalLeanSphincsSigner({ publicKey: local.publicKey, family: 'evm', sign: async (m) => (asked++, leanSphincsSign(secret, m)) })
    await expect(external.sign(hash, { context: 'evm-frame', chain: 'eip155:1' })).rejects.toThrow(/locked to testnets/)
    await expect(external.sign(hash, { context: 'evm-frame' })).rejects.toThrow(/needs the CAIP-2 id/)
    expect(asked).toBe(0)
    expect((await external.sign(hash, { context: 'evm-frame', chain: 'eip155:11155111' })).length).toBe(7740)
    expect(asked).toBe(1)
  })

  it('a binding commitment refuses a mainnet address', () => {
    const publicKey = new Uint8Array(32).fill(1)
    const salt = new Uint8Array(32).fill(2)
    const testnet = { chain: 'eip155:11155111', address: '0x9858effd232b4033e47d90003d41ec34ecaeda94', version: 'lean-sphincs/v0+c4474ed', publicKey }
    expect(commitBindings([testnet], salt).root).toHaveLength(32)
    expect(() => commitBindings([testnet, { ...testnet, chain: 'eip155:1' }], salt)).toThrow(/locked to testnets/)
  })
})
