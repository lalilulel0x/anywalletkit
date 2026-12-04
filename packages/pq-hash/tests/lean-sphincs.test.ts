import { createHash } from 'node:crypto'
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

// Second review, 2026-12-04: beyond the five reference vectors.
describe('leanSPHINCS beyond the vectors', () => {
  it('no byte of a signature is ignored: a flipped bit in each of the 7,740 fails', () => {
    const v = vectors.sign[0]!
    const message = bytes(v.message)
    const signature = bytes(v.signature)
    const { publicKey } = leanSphincsKeygen(bytes(v.seed))
    const accepted: number[] = []
    for (let at = 0; at < signature.length; at++) {
      // A different bit in each byte, so all eight positions are covered many times over.
      signature[at] = signature[at]! ^ (1 << (at % 8))
      if (leanSphincsVerify(publicKey, message, signature)) accepted.push(at)
      signature[at] = signature[at]! ^ (1 << (at % 8))
    }
    expect(accepted).toEqual([])
    expect(leanSphincsVerify(publicKey, message, signature)).toBe(true)
  })

  it('keys it never saw: generate, sign, verify, for seeds and messages outside the vectors', () => {
    // Seeds and messages are fixed (a counter through SHA-256), so a failure can be repeated.
    const pick = (label: string, i: number) => bytes(createHash('sha256').update(`${label}/${i}`).digest('hex'))
    const keys = [0, 1, 2].map((i) => ({ seed: pick('seed', i), ...leanSphincsKeygen(pick('seed', i)) }))
    expect(new Set(keys.map((k) => hex(k.publicKey))).size).toBe(3)
    for (const [i, key] of keys.entries()) {
      for (const j of [0, 1]) {
        const message = pick(`message/${i}`, j)
        const stats = { permutations: 0 }
        const signature = leanSphincsSign(key.seed, message, key.topTree)
        expect(signature).toHaveLength(LEAN_SPHINCS.signatureBytes)
        expect(leanSphincsVerify(key.publicKey, message, signature, stats)).toBe(true)
        // The cost of a verification does not depend on the key, the message or the signature.
        expect(stats.permutations).toBe(LEAN_SPHINCS.verifyPermutations)
        // With or without the kept top tree, the signature is the same bytes: signing is deterministic.
        if (j === 0) expect(hex(leanSphincsSign(key.seed, message))).toBe(hex(signature))
        // It is a signature of this message under this key, and of nothing else.
        expect(leanSphincsVerify(key.publicKey, pick(`message/${i}`, j + 2), signature)).toBe(false)
        for (const other of keys) if (other !== key) expect(leanSphincsVerify(other.publicKey, message, signature)).toBe(false)
      }
    }
  })

  it('verification answers false, and never throws, for anything that is not bytes', () => {
    const v = vectors.sign[0]!
    const message = bytes(v.message)
    const signature = bytes(v.signature)
    const { publicKey } = leanSphincsKeygen(bytes(v.seed))
    const junk: unknown[] = [undefined, null, 0, 'x', {}, [], Array.from(message), new Uint8Array(0), new Uint16Array(16), new ArrayBuffer(32), { length: 32 }]
    for (const bad of junk) {
      expect(leanSphincsVerify(bad as never, message, signature)).toBe(false)
      expect(leanSphincsVerify(publicKey, bad as never, signature)).toBe(false)
      expect(leanSphincsVerify(publicKey, message, bad as never)).toBe(false)
    }
    // One byte more or less, at either end.
    const longer = new Uint8Array(signature.length + 1)
    longer.set(signature)
    expect(leanSphincsVerify(publicKey, message, longer)).toBe(false)
    longer.set(signature, 1)
    expect(leanSphincsVerify(publicKey, message, longer)).toBe(false)
    expect(leanSphincsVerify(publicKey, message, signature.subarray(0, signature.length - 1))).toBe(false)
    // A view into a larger buffer is read as its own bytes, not the buffer's.
    const padded = new Uint8Array(signature.length + 64)
    padded.set(signature, 32)
    expect(leanSphincsVerify(publicKey, message, padded.subarray(32, 32 + signature.length))).toBe(true)
    // A Node Buffer is a Uint8Array.
    expect(leanSphincsVerify(Buffer.from(publicKey), Buffer.from(message), Buffer.from(signature))).toBe(true)
  })
})
