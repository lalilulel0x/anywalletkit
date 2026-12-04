import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { SignerError, pqAssumption } from '@anywalletkit/core'
import {
  HBKD_VERSION,
  LEAN_SPHINCS,
  LEAN_SPHINCS_KEY_TYPE,
  LeanSphincsSigner,
  derivePqSecretSeed,
  externalLeanSphincsSigner,
  isPqDigest,
  hbkdRoot,
  hbkdStatelessSeed,
  leanSphincsKeygen,
  leanSphincsSign,
  leanSphincsVerify,
  pqDigest,
  pqDigestChain,
  pqKeyType,
} from '../src/index.js'

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)))
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
// BIP-39 seed of "abandon … about" with an empty passphrase.
const SEED = bytes('5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4')
const txHash = new Uint8Array(32).fill(0xab)
const SEPOLIA = 'eip155:11155111'
/** Options of a transaction-hash signature on a testnet. */
const frame = { context: 'evm-frame', chain: SEPOLIA }

// ERC-8499's own test vectors (its "Test Cases" section, as of ethereum/ERCs e4f5340).
const ERC = {
  // BIP-39 seed of "abandon" 23 times then "art", with an empty passphrase.
  S: bytes('408b285c123836004f4b8842c89324c1f01382450c0d439af345ba7fc49acf705489c6fc77dbd4e3dc1dd8cc6bc9f043db8ada1e243c4a0eafb290d399480840'),
  R: '31a48aa502c800ed2e98d6ea19e8121861876ac755601b53f3772c4c910cc292e8f1650268f6df3f7b7f030536b6b4e55a13b0d673b24e7e6a8fdecb9c5854ed',
  // The same phrase with the passphrase "TREZOR".
  S2: bytes('bda85446c68413707090a52022edd26a1c9462295029f2e60cd7c4f2bbd3097170af7a4d73245cafa9c3cca8d561a7c3de6f5d4a10be8ed2a5e608d68f92fcc8'),
  R2: '36115dbd5c9909f705901905fdfcd5b59af8a03773b107a4cbc01de190810425edabf87db6ceaebf3684dbfaf5ea46ec34d2b91a0d7661310b03b4ec1b5202bf',
  random: bytes('202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f'),
  Rrandom: '719bbea6f6e3bec595afff3dccc8558972a4aa4893a654ce6b793616eab6f3d5c18887c81e3a4009c5488c1070b86a65e6bb32279473b8d8a21548e8d02fc07a',
}
const EXAMPLE = 'example.org/stateless/v1'

