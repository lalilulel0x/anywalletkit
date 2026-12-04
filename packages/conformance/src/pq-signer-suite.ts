import { describe, expect, it } from 'vitest'
import { SignerError, pqAssumption, type PqAlgorithm, type PqSignOptions, type PqSigner, type PqVerify } from '@anywalletkit/core'

/** One known answer: what the signer under test must produce for `message`, byte for byte. */
export interface PqSignerVector {
  name: string
  message: Uint8Array
  signature: Uint8Array
  /** Options of this signature; the suite's `signOptions` when omitted. */
  options?: PqSignOptions
}

/** A request the signer must refuse with a `SignerError`. */
export interface PqSignerRefusal {
  name: string
  message: Uint8Array
  options: PqSignOptions
}

export interface PqSignerSuiteOptions {
  /**
   * A new signer for the same key on every call. Each test makes its own and disposes it, so the
   * factory must not hand out one shared object.
   */
  create: () => PqSigner | Promise<PqSigner>
  /**
   * The scheme's verifier. Where a second implementation exists (a reference, a native module),
   * pass that one: two implementations that agree say more than one that agrees with itself.
   */
  verify: PqVerify
  /** Options of a signature the signer gives: a context, and a chain where the signer needs one. */
  signOptions: PqSignOptions
  /** The message the suite signs. Default: 32 bytes of 0xab, the size of a transaction hash. */
  message?: Uint8Array
  /** What the signer must state about itself. Each field is checked when given. */
  expected?: {
    kind?: PqSigner['kind']
    algorithm?: PqAlgorithm
    version?: string
    lifetime?: bigint
    publicKey?: Uint8Array
    signatureBytes?: number
  }
  /** True when the same key and message always give the same signature (leanSPHINCS, SLH-DSA deterministic). */
  deterministic?: boolean
  /** Known answers for the key `create` returns. They imply `deterministic`. */
  vectors?: PqSignerVector[]
  /** Requests the signer must refuse: a network it does not act for, a context it needs more for. */
  refuses?: PqSignerRefusal[]
  /**
   * The secret bytes behind the signer (seed, expanded key), at least 16 bytes each. The suite then
   * looks for them in everything it can read from the object, before and after a signature: own
   * and inherited properties, getters, typed arrays, buffers, arrays of numbers, maps, sets and the
   * JSON form, as bytes, hex or base64. It cannot see into a closure or a module, which is where a
   * secret belongs.
   */
  secrets?: Uint8Array[]
}

const ALGORITHMS: readonly PqAlgorithm[] = ['lean-sphincs', 'slh-dsa-sha2-128s', 'slh-dsa-sha2-128f', 'slh-dsa-shake-128s', 'ml-dsa-44', 'ml-dsa-65', 'falcon-512']

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

const isSignerError = (e: unknown): boolean => e instanceof SignerError

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function base64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += BASE64[n >> 18]! + BASE64[(n >> 12) & 63]! + (i + 1 < bytes.length ? BASE64[(n >> 6) & 63]! : '=') + (i + 2 < bytes.length ? BASE64[n & 63]! : '=')
  }
  return out
}

const isByte = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255

/**
 * Everything that can be read from `root` as text: strings as they are, and bytes (typed arrays,
 * buffers, arrays of numbers) as hex. It follows own properties, the properties and getters of the
 * prototypes, maps, sets and `toJSON()`.
 */
function readable(root: object, depth = 5): string {
  const seen = new Set<unknown>()
  const out: string[] = []
  const walk = (value: unknown, left: number): void => {
    if (typeof value === 'string') return void out.push(value)
    if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return
    seen.add(value)
    if (ArrayBuffer.isView(value)) return void out.push(hex(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)))
    if (value instanceof ArrayBuffer) return void out.push(hex(new Uint8Array(value)))
    if (left === 0) return
    if (Array.isArray(value) && value.length > 0 && value.every(isByte)) out.push(hex(Uint8Array.from(value as number[])))
    if (value instanceof Map) for (const [k, v] of value) { walk(k, left - 1); walk(v, left - 1) }
    if (value instanceof Set) for (const v of value) walk(v, left - 1)
    for (let o: object | null = value; o && o !== Object.prototype && o !== Function.prototype && o !== Array.prototype; o = Object.getPrototypeOf(o) as object | null) {
      for (const key of Reflect.ownKeys(o)) {
        const d = Object.getOwnPropertyDescriptor(o, key)
        if (!d) continue
        try {
          if ('value' in d) {
            if (key === 'toJSON' && typeof d.value === 'function') walk((d.value as () => unknown).call(value), left - 1)
            else if (o === value || typeof d.value !== 'function') walk(d.value, left - 1)
          } else if (d.get) {
            walk(d.get.call(value), left - 1)
          }
        } catch {
          // A getter that refuses shows nothing.
        }
      }
    }
  }
  walk(root, depth)
  return out.join('\n')
}

