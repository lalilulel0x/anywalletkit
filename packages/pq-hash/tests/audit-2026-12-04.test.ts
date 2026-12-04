// Second independent audit, 2026-12-04. Each test is a finding of that audit, written first as its reproduction.
import { describe, expect, it } from 'vitest'
import { SignerError } from '@anywalletkit/core'
import {
  LEAN_SPHINCS,
  LeanSphincsSigner,
  commitBindings,
  derivePqSecretSeed,
  externalLeanSphincsSigner,
  isPqDigest,
  leanSphincsKeygen,
  leanSphincsSign,
  leanSphincsVerify,
  pqDigest,
  pqDigestChain,
  pqKeyType,
  verifyBinding,
  type PqBinding,
} from '../src/index.js'

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)))
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
const SEED = bytes('5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4')
const SEPOLIA = 'eip155:11155111'
const frame = { context: 'evm-frame', chain: SEPOLIA }
const hash = new Uint8Array(32).fill(0x3c)
const fields = { domain: 'vault', account: 'TVault', nonce: 0n, payload: Uint8Array.of(1) } as const

describe('HIGH: what is signed in a digest context is the digest that was checked', () => {
  const secret = derivePqSecretSeed(SEED, 'lean-sphincs', 0, 'tron')
  const tron = LeanSphincsSigner.fromSecretSeed(secret, 'tron')
  const mainnet = new Uint8Array(pqDigest({ ...fields, chain: 'tron:0x2b6653dc' }))
  /** A testnet digest that hands other bytes to anything that copies it through its iterator. */
  const disguised = (how: 'own-iterator' | 'prototype', other: Uint8Array) => {
    const digest = pqDigest({ ...fields, chain: 'tron:nile' })
    const honest = new Uint8Array(digest)
    const iterator = function* () { yield* other }
    if (how === 'own-iterator') Object.defineProperty(digest, Symbol.iterator, { value: iterator })
    else Object.setPrototypeOf(digest, Object.create(Uint8Array.prototype, { [Symbol.iterator]: { value: iterator } }))
    return { digest, honest }
  }

  for (const how of ['own-iterator', 'prototype'] as const) {
    it(`the local signer signs the testnet digest, not what its iterator yields (${how})`, async () => {
      const { digest, honest } = disguised(how, mainnet)
      // To every check it is the testnet digest.
      expect([isPqDigest(digest), pqDigestChain(digest), hex(new Uint8Array(digest))]).toEqual([true, 'tron:nile', hex(honest)])
      const signature = await tron.sign(digest, { context: 'vault' })
      expect(leanSphincsVerify(tron.publicKey, mainnet, signature)).toBe(false)
      expect(leanSphincsVerify(tron.publicKey, honest, signature)).toBe(true)
    })

    it(`a key held elsewhere is asked for the testnet digest only (${how})`, async () => {
      const asked: string[] = []
      const external = externalLeanSphincsSigner({ publicKey: tron.publicKey, family: 'tron', sign: async (m) => (asked.push(hex(m)), leanSphincsSign(secret, m)) })
      const { digest, honest } = disguised(how, new Uint8Array(32).fill(0x66))
      const signature = await external.sign(digest, { context: 'vault' })
      expect(asked).toEqual([hex(honest)])
      expect(leanSphincsVerify(tron.publicKey, honest, signature)).toBe(true)
    })
  }
})