describe('derivation from the BIP-39 seed: ERC-8499', () => {
  it("reproduces the ERC's root secrets", () => {
    expect(hex(hbkdRoot(ERC.S))).toBe(ERC.R)
    expect(hex(hbkdRoot(ERC.S2))).toBe(ERC.R2)
    expect(hex(hbkdRoot(ERC.random))).toBe(ERC.Rrandom)
  })

  it("reproduces the ERC's stateless seeds, up to the last account", () => {
    expect(hex(hbkdStatelessSeed(hbkdRoot(ERC.S), 0, EXAMPLE, 32))).toBe('d724df7121d82fbc67c21468830ca1863081352c1391e18b7e1ffa888a95f246')
    expect(hex(hbkdStatelessSeed(hbkdRoot(ERC.S), 1, EXAMPLE, 32))).toBe('702abeccf825b2a720f7164ba6a907047ae27f95fe397e859ce04c80abd7c63b')
    expect(hex(hbkdStatelessSeed(hbkdRoot(ERC.S2), 0, EXAMPLE, 32))).toBe('9291d8cc2bf5b773de7a0e457238b9ccb52787e77c4b2574edd98cdff151f4ed')
    expect(hex(hbkdStatelessSeed(hbkdRoot(ERC.S2), 1, EXAMPLE, 32))).toBe('b9dd04f479458611e3bbf614dd578dde7a25704a493ff9d17bfe13319fa2f01b')
    expect(hex(hbkdStatelessSeed(hbkdRoot(ERC.random), 2 ** 32 - 1, EXAMPLE, 32))).toBe('378b8c43ad96699148d8ea3c076901654ac7152fde1652f66b7649f8300d6c76')
  })

  it("reproduces the ERC's SLH-DSA seeds: the key types it defines itself", () => {
    const root = hbkdRoot(ERC.S)
    expect(hex(derivePqSecretSeed(ERC.S, 'slh-dsa-sha2-128s'))).toBe('9a4f5ec07d81f8f9b5ad67afe96d81793158212491f532a49a3139ac24e971059feb56347e8b95e5c18e1879d3ecf3bd')
    expect(hex(hbkdStatelessSeed(root, 0, 'SLH-DSA-SHA2-192s', 72))).toBe(
      'dd0257c7e6c82971da01e82c2e100827025e587bf4beb0837771faee59e9da383041f5ef899c5c7af8527461fb5922b0b2ee3215b5859539d83576885c3ec29135f3878148585575',
    )
    expect(hex(hbkdStatelessSeed(root, 0, 'SLH-DSA-SHAKE-128f', 48))).toBe('6a8a31898b4ab2a82c3a74f9797a13a8680611af9815ca2ace0d69a78b9c4cefb5deb0a4a71c25b9dbaf6f870b09470e')
  })

  it("rejects what the ERC's test cases reject", () => {
    const root = hbkdRoot(ERC.S)
    expect(() => hbkdRoot(new Uint8Array(31))).toThrow(RangeError) // input key material of fewer than 32 bytes
    for (const keyType of ['', 'example.org/a b', 'x/'.padEnd(256, 'a'), 'xmss', '/', '/stateless/v1']) expect(() => hbkdStatelessSeed(root, 0, keyType, 32), keyType).toThrow(RangeError)
    expect(() => hbkdStatelessSeed(root, 2 ** 32, EXAMPLE, 32)).toThrow(RangeError)
    expect(() => hbkdStatelessSeed(root, 0, EXAMPLE, 31)).toThrow(RangeError)
    expect(() => hbkdStatelessSeed(root, 0, EXAMPLE, 16321)).toThrow(RangeError)
    expect(() => hbkdStatelessSeed(root.slice(0, 63), 0, EXAMPLE, 32)).toThrow(RangeError)
    expect(() => hbkdStatelessSeed(root, 0, 'SLH-DSA-SHA2-128s', 32)).toThrow(/48 bytes/)
    expect(hbkdStatelessSeed(root, 0, 'x/'.padEnd(255, 'a'), 32)).toHaveLength(32)
  })

  // Expected values computed with Python's hmac, not with this package.
  it('derives leanSPHINCS under the draft key type, one key per account', () => {
    expect(LEAN_SPHINCS_KEY_TYPE).toBe('anywallet.tech/lean-sphincs/draft-0-testnet')
    expect(pqKeyType('lean-sphincs')).toEqual({ keyType: LEAN_SPHINCS_KEY_TYPE, length: 32 })
    expect(hex(derivePqSecretSeed(ERC.S, 'lean-sphincs'))).toBe('a6f9b1074acfae402f9c20da6b81264eaf4fffb6e12b21c6eb347e95cca8e21f')
    expect(hex(derivePqSecretSeed(ERC.S, 'lean-sphincs', 1))).toBe('dca7ca0ccaf7ed3422b39a9bda8dbb432138de76b8d834eea0928c73e01660fe')
    expect(hex(derivePqSecretSeed(SEED, 'lean-sphincs'))).toBe('d6a83c77762fc5b588a1337ce62b0a40ff921896d838b8f5b181254fa852990f')
  })

  it('derives no lattice key, and takes only a 64-byte BIP-39 seed', () => {
    expect(() => derivePqSecretSeed(SEED, 'ml-dsa-65')).toThrow(/hash-based keys only/)
    expect(() => derivePqSecretSeed(SEED.slice(0, 32), 'lean-sphincs')).toThrow(/64 bytes/)
  })
})

