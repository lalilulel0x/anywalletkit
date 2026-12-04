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
  /**
   * Two more messages the signer signs under `signOptions`, for the test that signs several times.
   * Default: `message` with its first byte changed, and with its last. Give them when the signer
   * signs only messages of a certain form.
   */
  moreMessages?: [Uint8Array, Uint8Array]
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
   * looks for any 16 bytes in a row of each, in everything it can read: the object before and after
   * a signature, the public key and the signatures it returns (with the buffers behind them), and
   * the errors it throws. See {@link describePqSigner} for where it looks and what it cannot see.
   */
  secrets?: Uint8Array[]
}

const ALGORITHMS: readonly PqAlgorithm[] = ['lean-sphincs', 'slh-dsa-sha2-128s', 'slh-dsa-sha2-128f', 'slh-dsa-shake-128s', 'ml-dsa-44', 'ml-dsa-65', 'falcon-512']

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

const isSignerError = (e: unknown): boolean => e instanceof SignerError

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_VALUE = new Map<string, number>([...Array.from(BASE64, (c, i): [string, number] => [c, i]), ['-', 62], ['_', 63]])

/** The bytes of a run of base64 or base64url characters, read from `from`. */
function unbase64(run: string, from: number): Uint8Array {
  const out: number[] = []
  for (let i = from; i + 1 < run.length; i += 4) {
    const v = [0, 1, 2, 3].map((k) => BASE64_VALUE.get(run[i + k] ?? ''))
    const n = (v[0]! << 18) | (v[1]! << 12) | ((v[2] ?? 0) << 6) | (v[3] ?? 0)
    out.push((n >> 16) & 255)
    if (v[2] !== undefined) out.push((n >> 8) & 255)
    if (v[3] !== undefined) out.push(n & 255)
  }
  return Uint8Array.from(out)
}

const isByte = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255

/** Every way a string can carry bytes that the suite knows, as lowercase hex. */
function bytesInString(text: string): string[] {
  if (text.length < 16) return []
  const out: string[] = []
  // Hex, in any case, with or without `0x`, and with anything between the digits (`11:22`, `11 22`).
  out.push(text.toLowerCase().replace(/0x/g, '').replace(/[^0-9a-f]/g, ''))
  // Base64 and base64url. The secret can start anywhere in what was encoded, so every 16 bytes
  // in a row of the decoded bytes are compared, and the run is read from each of its four offsets.
  for (const run of text.match(/[A-Za-z0-9+/_-]{20,}/g) ?? []) for (const from of [0, 1, 2, 3]) out.push(hex(unbase64(run, from)))
  // A list of decimal bytes: `17,18,19`, `[17, 18, 19]`.
  for (const run of text.match(/\d{1,3}(?:\D{1,3}\d{1,3}){15,}/g) ?? []) {
    const numbers = run.split(/\D+/).map(Number)
    if (numbers.every(isByte)) out.push(hex(Uint8Array.from(numbers)))
  }
  // One character per byte ("binary" or latin1 strings).
  let narrow = true
  for (let i = 0; i < text.length && narrow; i++) narrow = text.charCodeAt(i) <= 0xff
  if (narrow) out.push(hex(Uint8Array.from(text, (c) => c.charCodeAt(0))))
  return out
}

/** How many objects the search follows before it gives up and says so. */
const SEARCH_LIMIT = 50_000
const INSPECT = Symbol.for('nodejs.util.inspect.custom')

/**
 * Everything that can be read from `roots`, as lowercase hex: bytes (typed arrays with the whole
 * buffer behind them, buffers, arrays of numbers, large integers) and every form of bytes in a
 * string that {@link bytesInString} knows. It follows own properties under any name (symbols and
 * non-enumerable ones too), the properties and getters of the prototypes, maps, sets, and what
 * `toJSON()`, a `toString()` of its own and Node's `inspect.custom` answer. It does not call any
 * other method.
 */
