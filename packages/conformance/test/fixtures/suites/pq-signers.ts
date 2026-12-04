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

/** What a defective toy does wrong. */
export interface Defect {
  /** How the secret can be read from the object. */
  leak?: 'property' | 'numbers' | 'buffer' | 'base64' | 'json' | 'getter' | 'accessor' | 'map' | 'after-sign'
  signsWithoutContextKey?: boolean
  signsAfterDispose?: boolean
  signsWithoutContext?: boolean
  signsAnyLength?: boolean
  signsForAnotherKey?: boolean
  sharesPublicKey?: boolean
  signsMainnet?: boolean
}

export function toySigner(defect: Defect = {}): PqSigner {
  const secrets = new WeakMap<object, Uint8Array>()
  const publicKey = PUBLIC_KEY.slice()
  let disposed = false
  const signer: PqSigner & { seed?: Uint8Array } = {
    kind: 'seed',
    algorithm: 'lean-sphincs',
    version: 'toy/v0',
    lifetime: 1n << 30n,
    async getPublicKey() {
      if (disposed) throw new SignerError('This signer has been disposed.')
      return defect.sharesPublicKey ? publicKey : publicKey.slice()
    },
    async sign(message, options) {
      if (disposed && !defect.signsAfterDispose) throw new SignerError('This signer has been disposed.')
      const lenient = defect.signsWithoutContext || (defect.signsWithoutContextKey && options !== undefined && !('context' in options))
      if (!lenient && (typeof options?.context !== 'string' || options.context === '')) throw new SignerError('A post-quantum signature needs a context.')
      if (!defect.signsAnyLength && message.length !== 32) throw new SignerError('32 bytes.')
      if (!defect.signsMainnet && options?.chain === 'eip155:1') throw new SignerError('Locked to testnets.')
      const key = defect.signsForAnotherKey ? sha256(publicKey) : publicKey
      if (defect.leak === 'after-sign') Object.defineProperty(signer, 'last', { value: SECRET.slice() })
      return toySign(key, message)
    },
    dispose() {
      disposed = true
      secrets.get(signer)?.fill(0)
      secrets.delete(signer)
    },
  }
  secrets.set(signer, SECRET.slice())
  const hidden = (value: unknown): void => void Object.defineProperty(signer, 'seed', { value, enumerable: false })
  if (defect.leak === 'property') hidden(SECRET.slice())
  if (defect.leak === 'numbers') hidden(Array.from(SECRET))
  if (defect.leak === 'buffer') hidden(SECRET.slice().buffer)
  if (defect.leak === 'base64') hidden(Buffer.from(SECRET).toString('base64'))
  if (defect.leak === 'map') hidden(new Map([['seed', SECRET.slice()]]))
  if (defect.leak === 'json') Object.defineProperty(signer, 'toJSON', { value: () => ({ kind: 'seed', seed: Array.from(SECRET) }) })
  if (defect.leak === 'accessor') Object.defineProperty(signer, 'seed', { get: () => SECRET.slice() })
  if (defect.leak === 'getter') Object.setPrototypeOf(signer, { get seed() { return SECRET.slice() } })
  return signer
}

export const mainnet = { name: 'a mainnet', message: new Uint8Array(32).fill(1), options: { context: 'evm-frame', chain: 'eip155:1' } }
