import { describe, expect, it } from 'vitest'
import { SignerError, externalPqSigner, pqAssumption, type PqVerify } from '../src/index.js'

// RFC 0001: post-quantum keys have their own interface. Core carries no scheme, so the verifier is
// supplied by the package that implements one; a stand-in is enough to test the wrapper.
const publicKey = new Uint8Array(32).fill(1)
const message = new Uint8Array(32).fill(2)
const good = new Uint8Array(8).fill(3)
const verify: PqVerify = (pk, msg, sig) => pk.every((b) => b === 1) && msg.length === 32 && sig.every((b) => b === 3)
const base = { algorithm: 'lean-sphincs', version: 'lean-sphincs/test', lifetime: 1n << 30n, publicKey, verify } as const

describe('externalPqSigner', () => {
  it('releases a signature that verifies, and reports the scheme', async () => {
    const signer = externalPqSigner({ ...base, sign: async () => good })
    expect(signer.kind).toBe('external')
    expect(signer.algorithm).toBe('lean-sphincs')
    expect(signer.lifetime).toBe(1n << 30n)
    expect(await signer.getPublicKey()).toEqual(publicKey)
    expect(await signer.sign(message, { context: 'evm-frame' })).toEqual(good)
  })

  it('refuses a signature that does not verify, and a verifier that throws', async () => {
    const bad = externalPqSigner({ ...base, sign: async () => new Uint8Array(8) })
    await expect(bad.sign(message, { context: 'evm-frame' })).rejects.toThrow(/does not verify/)
    const throws = externalPqSigner({ ...base, verify: () => { throw new Error('boom') }, sign: async () => good })
    await expect(throws.sign(message, { context: 'evm-frame' })).rejects.toThrow(SignerError)
  })

  it('gives the backend copies, verifies what it asked for, and releases nothing after dispose', async () => {
    const asked: Array<{ message: Uint8Array; options: unknown }> = []
    const signer = externalPqSigner({ ...base, sign: async (m, o) => { asked.push({ message: m, options: o }); m.fill(9); return good } })
    const sent = message.slice()
    const options = { context: 'evm-frame', chain: 'eip155:11155111' }
    const pending = signer.sign(sent, options)
    sent.fill(7)
    options.context = 'vault'
    expect(await pending).toEqual(good)
    // The backend saw the message and the options as they were when sign() was called, and its own copy.
    expect(asked[0]!.options).toEqual({ context: 'evm-frame', chain: 'eip155:11155111' })
    expect(Object.isFrozen(asked[0]!.options)).toBe(true)
    expect(asked[0]!.message).not.toBe(sent)
    await expect(signer.sign(Array.from(message) as never, { context: 'evm-frame' })).rejects.toThrow(SignerError)
    expect(asked.length).toBe(1)
    const late = signer.sign(message, { context: 'evm-frame' })
    signer.dispose()
    await expect(late).rejects.toThrow(/disposed/)
  })

  it('keeps its own copy of the public key, also of a Node Buffer', async () => {
    const buffer = Buffer.from(publicKey)
    const signer = externalPqSigner({ ...base, publicKey: buffer, sign: async () => good })
    const handed = await signer.getPublicKey()
    handed.fill(0)
    buffer.fill(0)
    expect(await signer.getPublicKey()).toEqual(publicKey)
    expect(await signer.sign(message, { context: 'evm-frame' })).toEqual(good)
    expect(() => externalPqSigner({ ...base, publicKey: 'a'.repeat(32) as never, sign: async () => good })).toThrow(SignerError)
  })

  it('needs a context', async () => {
    const signer = externalPqSigner({ ...base, sign: async () => good })
    await expect(signer.sign(message, { context: '' })).rejects.toThrow(/context/)
    await expect(signer.sign(message, undefined as never)).rejects.toThrow(/context/)
  })

  it('counts signatures before asking the backend, so a budget can stop one', async () => {
    let asked = 0
    const signer = externalPqSigner({ ...base, sign: async () => { asked++; return good }, onSign: (n) => { if (n > 2n) throw new SignerError('budget') } })
    await signer.sign(message, { context: 'evm-frame' })
    await signer.sign(message, { context: 'evm-frame' })
    await expect(signer.sign(message, { context: 'evm-frame' })).rejects.toThrow('budget')
    expect(asked).toBe(2)
  })

  it('does not share its public key buffer, and stops after dispose()', async () => {
    let disposed = 0
    const signer = externalPqSigner({ ...base, sign: async () => good, dispose: () => void disposed++ })
    ;(await signer.getPublicKey()).fill(0)
    expect(await signer.getPublicKey()).toEqual(publicKey)
    signer.dispose()
    signer.dispose()
    expect(disposed).toBe(1)
    await expect(signer.sign(message, { context: 'evm-frame' })).rejects.toThrow(/disposed/)
    await expect(signer.getPublicKey()).rejects.toThrow(/disposed/)
  })
})