function readable(roots: unknown[]): string[] {
  const seen = new Set<unknown>()
  const out: string[] = []
  const queue: unknown[] = [...roots]
  const call = (fn: () => unknown): void => {
    try { queue.push(fn()) } catch { /* A method that refuses shows nothing. */ }
  }
  for (let at = 0; at < queue.length; at++) {
    const value = queue[at]
    if (typeof value === 'string') { out.push(...bytesInString(value)); continue }
    if (typeof value === 'bigint') {
      const digits = (value < 0n ? -value : value).toString(16)
      if (digits.length >= 32) out.push(digits.length % 2 ? `0${digits}` : digits)
      continue
    }
    if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) continue
    seen.add(value)
    if (seen.size > SEARCH_LIMIT) throw new Error(`The signer leads to more than ${SEARCH_LIMIT} objects: too many to search for a secret. A signer should not hold a reference to the rest of the app.`)
    if (ArrayBuffer.isView(value)) {
      out.push(hex(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)))
      // A view shows the whole buffer behind it to whoever holds the view.
      queue.push(value.buffer)
      continue
    }
    if (value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)) { out.push(hex(new Uint8Array(value))); continue }
    if (Array.isArray(value) && value.length > 0 && value.every(isByte)) out.push(hex(Uint8Array.from(value as number[])))
    if (value instanceof Map) for (const [k, v] of value) queue.push(k, v)
    if (value instanceof Set) for (const v of value) queue.push(v)
    const own = value as { toString?: unknown; [INSPECT]?: unknown }
    try {
      const inspect = own[INSPECT]
      if (typeof inspect === 'function') call(() => (inspect as (...args: unknown[]) => unknown).call(value, 2, {}, (x: unknown) => String(x)))
      const text = own.toString
      if (typeof value === 'object' && !Array.isArray(value) && typeof text === 'function' && text !== Object.prototype.toString && text !== Error.prototype.toString) call(() => (text as () => unknown).call(value))
    } catch {
      // A getter that refuses shows nothing.
    }
    for (let o: object | null = value; o && o !== Object.prototype && o !== Function.prototype && o !== Array.prototype; o = Object.getPrototypeOf(o) as object | null) {
      for (const key of Reflect.ownKeys(o)) {
        // A property's name is readable too.
        if (typeof key === 'string') queue.push(key)
        else if (key.description) queue.push(key.description)
        const d = Object.getOwnPropertyDescriptor(o, key)
        if (!d) continue
        if ('value' in d) {
          if (key === 'toJSON' && typeof d.value === 'function') call(() => (d.value as () => unknown).call(value))
          else if (o === value || typeof d.value !== 'function') queue.push(d.value)
        } else if (d.get) {
          const get = d.get
          call(() => get.call(value))
        }
      }
    }
  }
  return out
}

/** Fails when 16 bytes in a row of any of `secrets` can be read from `roots`. */
function expectNoSecret(roots: unknown[], secrets: Uint8Array[], where: string): void {
  const all: unknown[] = [...roots]
  for (const root of roots) {
    if (root === null || typeof root !== 'object' || ArrayBuffer.isView(root)) continue
    // A bigint (the signature limit) has no JSON form of its own.
    let json: string | undefined
    try { json = JSON.stringify(root, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)) } catch { /* Not everything has a JSON form. */ }
    if (json) all.push(json, JSON.parse(json))
  }
  const found = readable(all)
  for (const secret of secrets) {
    expect(secret.length, 'a secret of at least 16 bytes').toBeGreaterThanOrEqual(16)
    const h = hex(secret)
    let readableAt = -1
    for (let i = 0; i + 16 <= secret.length && readableAt < 0; i++) {
      const window = h.slice(2 * i, 2 * i + 32)
      if (found.some((text) => text.includes(window))) readableAt = i
    }
    expect(readableAt, `16 bytes of the secret (from byte ${readableAt}) are readable from ${where}`).toBe(-1)
  }
}

/** A `Uint8Array` that holds `real`, and whose own methods all answer `shown` instead. */
function twoFaced(real: Uint8Array, shown: Uint8Array): Uint8Array {
  const array = Uint8Array.from(real)
  const answer = (): Uint8Array => Uint8Array.from(shown)
  Object.defineProperties(array, {
    [Symbol.iterator]: { value: () => answer()[Symbol.iterator]() },
    values: { value: () => answer().values() },
    slice: { value: answer },
    subarray: { value: answer },
    map: { value: answer },
    forEach: { value: (fn: (b: number, i: number) => void) => answer().forEach(fn) },
  })
  return array
}

