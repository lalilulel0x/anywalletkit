import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { SignerError, pqAssumption } from '@anywalletkit/core'
import { LEAN_SPHINCS, LeanSphincsSigner, PQ_PURPOSE, derivePqSecretSeed, externalLeanSphincsSigner, leanSphincsKeygen, leanSphincsSign, leanSphincsVerify, pqDigest, pqPath } from '../src/index.js'

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)))
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
// BIP-39 seed of "abandon … about" with an empty passphrase.
const SEED = bytes('5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4')
const txHash = new Uint8Array(32).fill(0xab)

describe('derivation from the BIP-39 seed', () => {
  // Expected values computed with Python's hmac, not with this package.
  it('matches an independent implementation', () => {
    expect(pqPath(60)).toBe(`m/${PQ_PURPOSE}'/60'/0'/0'`)
    expect(hex(derivePqSecretSeed(SEED, 'lean-sphincs', pqPath(60)))).toBe('88c401418844896c33440f4dbb643ddfdf46e1473dd4181b0ee18aa0eb047bf8')
    expect(hex(derivePqSecretSeed(SEED, 'lean-sphincs', pqPath(60, 0, 1)))).toBe('09bb89a2a4e61bf3d4794336185873f738834c7d1c8bcebafaa06861000bc23e')
    expect(hex(derivePqSecretSeed(SEED, 'lean-sphincs', pqPath(501)))).toBe('b168af12f12e0fa17d2b071a6ac24b4556fd8babc0ed7b1bd3c169f2e20ef29c')
  })

  it('separates algorithms: the same path gives unrelated keys', () => {
    expect(hex(derivePqSecretSeed(SEED, 'slh-dsa-sha2-128s', pqPath(60)))).toBe('75cc95b1dbc577f480261128d860b611988483109a2c47cfae1b92812e4d73ca')
  })

  it('refuses a non-hardened segment and the bare master', () => {
    expect(() => derivePqSecretSeed(SEED, 'lean-sphincs', `m/${PQ_PURPOSE}'/60'/0'/0`)).toThrow(/hardened only/)
    expect(() => derivePqSecretSeed(SEED, 'lean-sphincs', 'm')).toThrow(/below the master/)
    expect(() => pqPath(-1)).toThrow(RangeError)
  })
})

