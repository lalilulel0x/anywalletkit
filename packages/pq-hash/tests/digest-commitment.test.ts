import { describe, expect, it } from 'vitest'
import { commitBindings, isPqDigest, keccak256, pqDigest, verifyBinding, type PqBinding } from '../src/index.js'

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

describe('pqDigest', () => {
  const base = { domain: 'vault', chain: 'eip155:1', account: '0x000000000000000000000000000000000000dEaD', nonce: 7n, payload: Uint8Array.of(1, 2, 3) } as const

  it('is Keccak-256 (not SHA3-256)', () => {
    expect(hex(keccak256(''))).toBe('c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470')
  })

  it('changes with every field it binds', () => {
    const d = hex(pqDigest(base))
    expect(d).toHaveLength(64)
    expect(hex(pqDigest(base))).toBe(d)
    for (const other of [
      { ...base, domain: 'pq-message' as const },
      { ...base, chain: 'eip155:10' },
      { ...base, account: '0x000000000000000000000000000000000000bEEF' },
      { ...base, nonce: 8n },
      { ...base, payload: Uint8Array.of(1, 2, 4) },
    ]) expect(hex(pqDigest(other))).not.toBe(d)
  })

  it('remembers what it built, by identity', () => {
    const d = pqDigest(base)
    expect(isPqDigest(d)).toBe(true)
    expect(isPqDigest(d.slice())).toBe(false)
  })

  it('refuses a chain that is not CAIP-2, an empty account, a negative nonce', () => {
    expect(() => pqDigest({ ...base, chain: 'ethereum' })).toThrow(/CAIP-2/)
    expect(() => pqDigest({ ...base, account: '' })).toThrow(RangeError)
    expect(() => pqDigest({ ...base, nonce: -1n })).toThrow(RangeError)
  })
})

describe('binding commitment', () => {
  const key = (n: number) => new Uint8Array(32).fill(n)
  // One chain family per commitment: three accounts of the EVM family.
  const bindings: PqBinding[] = [
    { chain: 'eip155:11155111', address: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94', version: 'lean-sphincs/v0+c4474ed', publicKey: key(1) },
    { chain: 'eip155:84532', address: '0x6fac4d18c912343bf86fa7049364dd4e424ab9c0', version: 'lean-sphincs/v0+c4474ed', publicKey: key(2) },
    { chain: 'eip155:11155111', address: '0xb6716976a3ebe8d39aceb04372f22ff8e6802d7a', version: 'lean-sphincs/v0+c4474ed', publicKey: key(3) },
  ]
  const salt = new Uint8Array(32).fill(9)

  it('opens every binding against one root', () => {
    const { root, proofs } = commitBindings(bindings, salt)
    expect(root.length).toBe(32)
    expect(proofs).toHaveLength(3)
    bindings.forEach((b, i) => expect(verifyBinding(root, b, proofs[i]!)).toBe(true))
    expect(hex(commitBindings(bindings, salt).root)).toBe(hex(root))
  })

  it('refuses a binding with another key, address or position', () => {
    const { root, proofs } = commitBindings(bindings, salt)
    expect(verifyBinding(root, { ...bindings[0]!, publicKey: key(4) }, proofs[0]!)).toBe(false)
    expect(verifyBinding(root, { ...bindings[0]!, address: bindings[1]!.address }, proofs[0]!)).toBe(false)
    expect(verifyBinding(root, bindings[0]!, proofs[1]!)).toBe(false)
    expect(verifyBinding(root, bindings[0]!, { ...proofs[0]!, index: 99 })).toBe(false)
  })

  it('hides the bindings: another salt gives another root', () => {
    expect(hex(commitBindings(bindings, new Uint8Array(32).fill(8)).root)).not.toBe(hex(commitBindings(bindings, salt).root))
    expect(() => commitBindings([], salt)).toThrow(RangeError)
    expect(() => commitBindings(bindings, new Uint8Array(16))).toThrow(RangeError)
  })

  // Every part of a leaf has a fixed length, so a proof opens one binding and no other reading of the same bytes.
  it('refuses a salt, a sibling, a root or a public key of the wrong length', () => {
    const { root, proofs } = commitBindings(bindings, salt)
    const proof = proofs[0]!
    const binding = bindings[0]!
    expect(verifyBinding(root, binding, proof)).toBe(true)
    expect(verifyBinding(root, binding, { ...proof, leafSalt: new Uint8Array(0) })).toBe(false)
    expect(verifyBinding(root, binding, { ...proof, leafSalt: proof.leafSalt.subarray(0, 31) })).toBe(false)
    expect(verifyBinding(root, { ...binding, publicKey: new Uint8Array(64) }, proof)).toBe(false)
    expect(verifyBinding(root.subarray(0, 31), binding, proof)).toBe(false)
    if (proof.siblings.length > 0) expect(verifyBinding(root, binding, { ...proof, siblings: [proof.siblings[0]!.subarray(0, 31), ...proof.siblings.slice(1)] })).toBe(false)
    expect(() => commitBindings([{ ...binding, publicKey: new Uint8Array(33) }], salt)).toThrow(RangeError)
  })
})
