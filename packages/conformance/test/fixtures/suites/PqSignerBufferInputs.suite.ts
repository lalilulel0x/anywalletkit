import { describePqSigner } from '../../../src/index.js'
import { PUBLIC_KEY, signOptions, toySigner } from './pq-signers.js'

// A verifier that looks at four bytes of the signature and at nothing else must fail the suite,
// also when the suite is handed Node Buffers, whose `slice()` is a view.
describePqSigner('PqSignerBufferInputs', {
  create: () => toySigner(),
  verify: (_publicKey, _message, signature) => signature.length === 32 && signature[8] !== undefined,
  signOptions,
  message: Buffer.alloc(32, 0xab),
  expected: { publicKey: Buffer.from(PUBLIC_KEY) },
})