describe('LeanSphincsSigner', () => {
  const signer = LeanSphincsSigner.fromSeed(SEED)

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
    const a = await signer.sign(txHash, frame)
    expect(a.length).toBe(LEAN_SPHINCS.signatureBytes)
    expect(leanSphincsVerify(signer.publicKey, txHash, a)).toBe(true)
    expect(hex(await signer.sign(txHash, frame))).toBe(hex(a))
  })

  it('computes its public key from the seed, and only compares a stored one', async () => {
    expect(hex(signer.publicKey)).toBe(hex(leanSphincsKeygen(derivePqSecretSeed(SEED, 'lean-sphincs')).publicKey))
    const checked = LeanSphincsSigner.fromSeed(SEED, 0, signer.publicKey)
    expect(hex(checked.publicKey)).toBe(hex(signer.publicKey))
    expect(leanSphincsVerify(signer.publicKey, txHash, await checked.sign(txHash, frame))).toBe(true)
  })

  it('makes no signer when the stored public key is not the key of the seed', () => {
    const flipped = signer.publicKey.slice()
    flipped[31] = flipped[31]! ^ 1
    const other = LeanSphincsSigner.fromSeed(SEED, 1)
    for (const stored of [new Uint8Array(32), flipped, other.publicKey, signer.publicKey.slice(0, 31)]) {
      expect(() => LeanSphincsSigner.fromSeed(SEED, 0, stored)).toThrow(/not the key of this seed/)
    }
    expect(() => LeanSphincsSigner.fromSeed(SEED, 1, signer.publicKey)).toThrow(SignerError)
    // The seed a refused signer was given is wiped: it took ownership.
    const secretSeed = derivePqSecretSeed(SEED, 'lean-sphincs')
    expect(() => LeanSphincsSigner.fromSecretSeed(secretSeed, flipped)).toThrow(SignerError)
    expect(secretSeed.every((b) => b === 0)).toBe(true)
  })

  // Found by the maintainers while porting: stored `{ publicKey, topTree }` used to be trusted, and
  // a pair that matched each other but not the seed gave signatures under the wrong key.
  it('takes no top tree and no public key from stored data', async () => {
    const foreign = leanSphincsKeygen(derivePqSecretSeed(SEED, 'lean-sphincs', 7))
    expect(() => LeanSphincsSigner.fromSeed(SEED, 0, foreign as never)).toThrow(/not the key of this seed/)
    expect(() => LeanSphincsSigner.fromSeed(SEED, 0, { publicKey: signer.publicKey, topTree: foreign.topTree } as never)).toThrow(SignerError)
    // Whatever a signer is built with, what it signs verifies under the key of its seed.
    const again = LeanSphincsSigner.fromSeed(SEED)
    expect(hex(await again.sign(txHash, frame))).toBe(hex(leanSphincsSign(derivePqSecretSeed(SEED, 'lean-sphincs'), txHash)))
  })

  it('needs a context, and 32 bytes', async () => {
    await expect(signer.sign(txHash, { context: '', chain: SEPOLIA })).rejects.toThrow(SignerError)
    await expect(signer.sign(txHash, undefined as never)).rejects.toThrow(SignerError)
    await expect(signer.sign(new Uint8Array(33), frame)).rejects.toThrow(/32-byte/)
  })

  it("signs a 'vault' or 'pq-message' only over a digest built by pqDigest", async () => {
    await expect(signer.sign(txHash, { context: 'vault' })).rejects.toThrow(/pqDigest/)
    const digest = pqDigest({ domain: 'vault', chain: 'tron:nile', account: 'TXYZ', nonce: 0n, payload: Uint8Array.of(1, 2, 3) })
    // A copy has the same bytes but did not come from the helper.
    await expect(signer.sign(digest.slice(), { context: 'vault' })).rejects.toThrow(/pqDigest/)
    expect(leanSphincsVerify(signer.publicKey, digest, await signer.sign(digest, { context: 'vault' }))).toBe(true)
  })

  // The next four were found by an independent review of the rules around signing.
  it('signs a digest only with the bytes pqDigest gave it, and only in its own context', async () => {
    const fields = { domain: 'vault', chain: 'tron:nile', account: 'TXYZ', nonce: 0n, payload: Uint8Array.of(1, 2, 3) } as const
    const digest = pqDigest(fields)
    await expect(signer.sign(digest, { context: 'pq-message' })).rejects.toThrow(/built by pqDigest for 'vault'/)
    await expect(signer.sign(digest, frame)).rejects.toThrow(/signed in the 'vault' context/)
    // Writing to the array ends it as a digest: its chain would no longer say what the bytes are for.
    digest.set(pqDigest({ ...fields, chain: 'tron:0x2b6653dc' }))
    expect(isPqDigest(digest)).toBe(false)
    expect(pqDigestChain(digest)).toBeUndefined()
    await expect(signer.sign(digest, { context: 'vault' })).rejects.toThrow(/pqDigest/)
    // A field that changes its answer is read once: the chain remembered is the chain hashed.
    let reads = 0
    const shifty = { ...fields, get chain() { return reads++ === 0 ? 'tron:nile' : 'tron:0x2b6653dc' } }
    const built = pqDigest(shifty)
    expect(reads).toBe(1)
    expect(pqDigestChain(built)).toBe('tron:nile')
    expect(hex(built)).toBe(hex(pqDigest(fields)))
  })

  it('signs only in the contexts leanSPHINCS has, and only a Uint8Array', async () => {
    for (const context of ['Vault', 'vault ', 'pq_message', 'anything-at-all']) {
      await expect(signer.sign(txHash, { context, chain: SEPOLIA }), context).rejects.toThrow(/signs in the contexts/)
    }
    await expect(signer.sign(Array.from(txHash) as never, frame)).rejects.toThrow(SignerError)
    await expect(signer.sign('x'.repeat(32) as never, frame)).rejects.toThrow(SignerError)
    await expect(signer.sign(txHash, { context: 'evm-frame', chain: 1 } as never)).rejects.toThrow(SignerError)
  })

  it('hands out its public key as a copy, and nothing on it can be replaced', () => {
    const expected = hex(signer.publicKey)
    signer.publicKey.fill(0)
    expect(hex(signer.publicKey)).toBe(expected)
    expect(Object.isFrozen(signer)).toBe(true)
    expect(() => { (signer as { publicKey: Uint8Array }).publicKey = new Uint8Array(32) }).toThrow(TypeError)
    expect(() => Object.defineProperty(signer, 'publicKey', { value: new Uint8Array(32) })).toThrow(TypeError)
    expect(hex(signer.publicKey)).toBe(expected)
  })

  it('fails closed, as a SignerError, when the seed it was given is changed under it', async () => {
    const secretSeed = derivePqSecretSeed(SEED, 'lean-sphincs', 4)
    const own = LeanSphincsSigner.fromSecretSeed(secretSeed)
    secretSeed.fill(1)
    await expect(own.sign(txHash, frame)).rejects.toThrow(/was changed/)
  })

  it('shows no secret to JSON, inspect or Object.keys', () => {
    const secret = hex(derivePqSecretSeed(SEED, 'lean-sphincs'))
    for (const view of [JSON.stringify(signer), inspect(signer, { depth: 5, showHidden: true }), Object.keys(signer).join()]) {
      expect(view).not.toContain(secret)
      expect(view).not.toContain(secret.slice(0, 16))
    }
    expect(JSON.parse(JSON.stringify(signer))).toEqual({ kind: 'seed', algorithm: 'lean-sphincs', version: signer.version, derivation: HBKD_VERSION, keyType: LEAN_SPHINCS_KEY_TYPE, account: 0, publicKey: hex(signer.publicKey) })
  })

  it('dispose() zeroizes the seed it owns and ends the signer', async () => {
    const secretSeed = derivePqSecretSeed(SEED, 'lean-sphincs', 3)
    const own = LeanSphincsSigner.fromSecretSeed(secretSeed)
    own.dispose()
    own.dispose()
    expect(secretSeed.every((b) => b === 0)).toBe(true)
    await expect(own.sign(txHash, frame)).rejects.toThrow(/disposed/)
    await expect(own.getPublicKey()).rejects.toThrow(/disposed/)
    expect(() => LeanSphincsSigner.fromSecretSeed(new Uint8Array(31))).toThrow(SignerError)
  })
})