/** Fails when any of `secrets` can be read from `signer`, whole or by its first bytes. */
function expectNoSecret(signer: PqSigner, secrets: Uint8Array[], when: string): void {
  // A bigint (the signature limit) has no JSON form of its own.
  const json = JSON.stringify(signer, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)) ?? ''
  const text = `${readable(signer)}\n${json}\n${readable(JSON.parse(json || 'null') ?? {})}`
  const lower = text.toLowerCase()
  for (const secret of secrets) {
    expect(secret.length, 'a secret of at least 16 bytes').toBeGreaterThanOrEqual(16)
    const h = hex(secret)
    expect(lower.includes(h) || lower.includes(h.slice(0, 32)), `the secret is readable from the signer ${when}`).toBe(false)
    // 15 bytes are 20 base64 characters that do not depend on what follows.
    const b = base64(secret.subarray(0, 15))
    const url = b.replace(/\+/g, '-').replace(/\//g, '_')
    expect(text.includes(b) || text.includes(url), `the secret is readable from the signer ${when}, as base64`).toBe(false)
  }
}

/**
 * What every {@link PqSigner} promises: it states its scheme, its public key is stable and handed
 * out as a copy, a signature verifies under that key and under no other message, a signature
 * without a context is refused, no secret can be read from the object, and `dispose()` ends it.
 * It does not see whether a refused request reached a backend first: a signer for a key held
 * elsewhere tests that itself.
 * With `vectors` it is also compared byte for byte with known answers.
 *
 * Call it inside a test file; it registers `describe` / `it` blocks with vitest. A hash-based
 * signature can take a second, so give slow runtimes a `testTimeout`.
 */
