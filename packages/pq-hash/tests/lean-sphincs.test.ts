import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { LEAN_SPHINCS, LEAN_SPHINCS_VERSION, leanSphincsKeygen, leanSphincsSign, leanSphincsVerify } from '../src/index.js'

// Known-answer vectors of the Lean 4 reference (ethereum/EthLib), pinned by commit.
const vectors = JSON.parse(readFileSync(new URL('../vectors/lean-sphincs.json', import.meta.url), 'utf8')) as {
  scheme: string
  keygen: Array<{ name: string; seed: string; publicKey: string }>
  sign: Array<{ name: string; seed: string; message: string; signature: string }>
}
const bytes = (hex: string) => Uint8Array.from(hex.replace(/^0x/, '').match(/../g)!.map((b) => parseInt(b, 16)))
const hex = (b: Uint8Array) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

describe('leanSPHINCS against the EthLib vectors', () => {
  it('the vectors are the ones this version names', () => {
    expect(vectors.scheme).toBe(LEAN_SPHINCS_VERSION)
  })

  for (const v of vectors.keygen) {
    it(`key generation: ${v.name}`, () => {
      expect(hex(leanSphincsKeygen(bytes(v.seed)).publicKey)).toBe(v.publicKey)
    })
  }

  for (const v of vectors.sign) {
    it(`signing: ${v.name}`, () => {
      const seed = bytes(v.seed)
      const message = bytes(v.message)
      const signature = leanSphincsSign(seed, message)
      expect(signature.length).toBe(LEAN_SPHINCS.signatureBytes)
      expect(hex(signature)).toBe(v.signature)

      const { publicKey, topTree } = leanSphincsKeygen(seed)
      const stats = { permutations: 0 }
      expect(leanSphincsVerify(publicKey, message, signature, stats)).toBe(true)
      expect(stats.permutations).toBe(LEAN_SPHINCS.verifyPermutations)

      // The cached top tree changes the cost, not the signature.
      expect(hex(leanSphincsSign(seed, message, topTree))).toBe(v.signature)
    })
  }
})

describe('leanSPHINCS verification refuses everything else', () => {
  const v = vectors.sign[0]!
  const message = bytes(v.message)
  const signature = bytes(v.signature)
  const { publicKey } = leanSphincsKeygen(bytes(v.seed))

  it('a flipped bit anywhere in the signature', () => {
    // One position in each part: R, a FORS secret, a FORS path, a counter, a chain value, a tree path.
    for (const at of [0, 16, 40, 16 + 24 * 11 * 16, 16 + 24 * 11 * 16 + 4, signature.length - 1]) {
      const bad = signature.slice()
      bad[at] = bad[at]! ^ 1
      expect(leanSphincsVerify(publicKey, message, bad), `byte ${at}`).toBe(false)
    }
  })

  it('a flipped bit in the message or the public key', () => {
    const m = message.slice()
    m[31] = m[31]! ^ 0x80
    expect(leanSphincsVerify(publicKey, m, signature)).toBe(false)
    for (const at of [0, 16]) {
      const pk = publicKey.slice()
      pk[at] = pk[at]! ^ 1
      expect(leanSphincsVerify(pk, message, signature)).toBe(false)
    }
  })

  it('wrong lengths, without throwing', () => {
    expect(leanSphincsVerify(publicKey, message, signature, Object.freeze({ permutations: 0 }))).toBe(true)
    expect(leanSphincsVerify(publicKey, message, signature.subarray(1))).toBe(false)
    expect(leanSphincsVerify(publicKey, message.subarray(1), signature)).toBe(false)
    expect(leanSphincsVerify(publicKey.subarray(1), message, signature)).toBe(false)
    expect(leanSphincsVerify(publicKey, message, new Uint8Array(LEAN_SPHINCS.signatureBytes))).toBe(false)
  })

  it('signing refuses a message that is not 32 bytes, and a wrong top tree', () => {
    expect(() => leanSphincsSign(bytes(v.seed), new Uint8Array(31))).toThrow(RangeError)
    expect(() => leanSphincsSign(new Uint8Array(31), message)).toThrow(RangeError)
    expect(() => leanSphincsSign(bytes(v.seed), message, [new Uint8Array(16)] as never)).toThrow(RangeError)
  })

  // A foreign top tree is not harmless: its root goes into the message digest, so signing over it
  // opens FORS leaves of the real key for a digest the real key never produced.
  it('signs over a top tree only when key generation built it from the same seed, in this session', () => {
    const seed = bytes(v.seed)
    const own = leanSphincsKeygen(seed)
    const other = leanSphincsKeygen(new Uint8Array(32).fill(7))
    expect(hex(leanSphincsSign(seed, message, own.topTree))).toBe(v.signature)
    // The handle carries no data, so there is nothing to store or to restore.
    expect(Object.keys(own.topTree)).toEqual(['kind'])
    expect(JSON.stringify(own.topTree)).toBe('{"kind":"lean-sphincs-top-tree"}')
    for (const foreign of [other.topTree, { ...own.topTree }, JSON.parse(JSON.stringify(own.topTree)), structuredClone(own.topTree), [], {}, 'lean-sphincs-top-tree', null]) {
      expect(() => leanSphincsSign(seed, message, foreign as never)).toThrow(/not a top tree of this seed/)
    }
    // A second key generation of the same seed is a tree of the same seed.
    expect(hex(leanSphincsSign(seed, message, leanSphincsKeygen(seed).topTree))).toBe(v.signature)
  })
})
