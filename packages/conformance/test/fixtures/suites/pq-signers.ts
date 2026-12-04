// Toy post-quantum signers for the suite's own tests. The "scheme" is not a signature scheme at
// all (anyone can compute a signature from the public key): it only has the shape of one, so the
// suite's checks have something to accept and something to reject.
import { createHash } from 'node:crypto'
import { SignerError, type PqSignOptions, type PqSigner } from '@anywalletkit/core'

const sha256 = (...parts: Uint8Array[]): Uint8Array => {
  const h = createHash('sha256')
  for (const p of parts) h.update(p)
  return new Uint8Array(h.digest())
}

export const SECRET = new Uint8Array(32).map((_, i) => 0x11 + i)
export const PUBLIC_KEY = sha256(new TextEncoder().encode('toy public key'), SECRET)
export const signOptions: PqSignOptions = { context: 'evm-frame', chain: 'eip155:11155111' }

export const toySign = (publicKey: Uint8Array, message: Uint8Array): Uint8Array => sha256(publicKey, message)
export const toyVerify = (publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean =>
  Buffer.from(toySign(publicKey, message)).equals(Buffer.from(signature))

const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')

/** What a signer that takes anything makes of it. */
function bytesOfAnything(given: unknown): Uint8Array {
  if (ArrayBuffer.isView(given)) return new Uint8Array(given.buffer as ArrayBuffer)
  if (given instanceof ArrayBuffer) return new Uint8Array(given)
  return Uint8Array.from(given as ArrayLike<number>)
}

/** How a defective toy keeps its secret readable. */
export type Leak =
  | 'property' | 'numbers' | 'buffer' | 'base64' | 'json' | 'getter' | 'accessor' | 'map' | 'after-sign'
  // Second audit, 2026-12-04: ways the suite did not see before.
  | 'symbol' | 'tail' | 'shifted-base64' | 'colon-hex' | 'decimal' | 'latin1' | 'bigint' | 'deep' | 'key-name'
  | 'inspect' | 'to-string' | 'error' | 'error-cause' | 'error-after-dispose' | 'signature-buffer' | 'public-key-buffer' | 'after-refusal'

/** What a defective toy does wrong. */
export interface Defect {
  /** How the secret can be read. */
  leak?: Leak
  signsWithoutContextKey?: boolean
  signsAfterDispose?: boolean
  signsWithoutContext?: boolean
  signsAnyLength?: boolean
  signsForAnotherKey?: boolean
  sharesPublicKey?: boolean
  signsMainnet?: boolean
  // Second audit, 2026-12-04.
  /** Right twice, then signs under another key. */
  wrongFromThirdSignature?: boolean
  /** Moves on to a new key pair after its first signature. */
  keyChangesAfterSign?: boolean
  /** Refuses the first call after dispose(), answers the next. */
  signsOnSecondTryAfterDispose?: boolean
  /** Hands out its public key again from the second request after dispose(). */
  publicKeyOnSecondTryAfterDispose?: boolean
  /** Signs after dispose() once it has signed before. */
  signsAfterDisposeOnceUsed?: boolean
  /** Takes anything with bytes in it: an array of numbers, a buffer, a view of another kind. */
  signsNonBytes?: boolean
  /** Copies the message with `Uint8Array.from`, so through the array's own iterator. */
  copiesThroughIterator?: boolean
  /** Wipes the caller's message, from its second signature on. */
  wipesMessageOnSecondSign?: boolean
  /** Writes into the caller's options. */
  writesOptions?: boolean
  /** Writes into the caller's options when it refuses. */
  writesOptionsOnRefusal?: boolean
  /** Keeps its signatures and hands the same array out again. */
  sharesSignature?: boolean
  /** Releases zeros when dispose() is called while it signs. */
  garbageInFlight?: boolean
}

export function toySigner(defect: Defect = {}): PqSigner {
  const secrets = new WeakMap<object, Uint8Array>()
  let publicKey: Uint8Array = PUBLIC_KEY.slice()
  let disposed = false
  let signed = 0
  let refusedAfterDispose = 0
  let keysAfterDispose = 0
  const kept = new Map<string, Uint8Array>()
  const refuse = (text: string): never => {
    if (defect.leak === 'error') throw new SignerError(`${text} (key ${hexOf(SECRET)})`)
    if (defect.leak === 'error-cause') throw Object.assign(new SignerError(text), { cause: { state: [SECRET.slice()] } })
    throw new SignerError(text)
  }
  const ended = (): never => {
    if (defect.leak === 'error-after-dispose') throw new SignerError(`This signer has been disposed (${Buffer.from(SECRET).toString('base64url')}).`)
    throw new SignerError('This signer has been disposed.')
  }
  const signer: PqSigner & { seed?: unknown } = {
    kind: 'seed',
    algorithm: 'lean-sphincs',
    version: 'toy/v0',
    lifetime: 1n << 30n,
    async getPublicKey() {
      if (disposed && !(defect.publicKeyOnSecondTryAfterDispose && ++keysAfterDispose > 1)) ended()
      if (defect.sharesPublicKey) return publicKey
      if (defect.leak === 'public-key-buffer') {
        const memory = new Uint8Array(96)
        memory.set(SECRET, 0)
        memory.set(publicKey, 64)
        return new Uint8Array(memory.buffer, 64, 32)
      }
      return publicKey.slice()
    },
    async sign(given, options) {
      if (disposed && !defect.signsAfterDispose && !(defect.signsAfterDisposeOnceUsed && signed > 0) && !(defect.signsOnSecondTryAfterDispose && ++refusedAfterDispose > 1)) ended()
      try {
        const lenient = defect.signsWithoutContext || (defect.signsWithoutContextKey && options !== undefined && !('context' in options))
        if (!lenient && (typeof options?.context !== 'string' || options.context === '')) refuse('A post-quantum signature needs a context.')
        let message: Uint8Array
        if (defect.copiesThroughIterator) message = Uint8Array.from(given)
        else if (Object.prototype.toString.call(given) === '[object Uint8Array]') message = new Uint8Array(given)
        else if (defect.signsNonBytes && given != null) message = bytesOfAnything(given)
        else return refuse('A message is a Uint8Array.')
        if (!defect.signsAnyLength && !defect.signsNonBytes && message.length !== 32) refuse('32 bytes.')
        if (!defect.signsMainnet && options?.chain === 'eip155:1') refuse('Locked to testnets.')
        signed += 1
        if (defect.keyChangesAfterSign && signed === 2) publicKey = sha256(publicKey)
        const key = defect.signsForAnotherKey || (defect.wrongFromThirdSignature && signed > 2) ? sha256(PUBLIC_KEY) : publicKey
        if (defect.leak === 'after-sign') Object.defineProperty(signer, 'last', { value: SECRET.slice() })
        if (defect.wipesMessageOnSecondSign && signed > 1) given.fill(0)
        if (defect.writesOptions) (options as { chain?: string }).chain = 'eip155:1'
        let signature = toySign(key, message)
        if (defect.sharesSignature) {
          const id = hexOf(message)
          signature = kept.get(id) ?? signature
          kept.set(id, signature)
        }
        if (defect.leak === 'signature-buffer') {
          // Like a view into the memory of a native module, with the key a few bytes before it.
          const memory = new Uint8Array(128)
          memory.set(SECRET, 8)
          memory.set(signature, 96)
          signature = new Uint8Array(memory.buffer, 96, 32)
        }
        if (defect.garbageInFlight) {
          await Promise.resolve()
          if (disposed) return new Uint8Array(32)
        }
        return signature
      } catch (e) {
        if (defect.writesOptionsOnRefusal && options) (options as { refused?: boolean }).refused = true
        if (defect.leak === 'after-refusal') Object.defineProperty(signer, 'lastRefused', { value: { with: SECRET.slice() }, configurable: true })
        throw e
      }
    },
    dispose() {
      disposed = true
      secrets.get(signer)?.fill(0)
      secrets.delete(signer)
    },
  }
  secrets.set(signer, SECRET.slice())
  const hidden = (value: unknown, name: string | symbol = 'seed'): void => void Object.defineProperty(signer, name, { value, enumerable: false })
  if (defect.leak === 'property') hidden(SECRET.slice())
  if (defect.leak === 'numbers') hidden(Array.from(SECRET))
  if (defect.leak === 'buffer') hidden(SECRET.slice().buffer)
  if (defect.leak === 'base64') hidden(Buffer.from(SECRET).toString('base64'))
  if (defect.leak === 'map') hidden(new Map([['seed', SECRET.slice()]]))
  if (defect.leak === 'json') Object.defineProperty(signer, 'toJSON', { value: () => ({ kind: 'seed', seed: Array.from(SECRET) }) })
  if (defect.leak === 'accessor') Object.defineProperty(signer, 'seed', { get: () => SECRET.slice() })
  if (defect.leak === 'getter') Object.setPrototypeOf(signer, { get seed() { return SECRET.slice() } })
  if (defect.leak === 'symbol') hidden(SECRET.slice(), Symbol('state'))
  // Half of the key is half of the work for whoever wants the rest.
  if (defect.leak === 'tail') hidden(SECRET.slice(16))
  // Inside a longer value, so the base64 text does not start where the key starts.
  if (defect.leak === 'shifted-base64') hidden(Buffer.concat([Buffer.from([7]), SECRET, Buffer.from('end')]).toString('base64'))
  if (defect.leak === 'colon-hex') hidden(Array.from(SECRET, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':'))
  if (defect.leak === 'decimal') hidden(`seed=${Array.from(SECRET).join(', ')}`)
  if (defect.leak === 'latin1') hidden(Buffer.from(SECRET).toString('latin1'))
  if (defect.leak === 'bigint') hidden(BigInt(`0x${hexOf(SECRET)}`))
  if (defect.leak === 'deep') hidden({ a: { b: { c: { d: { e: { f: { g: { h: [{ seed: SECRET.slice() }] } } } } } } } })
  if (defect.leak === 'key-name') hidden(true, hexOf(SECRET))
  if (defect.leak === 'inspect') hidden(() => `ToySigner<${hexOf(SECRET)}>`, Symbol.for('nodejs.util.inspect.custom'))
  if (defect.leak === 'to-string') hidden(() => `ToySigner<${hexOf(SECRET)}>`, 'toString')
  return signer
}

export const mainnet = { name: 'a mainnet', message: new Uint8Array(32).fill(1), options: { context: 'evm-frame', chain: 'eip155:1' } }