/**
 * What every {@link PqSigner} promises:
 *
 * - it states its scheme, its pinned version and its signature limit;
 * - its public key is the same before and after every signature, and is handed out as a copy;
 * - a signature verifies under that key and under no other message, the third as well as the first,
 *   and each one is a new array;
 * - it leaves the caller's message and options as they were;
 * - it signs the bytes a `Uint8Array` holds, whatever the array's own methods answer, and refuses a
 *   message that is not a `Uint8Array`;
 * - a signature without a context is refused;
 * - no secret can be read from the object, from what it returns or from what it throws;
 * - `dispose()` ends it for good, and a call in flight gives a right signature or a refusal.
 *
 * With `vectors` it is also compared byte for byte with known answers.
 *
 * Where it looks for the secret: own properties under any name, the prototypes and their getters,
 * maps, sets, typed arrays and the whole buffer behind each, arrays of numbers, large integers,
 * `toJSON()`, `toString()`, Node's `inspect.custom`, the returned public key and signatures, and
 * the errors of refused calls. It knows bytes as hex (also `0x11`, `11:22`), base64 and base64url
 * from any offset, lists of decimal numbers and one-character-per-byte strings.
 *
 * What it cannot see, and a signer has to test itself:
 *
 * - a secret behind a closure, a module or a method the suite does not call (`exportKey()`);
 * - a secret in a form it does not know: encrypted, reversed, split in pieces under 16 bytes;
 * - whether `dispose()` wiped the key, and whether a refused request reached a backend first;
 * - the rules of a chain or a context: only the requests in `refuses` are tried;
 * - whether a signature limit is counted.
 *
 * Call it inside a test file; it registers `describe` / `it` blocks with vitest. A hash-based
 * signature can take a second, so give slow runtimes a `testTimeout`.
 */