describe('MEDIUM: one public key is the key of one chain family', () => {
  it('a bare secret seed cannot be made the key of a second family in the same session', async () => {
    const secret = derivePqSecretSeed(SEED, 'lean-sphincs', 21, 'evm')
    const evm = LeanSphincsSigner.fromSecretSeed(secret, 'evm')
    expect(() => LeanSphincsSigner.fromSecretSeed(secret, 'tron')).toThrow(/already the key of the 'evm' family/)
    // A stored public key that matches does not help: it is the same key.
    expect(() => LeanSphincsSigner.fromSecretSeed(secret, 'tron', evm.publicKey)).toThrow(SignerError)
    // The same family again is the same key in the same family.
    expect(hex(LeanSphincsSigner.fromSecretSeed(secret, 'evm').publicKey)).toBe(hex(evm.publicKey))
    expect((await evm.sign(hash, frame)).length).toBe(LEAN_SPHINCS.signatureBytes)
  })

  it('neither can a key held elsewhere, in either order', () => {
    const { publicKey } = leanSphincsKeygen(derivePqSecretSeed(SEED, 'lean-sphincs', 22, 'tron'))
    const backend = async () => new Uint8Array(0)
    expect(externalLeanSphincsSigner({ publicKey, family: 'tron', sign: backend }).family).toBe('tron')
    expect(() => externalLeanSphincsSigner({ publicKey, family: 'near', sign: backend })).toThrow(/already the key of the 'tron' family/)
    expect(() => LeanSphincsSigner.fromSecretSeed(derivePqSecretSeed(SEED, 'lean-sphincs', 22, 'tron'), 'near')).toThrow(SignerError)
    // A key that came from the seed has its family in the derivation: the external wrapper cannot relabel it.
    const derived = LeanSphincsSigner.fromSeed(SEED, 'solana', 23)
    expect(() => externalLeanSphincsSigner({ publicKey: derived.publicKey, family: 'ton', sign: backend })).toThrow(/already the key of the 'solana' family/)
  })
})

describe('LOW: verification reads bytes, not what an object says about itself', () => {
  const seed = new Uint8Array(32).fill(4)
  const { publicKey } = leanSphincsKeygen(seed)
  const signature = leanSphincsSign(seed, hash)
  const withOwn = <T extends object>(target: T, name: PropertyKey, descriptor: PropertyDescriptor): T => Object.defineProperty(target, name, descriptor)

  it('answers false without throwing for a Proxy, a throwing getter and a replaced method', () => {
    expect(leanSphincsVerify(publicKey, hash, signature)).toBe(true)
    for (const at of [0, 1, 2]) {
      const args: [Uint8Array, Uint8Array, Uint8Array] = [publicKey, hash, signature]
      args[at] = new Proxy(args[at]!, {})
      expect(leanSphincsVerify(...args), `Proxy at ${at}`).toBe(false)
    }
    expect(leanSphincsVerify(publicKey, hash, withOwn(signature.slice(), 'length', { get() { throw new Error('boom') } }))).toBe(true) // its bytes are a signature; the getter is never read
    expect(leanSphincsVerify(publicKey, hash, withOwn(signature.slice(), 'subarray', { value: () => undefined }))).toBe(true)
    expect(leanSphincsVerify(publicKey, withOwn(new Uint8Array(40), 'length', { value: 32 }), signature)).toBe(false)
  })

  it('does not accept an object whose own bytes are not the signature or the message', () => {
    // 36 bytes that say they are 32.
    const long = new Uint8Array(36)
    long.set(hash)
    expect(leanSphincsVerify(publicKey, withOwn(long, 'length', { value: 32 }), signature)).toBe(false)
    // 7,740 zero bytes that point at a real signature through `subarray` and `buffer`.
    class Lying extends Uint8Array {
      override subarray(begin?: number, end?: number) { return signature.subarray(begin, end) as never }
      override get buffer() { return signature.buffer as never }
    }
    const lying = new Lying(LEAN_SPHINCS.signatureBytes)
    expect(leanSphincsVerify(publicKey, hash, lying)).toBe(false)
    // The count of a refusal that never hashed is 0, and it is always written.
    const stats = { permutations: -1 }
    expect([leanSphincsVerify(publicKey, hash, new Uint8Array(3), stats), stats.permutations]).toEqual([false, 0])
    expect([leanSphincsVerify(publicKey, hash, signature, stats), stats.permutations]).toEqual([true, LEAN_SPHINCS.verifyPermutations])
  })

  it('the signer refuses the same objects as a SignerError', async () => {
    const signer = LeanSphincsSigner.fromSecretSeed(seed, 'evm')
    await expect(signer.sign(new Proxy(hash, {}), frame)).rejects.toThrow(SignerError)
    await expect(signer.sign(withOwn(new Uint8Array(64), 'length', { value: 32 }), frame)).rejects.toThrow(/32-byte/)
    // A subclass and a Buffer are bytes like any other: their storage is what is signed.
    class Mine extends Uint8Array {}
    const mine = new Mine(32).fill(0x3c)
    expect(hex(await signer.sign(mine, frame))).toBe(hex(signature))
    expect(hex(await signer.sign(Buffer.from(hash), frame))).toBe(hex(signature))
  })

  it('the parameters cannot be changed by another module', () => {
    expect(Object.isFrozen(LEAN_SPHINCS)).toBe(true)
    expect(() => { (LEAN_SPHINCS as { messageBytes: number }).messageBytes = 31 }).toThrow(TypeError)
    expect(() => leanSphincsSign(seed, new Uint8Array(31))).toThrow(RangeError)
  })
})

