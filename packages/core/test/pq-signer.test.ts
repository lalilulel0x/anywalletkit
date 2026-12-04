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

describe('pqAssumption', () => {
  it('separates hash-based schemes from lattice ones', () => {
    expect(['lean-sphincs', 'slh-dsa-sha2-128s', 'slh-dsa-sha2-128f', 'slh-dsa-shake-128s'].map((a) => pqAssumption(a as never))).toEqual(['hash', 'hash', 'hash', 'hash'])
    expect(['ml-dsa-44', 'ml-dsa-65', 'falcon-512'].map((a) => pqAssumption(a as never))).toEqual(['lattice', 'lattice', 'lattice'])
  })
})