export function describePqSigner(name: string, o: PqSignerSuiteOptions): void {
  // Real copies throughout: `slice()` of a Node Buffer is a view, and a check on a view of its
  // own original proves nothing.
  const message = Uint8Array.from(o.message ?? new Uint8Array(32).fill(0xab))
  const make = async (): Promise<PqSigner> => o.create()

  describe(`${name}: post-quantum signer conformance`, () => {
    it('states its scheme: kind, algorithm, pinned version and signature limit', async () => {
      const signer = await make()
      try {
        expect(['seed', 'external']).toContain(signer.kind)
        expect(ALGORITHMS).toContain(signer.algorithm)
        expect(typeof signer.version).toBe('string')
        expect(signer.version.length).toBeGreaterThan(0)
        expect(typeof signer.lifetime).toBe('bigint')
        expect(signer.lifetime > 0n).toBe(true)
        if (o.expected?.kind !== undefined) expect(signer.kind).toBe(o.expected.kind)
        if (o.expected?.algorithm !== undefined) expect(signer.algorithm).toBe(o.expected.algorithm)
        if (o.expected?.version !== undefined) expect(signer.version).toBe(o.expected.version)
        if (o.expected?.lifetime !== undefined) expect(signer.lifetime).toBe(o.expected.lifetime)
      } finally { signer.dispose() }
    })

    it('gives the same public key every time, as a copy', async () => {
      const signer = await make()
      const second = await make()
      try {
        const first = await signer.getPublicKey()
        expect(first).toBeInstanceOf(Uint8Array)
        if (pqAssumption(signer.algorithm) === 'hash') expect(first.length).toBe(32)
        if (o.expected?.publicKey) expect(hex(first)).toBe(hex(o.expected.publicKey))
        const before = hex(first)
        first.fill(0xff)
        expect(hex(await signer.getPublicKey())).toBe(before)
        // The key belongs to the factory's key, not to the object.
        expect(hex(await second.getPublicKey())).toBe(before)
      } finally { signer.dispose(); second.dispose() }
    })

    it('signs: the signature verifies under its public key, and under nothing else', async () => {
      const signer = await make()
      try {
        const publicKey = Uint8Array.from(await signer.getPublicKey())
        const sent = Uint8Array.from(message)
        const signature = await signer.sign(sent, { ...o.signOptions })
        expect(signature).toBeInstanceOf(Uint8Array)
        expect(hex(sent), 'signing must not change the message').toBe(hex(message))
        if (o.expected?.signatureBytes !== undefined) expect(signature.length).toBe(o.expected.signatureBytes)
        expect(o.verify(publicKey, message, signature)).toBe(true)

        const otherMessage = Uint8Array.from(message)
        otherMessage[0] = otherMessage[0]! ^ 1
        expect(o.verify(publicKey, otherMessage, signature)).toBe(false)
        const otherKey = Uint8Array.from(publicKey)
        otherKey[otherKey.length - 1] = otherKey[otherKey.length - 1]! ^ 1
        expect(o.verify(otherKey, message, signature)).toBe(false)
        for (const at of [0, signature.length >> 1, signature.length - 1]) {
          const bad = Uint8Array.from(signature)
          bad[at] = bad[at]! ^ 1
          expect(o.verify(publicKey, message, bad), `signature byte ${at}`).toBe(false)
        }

        if (o.deterministic || o.vectors?.length) expect(hex(await signer.sign(message, { ...o.signOptions }))).toBe(hex(signature))
      } finally { signer.dispose() }
    })

    it('refuses a signature without a context', async () => {
      const signer = await make()
      try {
        const { context: _context, ...withoutContext } = o.signOptions
        await expect(signer.sign(message, { ...o.signOptions, context: '' })).rejects.toSatisfy(isSignerError)
        await expect(signer.sign(message, withoutContext as never)).rejects.toSatisfy(isSignerError)
        await expect(signer.sign(message, { ...o.signOptions, context: 7 } as never)).rejects.toSatisfy(isSignerError)
        await expect(signer.sign(message, undefined as never)).rejects.toSatisfy(isSignerError)
      } finally { signer.dispose() }
    })

    it('leanSPHINCS signs exactly 32 bytes', async ({ skip }) => {
      const signer = await make()
      try {
        if (signer.algorithm !== 'lean-sphincs') return skip()
        for (const length of [0, 31, 33, 64]) {
          await expect(signer.sign(new Uint8Array(length), { ...o.signOptions }), `${length} bytes`).rejects.toSatisfy(isSignerError)
        }
      } finally { signer.dispose() }
    })

    for (const refusal of o.refuses ?? []) {
      it(`refuses: ${refusal.name}`, async () => {
        const signer = await make()
        try {
          await expect(signer.sign(refusal.message, refusal.options)).rejects.toSatisfy(isSignerError)
        } finally { signer.dispose() }
      })
    }

    for (const vector of o.vectors ?? []) {
      it(`known answer: ${vector.name}`, async () => {
        const signer = await make()
        try {
          const signature = await signer.sign(vector.message, { ...(vector.options ?? o.signOptions) })
          expect(hex(signature)).toBe(hex(vector.signature))
          expect(o.verify(await signer.getPublicKey(), vector.message, signature)).toBe(true)
        } finally { signer.dispose() }
      })
    }

    it('shows no secret, before and after a signature', async ({ skip }) => {
      if (!o.secrets?.length) return skip()
      const signer = await make()
      try {
        expectNoSecret(signer, o.secrets, 'before it signs')
        await signer.sign(message, { ...o.signOptions })
        expectNoSecret(signer, o.secrets, 'after it signed')
      } finally { signer.dispose() }
    })

    it('dispose() is idempotent and ends the signer', async () => {
      const signer = await make()
      signer.dispose()
      signer.dispose()
      await expect(signer.sign(message, { ...o.signOptions })).rejects.toSatisfy(isSignerError)
      await expect(signer.getPublicKey()).rejects.toSatisfy(isSignerError)
    })
  })
}