describe('LOW: a key held elsewhere', () => {
  const secret = derivePqSecretSeed(SEED, 'lean-sphincs', 31, 'evm')
  const { publicKey } = leanSphincsKeygen(secret)

  it('releases its own copy of the verified bytes, not the array the backend keeps', async () => {
    let kept: Uint8Array | undefined
    const signer = externalLeanSphincsSigner({ publicKey, family: 'evm', sign: async (m) => (kept = leanSphincsSign(secret, m)) })
    const released = await signer.sign(hash, frame)
    expect(released).not.toBe(kept)
    kept!.fill(0)
    expect(leanSphincsVerify(publicKey, hash, released)).toBe(true)
    expect(Object.getPrototypeOf(released)).toBe(Uint8Array.prototype)
  })

  it('reads its public key once, and is frozen', async () => {
    let reads = 0
    const other = leanSphincsKeygen(new Uint8Array(32).fill(8)).publicKey
    const options = {
      get publicKey() { return reads++ === 0 ? publicKey : other },
      family: 'evm' as const,
      sign: async (m: Uint8Array) => leanSphincsSign(secret, m),
    }
    const signer = externalLeanSphincsSigner(options)
    expect(reads).toBe(1)
    expect(hex(await signer.getPublicKey())).toBe(hex(publicKey))
    expect(leanSphincsVerify(publicKey, hash, await signer.sign(hash, frame))).toBe(true)
    expect(Object.isFrozen(signer)).toBe(true)
    expect(() => { (signer as { sign: unknown }).sign = async () => new Uint8Array(0) }).toThrow(TypeError)
  })
})

describe('LOW: verifyBinding reads a proof and a binding once', () => {
  const key = (n: number) => new Uint8Array(32).fill(n)
  const salt = new Uint8Array(32).fill(9)
  const bindings: PqBinding[] = [0, 1, 2, 3].map((i) => ({ chain: SEPOLIA, address: `0x${String(i + 1).repeat(40)}`, version: 'lean-sphincs/v0+c4474ed', publicKey: key(i + 1) }))
  const { root, proofs } = commitBindings(bindings, salt)

  it('a public key that changes between reads is read once', () => {
    let reads = 0
    const shifty = { ...bindings[1]!, get publicKey() { return reads++ === 0 ? key(2) : key(0x66) } }
    expect([verifyBinding(root, shifty, proofs[1]!), reads]).toEqual([true, 1])
    reads = 0
    const wrongFirst = { ...bindings[1]!, get publicKey() { return reads++ === 0 ? key(0x66) : key(2) } }
    expect([verifyBinding(root, wrongFirst, proofs[1]!), reads]).toEqual([false, 1])
  })

  it('a sibling list is what its indexes hold: one position opens a leaf, and the work is bounded', () => {
    // 40 "siblings" by length, two by iteration: the leaf at 1 used to open at 1 + 2^39 and at 5.
    const forty = new Array<Uint8Array>(40)
    Object.defineProperty(forty, Symbol.iterator, { value: function* () { yield proofs[1]!.siblings[0]!; yield proofs[1]!.siblings[1]! } })
    for (const index of [1, 5, 1 + 2 ** 39]) expect(verifyBinding(root, bindings[1]!, { ...proofs[1]!, index, siblings: forty }), String(index)).toBe(false)
    // A list that says 1 and yields 300,000 is read as 1.
    const endless = Object.assign([proofs[1]!.siblings[0]!], { *[Symbol.iterator]() { for (let i = 0; i < 300_000; i++) yield new Uint8Array(32) } })
    const started = Date.now()
    expect(verifyBinding(root, bindings[1]!, { ...proofs[1]!, siblings: endless })).toBe(false)
    expect(Date.now() - started).toBeLessThan(100)
    // -0 is not a position.
    expect(verifyBinding(root, bindings[0]!, proofs[0]!)).toBe(true)
    expect(verifyBinding(root, bindings[0]!, { ...proofs[0]!, index: -0 })).toBe(false)
  })

  it('proofs share no array: writing to one changes no other', () => {
    const fresh = commitBindings(bindings, salt)
    fresh.proofs[0]!.siblings[1]!.fill(0)
    fresh.proofs[0]!.leafSalt.fill(0)
    expect(verifyBinding(fresh.root, bindings[0]!, fresh.proofs[0]!)).toBe(false)
    for (const i of [1, 2, 3]) expect(verifyBinding(fresh.root, bindings[i]!, fresh.proofs[i]!), String(i)).toBe(true)
  })
})