describe('LeanSphincsSigner', () => {
  const signer = LeanSphincsSigner.fromSeed(SEED, pqPath(60))

  it('is a hash-based PqSigner with the pinned version and limit', async () => {
    expect(signer.kind).toBe('seed')
    expect(signer.algorithm).toBe('lean-sphincs')
    expect(pqAssumption(signer.algorithm)).toBe('hash')
    expect(pqAssumption('ml-dsa-65')).toBe('lattice')
    expect(signer.version).toMatch(/^lean-sphincs\/v0\+[0-9a-f]{7}$/)
    expect(signer.lifetime).toBe(1n << 30n)
    expect((await signer.getPublicKey()).length).toBe(32)
  })

  it('signs a transaction hash; the signature verifies and is deterministic', async () => {
    const a = await signer.sign(txHash, { context: 'evm-frame' })
    expect(a.length).toBe(LEAN_SPHINCS.signatureBytes)
    expect(leanSphincsVerify(signer.publicKey, txHash, a)).toBe(true)
    expect(hex(await signer.sign(txHash, { context: 'evm-frame' }))).toBe(hex(a))
  })

  it('skips key generation when the keyring already knows the public key', async () => {
    const known = LeanSphincsSigner.fromSeed(SEED, pqPath(60), { publicKey: signer.publicKey })
    expect(leanSphincsVerify(signer.publicKey, txHash, await known.sign(txHash, { context: 'evm-frame' }))).toBe(true)
    // A wrong public key in the metadata cannot release a signature: verify-before-release catches it.
    const wrong = LeanSphincsSigner.fromSeed(SEED, pqPath(60), { publicKey: new Uint8Array(32) })
    await expect(wrong.sign(txHash, { context: 'evm-frame' })).rejects.toThrow(/does not verify/)
  })

  it('needs a context, and 32 bytes', async () => {
    await expect(signer.sign(txHash, { context: '' })).rejects.toThrow(SignerError)
    await expect(signer.sign(txHash, undefined as never)).rejects.toThrow(SignerError)
    await expect(signer.sign(new Uint8Array(33), { context: 'evm-frame' })).rejects.toThrow(/32-byte/)
  })

  it("signs a 'vault' or 'pq-message' only over a digest built by pqDigest", async () => {
    await expect(signer.sign(txHash, { context: 'vault' })).rejects.toThrow(/pqDigest/)
    const digest = pqDigest({ domain: 'vault', chain: 'tron:0x2b6653dc', account: 'TXYZ', nonce: 0n, payload: Uint8Array.of(1, 2, 3) })
    // A copy has the same bytes but did not come from the helper.
    await expect(signer.sign(digest.slice(), { context: 'vault' })).rejects.toThrow(/pqDigest/)
    expect(leanSphincsVerify(signer.publicKey, digest, await signer.sign(digest, { context: 'vault' }))).toBe(true)
  })

  it('shows no secret to JSON, inspect or Object.keys', () => {
    const secret = hex(derivePqSecretSeed(SEED, 'lean-sphincs', pqPath(60)))
    for (const view of [JSON.stringify(signer), inspect(signer, { depth: 5, showHidden: true }), Object.keys(signer).join()]) {
      expect(view).not.toContain(secret)
      expect(view).not.toContain(secret.slice(0, 16))
    }
    expect(JSON.parse(JSON.stringify(signer))).toEqual({ kind: 'seed', algorithm: 'lean-sphincs', version: signer.version, path: pqPath(60), publicKey: hex(signer.publicKey) })
  })

  it('dispose() zeroizes the seed it owns and ends the signer', async () => {
    const secretSeed = derivePqSecretSeed(SEED, 'lean-sphincs', pqPath(60, 0, 3))
    const own = LeanSphincsSigner.fromSecretSeed(secretSeed, leanSphincsKeygen(secretSeed))
    own.dispose()
    own.dispose()
    expect(secretSeed.every((b) => b === 0)).toBe(true)
    await expect(own.sign(txHash, { context: 'evm-frame' })).rejects.toThrow(/disposed/)
    await expect(own.getPublicKey()).rejects.toThrow(/disposed/)
    expect(() => LeanSphincsSigner.fromSecretSeed(new Uint8Array(31))).toThrow(SignerError)
  })
})

describe('externalLeanSphincsSigner', () => {
  const secret = derivePqSecretSeed(SEED, 'lean-sphincs', pqPath(60, 1))
  const other = derivePqSecretSeed(SEED, 'lean-sphincs', pqPath(60, 2))
  const { publicKey, topTree } = leanSphincsKeygen(secret)

  it('releases a signature of its key and counts signatures', async () => {
    const counts: bigint[] = []
    const signer = externalLeanSphincsSigner({ publicKey, sign: async (m) => leanSphincsSign(secret, m, topTree), onSign: (n) => void counts.push(n) })
    expect(signer.kind).toBe('external')
    expect((await signer.sign(txHash, { context: 'evm-frame' })).length).toBe(LEAN_SPHINCS.signatureBytes)
    await signer.sign(txHash, { context: 'evm-frame' })
    expect(counts).toEqual([1n, 2n])
  })

  it("refuses another key's signature, garbage, and anything after a budget stop", async () => {
    const wrongKey = externalLeanSphincsSigner({ publicKey, sign: async (m) => leanSphincsSign(other, m) })
    await expect(wrongKey.sign(txHash, { context: 'evm-frame' })).rejects.toThrow(/does not verify/)
    const garbage = externalLeanSphincsSigner({ publicKey, sign: async () => new Uint8Array(LEAN_SPHINCS.signatureBytes) })
    await expect(garbage.sign(txHash, { context: 'evm-frame' })).rejects.toThrow(/does not verify/)
    const budget = externalLeanSphincsSigner({ publicKey, sign: async (m) => leanSphincsSign(secret, m, topTree), onSign: (n) => { if (n > 1n) throw new SignerError('Signature budget used up: rotate the key.') } })
    await budget.sign(txHash, { context: 'evm-frame' })
    await expect(budget.sign(txHash, { context: 'evm-frame' })).rejects.toThrow(/budget/)
    await expect(budget.sign(txHash, { context: 'vault' })).rejects.toThrow(/pqDigest/)
  })
})