describe('externalLeanSphincsSigner', () => {
  const secret = derivePqSecretSeed(SEED, 'lean-sphincs', 1)
  const other = derivePqSecretSeed(SEED, 'lean-sphincs', 2)
  const { publicKey, topTree } = leanSphincsKeygen(secret)

  it('releases a signature of its key and counts signatures', async () => {
    const counts: bigint[] = []
    const signer = externalLeanSphincsSigner({ publicKey, sign: async (m) => leanSphincsSign(secret, m, topTree), onSign: (n) => void counts.push(n) })
    expect(signer.kind).toBe('external')
    expect((await signer.sign(txHash, frame)).length).toBe(LEAN_SPHINCS.signatureBytes)
    await signer.sign(txHash, frame)
    expect(counts).toEqual([1n, 2n])
  })

  it("refuses another key's signature, garbage, and anything after a budget stop", async () => {
    const wrongKey = externalLeanSphincsSigner({ publicKey, sign: async (m) => leanSphincsSign(other, m) })
    await expect(wrongKey.sign(txHash, frame)).rejects.toThrow(/does not verify/)
    const garbage = externalLeanSphincsSigner({ publicKey, sign: async () => new Uint8Array(LEAN_SPHINCS.signatureBytes) })
    await expect(garbage.sign(txHash, frame)).rejects.toThrow(/does not verify/)
    const budget = externalLeanSphincsSigner({ publicKey, sign: async (m) => leanSphincsSign(secret, m, topTree), onSign: (n) => { if (n > 1n) throw new SignerError('Signature budget used up: rotate the key.') } })
    await budget.sign(txHash, frame)
    await expect(budget.sign(txHash, frame)).rejects.toThrow(/budget/)
    await expect(budget.sign(txHash, { context: 'vault' })).rejects.toThrow(/pqDigest/)
  })

  it('asks the backend only for what passed the checks, and releases nothing after dispose', async () => {
    const asked: Array<{ message: string; options: unknown }> = []
    const backend = async (m: Uint8Array, o: unknown): Promise<Uint8Array> => {
      asked.push({ message: hex(m), options: { ...(o as object) } })
      return leanSphincsSign(secret, m, topTree)
    }
    const signer = externalLeanSphincsSigner({ publicKey, sign: backend })
    // The caller rewrites its own objects while the call is in flight.
    const message = txHash.slice()
    const options = { ...frame }
    const pending = signer.sign(message, options)
    message.fill(0xee)
    options.context = 'vault'
    options.chain = 'eip155:1'
    expect(leanSphincsVerify(publicKey, txHash, await pending)).toBe(true)
    expect(asked).toEqual([{ message: hex(txHash), options: frame }])
    // Requests that fail a check never reach the backend.
    await expect(signer.sign(Array.from(txHash) as never, frame)).rejects.toThrow(SignerError)
    await expect(signer.sign('x'.repeat(32) as never, frame)).rejects.toThrow(SignerError)
    await expect(signer.sign(txHash, { context: 'anything-at-all', chain: SEPOLIA })).rejects.toThrow(SignerError)
    expect(asked.length).toBe(1)
    // A call in flight when the signer is disposed releases nothing.
    const late = signer.sign(txHash, frame)
    signer.dispose()
    await expect(late).rejects.toThrow(/disposed/)
  })

  it('keeps its own copy of the public key, also of a Node Buffer', async () => {
    const buffer = Buffer.from(publicKey)
    const signer = externalLeanSphincsSigner({ publicKey: buffer, sign: async (m) => leanSphincsSign(secret, m, topTree) })
    const handed = await signer.getPublicKey()
    handed[0] = handed[0]! ^ 0xff
    buffer.fill(0)
    expect(hex(await signer.getPublicKey())).toBe(hex(publicKey))
    expect((await signer.sign(txHash, frame)).length).toBe(LEAN_SPHINCS.signatureBytes)
    expect(() => externalLeanSphincsSigner({ publicKey: 'a'.repeat(32) as never, sign: async () => new Uint8Array(0) })).toThrow(SignerError)
  })
})