export function describePqSigner(name: string, o: PqSignerSuiteOptions): void {
  // The signer is handed the arrays the suite was given, as they are: a signer may know an array
  // by its identity (a digest it built itself), and a copy would be another request. The suite
  // works on real copies of its own (`slice()` of a Node Buffer is a view, and a check on a view of
  // its own original proves nothing), and compares what it handed over after every call.
  const given = o.message ?? new Uint8Array(32).fill(0xab)
  const message = Uint8Array.from(given)
  const changed = (at: number): Uint8Array => {
    const other = Uint8Array.from(message)
    other[at] = other[at]! ^ 1
    return other
  }
  const more = o.moreMessages ?? [changed(0), changed(message.length - 1)]
  const make = async (): Promise<PqSigner> => o.create()

  /** One signature, and a check that the message and the options came back as they went in. */
  const signAs = async (signer: PqSigner, what: Uint8Array = given, options: PqSignOptions = o.signOptions): Promise<Uint8Array> => {
    const before = hex(Uint8Array.from(what))
    const handed = { ...options }
    const text = JSON.stringify(handed)
    try {
      return await signer.sign(what, handed)
    } finally {
      expect(hex(Uint8Array.from(what)), 'signing must not change the message').toBe(before)
      expect(JSON.stringify(handed), 'signing must not change the options').toBe(text)
    }
  }

  /** Fails unless `call` is refused with a `SignerError`, and says which call it was. */
  const expectRefused = async (call: Promise<unknown>, what: string): Promise<void> => {
    const outcome = await call.then((): unknown => 'it answered', (e: unknown): unknown => e)
    expect(isSignerError(outcome), `${what}: expected a SignerError, and ${outcome === 'it answered' ? 'the call was answered' : `got ${String(outcome)}`}`).toBe(true)
  }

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
        const signature = await signAs(signer)
        expect(signature).toBeInstanceOf(Uint8Array)
        if (o.expected?.signatureBytes !== undefined) expect(signature.length).toBe(o.expected.signatureBytes)
        expect(o.verify(publicKey, message, signature)).toBe(true)

        expect(o.verify(publicKey, changed(0), signature)).toBe(false)
        const otherKey = Uint8Array.from(publicKey)
        otherKey[otherKey.length - 1] = otherKey[otherKey.length - 1]! ^ 1
        expect(o.verify(otherKey, message, signature)).toBe(false)
        for (const at of [0, signature.length >> 1, signature.length - 1]) {
          const bad = Uint8Array.from(signature)
          bad[at] = bad[at]! ^ 1
          expect(o.verify(publicKey, message, bad), `signature byte ${at}`).toBe(false)
        }

        if (o.deterministic || o.vectors?.length) expect(hex(await signAs(signer))).toBe(hex(signature))
      } finally { signer.dispose() }
    })

    it('keeps one key over several signatures, and each signature is a new array', async () => {
      const signer = await make()
      try {
        const publicKey = hex(await signer.getPublicKey())
        const key = (): Uint8Array => Uint8Array.from(publicKey.match(/../g)!, (b) => parseInt(b, 16))
        const first = await signAs(signer)
        const firstText = hex(first)
        expect(o.verify(key(), message, first), 'the first signature').toBe(true)
        expect(hex(await signer.getPublicKey()), 'the public key after one signature').toBe(publicKey)
        // What the caller does with a signature it was given must not reach the next one.
        first.fill(0xff)

        for (const [i, other] of more.entries()) {
          const signature = await signAs(signer, other)
          expect(o.verify(key(), Uint8Array.from(other), signature), `signature ${i + 2}, of another message`).toBe(true)
          expect(o.verify(key(), message, signature), `signature ${i + 2} is not a signature of the first message`).toBe(false)
          expect(hex(await signer.getPublicKey()), `the public key after ${i + 2} signatures`).toBe(publicKey)
        }

        const again = await signAs(signer)
        expect(again, 'a signature is a new array every time').not.toBe(first)
        expect(again.buffer, 'a signature has its own buffer every time').not.toBe(first.buffer)
        expect(o.verify(key(), message, again), 'the first message again, after the others').toBe(true)
        if (o.deterministic || o.vectors?.length) expect(hex(again), 'the same message gives the same signature').toBe(firstText)
        expect(hex(await signer.getPublicKey()), 'the public key at the end').toBe(publicKey)
      } finally { signer.dispose() }
    })

    it('refuses a signature without a context', async () => {
      const signer = await make()
      try {
        const { context: _context, ...withoutContext } = o.signOptions
        await expectRefused(signAs(signer, given, { ...o.signOptions, context: '' }), 'an empty context')
        await expectRefused(signAs(signer, given, withoutContext as never), 'options without a context')
        await expectRefused(signAs(signer, given, { ...o.signOptions, context: 7 } as never), 'a context that is not a string')
        await expectRefused(signer.sign(given, undefined as never), 'no options at all')
      } finally { signer.dispose() }
    })

    it('refuses a message that is not a Uint8Array', async () => {
      const signer = await make()
      try {
        const notBytes: Array<[string, unknown]> = [
          ['an array of numbers', Array.from(message)],
          ['a hex string', `0x${hex(message)}`],
          ['an ArrayBuffer', Uint8Array.from(message).buffer],
          ['a Uint16Array', new Uint16Array(message.length)],
          ['a DataView', new DataView(Uint8Array.from(message).buffer)],
          ['an object with a length', { length: message.length, 0: 1 }],
          ['null', null],
          ['undefined', undefined],
        ]
        for (const [what, value] of notBytes) {
          await expectRefused(signer.sign(value as never, { ...o.signOptions }), what)
        }
      } finally { signer.dispose() }
    })

    // A Uint8Array's methods are properties, and whoever made the array can replace them. A signer
    // that copies a message with `Uint8Array.from`, a spread or `slice()` signs what those answer,
    // while every check before it looked at the bytes the array holds.
    it('signs the bytes the array holds, whatever its own methods answer', async () => {
      const signer = await make()
      try {
        const publicKey = Uint8Array.from(await signer.getPublicKey())
        const shown = Uint8Array.from(more[0]!)
        let signature: Uint8Array | undefined
        try {
          signature = await signer.sign(twoFaced(message, shown), { ...o.signOptions })
        } catch (e) {
          // Refusing such an array is as good as reading it right.
          expect(e).toSatisfy(isSignerError)
        }
        if (signature) {
          expect(o.verify(publicKey, shown, signature), 'it signed what the methods answered, not what the array holds').toBe(false)
          expect(o.verify(publicKey, message, signature)).toBe(true)
        }
      } finally { signer.dispose() }
    })

    it('leanSPHINCS signs exactly 32 bytes', async ({ skip }) => {
      const signer = await make()
      try {
        if (signer.algorithm !== 'lean-sphincs') return skip()
        for (const length of [0, 31, 33, 64]) {
          await expectRefused(signer.sign(new Uint8Array(length), { ...o.signOptions }), `a message of ${length} bytes`)
        }
      } finally { signer.dispose() }
    })

    for (const refusal of o.refuses ?? []) {
      it(`refuses: ${refusal.name}`, async () => {
        const signer = await make()
        try {
          await expectRefused(signAs(signer, refusal.message, refusal.options), refusal.name)
        } finally { signer.dispose() }
      })
    }

    for (const vector of o.vectors ?? []) {
      it(`known answer: ${vector.name}`, async () => {
        const signer = await make()
        try {
          const signature = await signAs(signer, vector.message, vector.options ?? o.signOptions)
          expect(hex(signature)).toBe(hex(vector.signature))
          expect(o.verify(await signer.getPublicKey(), Uint8Array.from(vector.message), signature)).toBe(true)
        } finally { signer.dispose() }
      })
    }

    it('shows no secret: not in the object, not in what it returns, not in what it throws', async ({ skip }) => {
      if (!o.secrets?.length) return skip()
      const secrets = o.secrets
      const signer = await make()
      const thrown: unknown[] = []
      const refused = async (call: () => Promise<unknown>): Promise<void> => {
        try { await call() } catch (e) { thrown.push(e) }
      }
      try {
        expectNoSecret([signer], secrets, 'the signer before it signs')
        expectNoSecret([await signer.getPublicKey()], secrets, 'the public key it returns, or the buffer behind it')
        expectNoSecret([await signAs(signer)], secrets, 'the signature it returns, or the buffer behind it')
        expectNoSecret([signer], secrets, 'the signer after it signed')
        await refused(() => signer.sign(given, { ...o.signOptions, context: '' }))
        await refused(() => signer.sign(new Uint8Array(message.length + 1), { ...o.signOptions }))
        await refused(() => signer.sign(Array.from(message) as never, { ...o.signOptions }))
        for (const refusal of o.refuses ?? []) await refused(() => signer.sign(refusal.message, { ...refusal.options }))
        expectNoSecret([signer], secrets, 'the signer after it refused')
      } finally { signer.dispose() }
      await refused(() => signer.sign(given, { ...o.signOptions }))
      await refused(() => signer.getPublicKey())
      expectNoSecret(thrown, secrets, 'an error it throws')
      expectNoSecret([signer], secrets, 'the signer after dispose()')
    })

    it('a call in flight when dispose() is called gives a right signature or a refusal', async () => {
      const signer = await make()
      const publicKey = Uint8Array.from(await signer.getPublicKey())
      const inFlight = signer.sign(given, { ...o.signOptions })
      signer.dispose()
      let signature: Uint8Array | undefined
      try {
        signature = await inFlight
      } catch (e) {
        expect(e).toSatisfy(isSignerError)
      }
      if (signature) expect(o.verify(publicKey, message, signature), 'a signature released after dispose() must still be a right one').toBe(true)
    })

    it('dispose() is idempotent and ends the signer', async () => {
      const unused = await make()
      unused.dispose()
      unused.dispose()
      // More than once: a signer that refuses the first call after dispose() and answers the next has not ended.
      for (const attempt of [1, 2, 3]) {
        await expectRefused(unused.sign(given, { ...o.signOptions }), `sign after dispose(), attempt ${attempt}`)
        await expectRefused(unused.getPublicKey(), `getPublicKey after dispose(), attempt ${attempt}`)
      }

      // And one that has signed ends the same way.
      const used = await make()
      await signAs(used)
      used.dispose()
      used.dispose()
      for (const attempt of [1, 2]) {
        await expectRefused(used.sign(given, { ...o.signOptions }), `sign after a signature and dispose(), attempt ${attempt}`)
        await expectRefused(used.getPublicKey(), `getPublicKey after a signature and dispose(), attempt ${attempt}`)
      }
    })
  })
}