// Second audit, 2026-12-04: what the wrapper reads, and when.
describe('externalPqSigner trusts bytes, not the objects that carry them', () => {
  it("signs what the message array holds, whatever the array's own methods answer", async () => {
    const asked: Uint8Array[] = []
    const signer = externalPqSigner({ ...base, sign: async (m) => { asked.push(m); return good } })
    const other = new Uint8Array(32).fill(8)
    const tricky = message.slice()
    Object.defineProperties(tricky, {
      [Symbol.iterator]: { value: () => other[Symbol.iterator]() },
      slice: { value: () => other.slice() },
      subarray: { value: () => other.slice() },
      length: { value: 64 },
    })
    await signer.sign(tricky, { context: 'evm-frame' })
    expect(Array.from(asked[0]!)).toEqual(Array.from(message))
    // A subclass that lies about itself is read the same way.
    class Lying extends Uint8Array {
      override get length(): number { return 0 }
      override [Symbol.iterator](): ArrayIterator<number> { return other[Symbol.iterator]() }
    }
    await signer.sign(Lying.from(message), { context: 'evm-frame' })
    expect(Array.from(asked[1]!)).toEqual(Array.from(message))
  })

  it("releases its own copy of the signature that was verified, not the backend's array", async () => {
    const backend = good.slice()
    const signer = externalPqSigner({ ...base, sign: async () => backend })
    const released = await signer.sign(message, { context: 'evm-frame' })
    expect(released).not.toBe(backend)
    expect(released.buffer).not.toBe(backend.buffer)
    // The backend keeps its array and can write to it later: that must not reach what was released.
    backend.fill(0)
    expect(released).toEqual(good)
    // What comes back is a plain Uint8Array, whatever the backend handed over.
    const fromBuffer = externalPqSigner({ ...base, sign: async () => Buffer.from(good) })
    expect(Object.getPrototypeOf(await fromBuffer.sign(message, { context: 'evm-frame' }))).toBe(Uint8Array.prototype)
  })

  it('verifies the bytes it releases: a backend array that answers differently when asked twice gets nowhere', async () => {
    // Verified through its methods this array is a good signature; its storage is not.
    const twoFaced = new Uint8Array(8)
    Object.defineProperties(twoFaced, {
      every: { value: () => true },
      [Symbol.iterator]: { value: () => good[Symbol.iterator]() },
      slice: { value: () => good.slice() },
    })
    const signer = externalPqSigner({ ...base, sign: async () => twoFaced })
    await expect(signer.sign(message, { context: 'evm-frame' })).rejects.toThrow(/does not verify/)
    for (const notBytes of [Array.from(good), good.buffer, 'signature', null, undefined, { length: 8 }]) {
      const odd = externalPqSigner({ ...base, sign: async () => notBytes as never })
      await expect(odd.sign(message, { context: 'evm-frame' })).rejects.toThrow(/does not verify/)
    }
  })

  it('accepts only `true` from the verifier', async () => {
    for (const answer of [1, 'yes', {}, Promise.resolve(true)]) {
      const signer = externalPqSigner({ ...base, verify: (() => answer) as never, sign: async () => good })
      await expect(signer.sign(message, { context: 'evm-frame' })).rejects.toThrow(/does not verify/)
    }
  })

  it('reads its options once: changing them afterwards changes nothing', async () => {
    const options = { ...base, publicKey: publicKey.slice(), sign: async (): Promise<Uint8Array> => good }
    const signer = externalPqSigner(options)
    options.verify = () => false
    options.sign = async () => new Uint8Array(8)
    options.publicKey.fill(0)
    ;(options as { algorithm: string }).algorithm = 'falcon-512'
    expect(signer.algorithm).toBe('lean-sphincs')
    expect(await signer.getPublicKey()).toEqual(publicKey)
    expect(await signer.sign(message, { context: 'evm-frame' })).toEqual(good)
  })

  it('is frozen: its methods and its scheme cannot be replaced', () => {
    const signer = externalPqSigner({ ...base, sign: async () => good })
    expect(Object.isFrozen(signer)).toBe(true)
    expect(() => { (signer as { sign: unknown }).sign = async () => new Uint8Array(8) }).toThrow(TypeError)
    expect(() => { (signer as { algorithm: string }).algorithm = 'falcon-512' }).toThrow(TypeError)
    expect(() => Object.defineProperty(signer, 'getPublicKey', { value: async () => new Uint8Array(32) })).toThrow(TypeError)
  })

  it('refuses to be built without a verifier or a signing callback', () => {
    expect(() => externalPqSigner({ ...base, verify: undefined as never, sign: async () => good })).toThrow(SignerError)
    expect(() => externalPqSigner({ ...base, sign: 'sign' as never })).toThrow(SignerError)
  })
})

describe('pqAssumption', () => {
  it('separates hash-based schemes from lattice ones', () => {
    expect(['lean-sphincs', 'slh-dsa-sha2-128s', 'slh-dsa-sha2-128f', 'slh-dsa-shake-128s'].map((a) => pqAssumption(a as never))).toEqual(['hash', 'hash', 'hash', 'hash'])
    expect(['ml-dsa-44', 'ml-dsa-65', 'falcon-512'].map((a) => pqAssumption(a as never))).toEqual(['lattice', 'lattice', 'lattice'])
  })
})
