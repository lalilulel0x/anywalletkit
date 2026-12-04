import { describePqSigner } from '../../../src/index.js'
import { PUBLIC_KEY, SECRET, mainnet, signOptions, toySign, toySigner, toyVerify } from './pq-signers.js'

describePqSigner('PqSignerSignsAfterDispose', {
  create: () => toySigner({ signsAfterDispose: true }),
  verify: toyVerify,
  signOptions,
  expected: { kind: 'seed', algorithm: 'lean-sphincs', version: 'toy/v0', lifetime: 1n << 30n, publicKey: PUBLIC_KEY, signatureBytes: 32 },
  deterministic: true,
  vectors: [{ name: 'zero message', message: new Uint8Array(32), signature: toySign(PUBLIC_KEY, new Uint8Array(32)) }],
  refuses: [mainnet],
  secrets: [SECRET],
})