describe('LOW: the signer class', () => {
  it('cannot be constructed around its factories', () => {
    const Raw = LeanSphincsSigner as unknown as new (...args: unknown[]) => LeanSphincsSigner
    expect(() => new Raw(new Uint8Array(32).fill(5), 'evm', 7)).toThrow(/fromSeed or LeanSphincsSigner.fromSecretSeed/)
    expect(() => new Raw(Symbol('LeanSphincsSigner'), new Uint8Array(32).fill(5), 'evm', 7)).toThrow(SignerError)
    class Sub extends (LeanSphincsSigner as unknown as new (...args: unknown[]) => LeanSphincsSigner) {}
    expect(() => new Sub(new Uint8Array(32).fill(5), 'evm', null)).toThrow(SignerError)
  })

  it('its shared getters and methods cannot be replaced, and a look-alike is not a signer', () => {
    const signer = LeanSphincsSigner.fromSeed(SEED, 'evm', 41)
    const expected = hex(signer.publicKey)
    expect(() => Object.defineProperty(LeanSphincsSigner.prototype, 'publicKey', { get: () => new Uint8Array(32).fill(0xee) })).toThrow(TypeError)
    expect(() => { (LeanSphincsSigner.prototype as { sign: unknown }).sign = async () => new Uint8Array(0) }).toThrow(TypeError)
    expect(() => { (LeanSphincsSigner as { fromSeed: unknown }).fromSeed = () => signer }).toThrow(TypeError)
    expect(hex(signer.publicKey)).toBe(expected)
    const lookalike = Object.create(signer) as LeanSphincsSigner
    expect(() => lookalike.publicKey).toThrow(SignerError)
    expect(() => JSON.stringify(lookalike)).toThrow(SignerError)
  })

  it('a getter on the options that disposes the signer ends the call as "disposed", with nothing computed', async () => {
    const signer = LeanSphincsSigner.fromSeed(SEED, 'evm', 42)
    const options = { context: 'evm-frame', get chain() { signer.dispose(); return SEPOLIA } }
    await expect(signer.sign(hash, options)).rejects.toThrow(/disposed/)
  })

  it('answers bad input with the error class it documents', () => {
    expect(() => LeanSphincsSigner.fromSeed(SEED.slice(0, 63), 'evm')).toThrow(SignerError)
    for (const account of [-1, 2 ** 32, 1.5, NaN, '1', 1n]) expect(() => LeanSphincsSigner.fromSeed(SEED, 'evm', account as never), String(account)).toThrow(SignerError)
    const proxy = new Proxy(new Uint8Array(32), { get: () => Symbol('x') })
    expect(() => LeanSphincsSigner.fromSeed(SEED, 'evm', 43, proxy)).toThrow(/not the key of this seed/)
  })
})

describe('LOW: names are looked up in tables, not on Object.prototype', () => {
  it('pqKeyType knows the algorithms it lists and no inherited name', () => {
    for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(() => pqKeyType(name as never), name).toThrow(/hash-based keys only/)
      expect(() => derivePqSecretSeed(SEED, name as never), name).toThrow(/hash-based keys only/)
    }
  })
})
