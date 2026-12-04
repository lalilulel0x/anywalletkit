import { readFileSync } from 'node:fs'
import { describePqSigner, type PqSignerRefusal } from '@anywalletkit/conformance'
import { LEAN_SPHINCS, LEAN_SPHINCS_VERSION, LeanSphincsSigner, externalLeanSphincsSigner, leanSphincsKeygen, leanSphincsSign, leanSphincsVerify, pqDigest } from '../src/index.js'

// Both signers of this package against the suite every PqSigner runs, with the known answers of
// the Lean 4 reference (ethereum/EthLib) as its vectors.
const reference = JSON.parse(readFileSync(new URL('../vectors/lean-sphincs.json', import.meta.url), 'utf8')) as {
  keygen: Array<{ name: string; seed: string; publicKey: string }>
  sign: Array<{ name: string; seed: string; message: string; signature: string }>
}
const bytes = (hex: string) => Uint8Array.from(hex.replace(/^0x/, '').match(/../g)!.map((b) => parseInt(b, 16)))

const known = reference.keygen[0]!
const secretSeed = bytes(known.seed)
const publicKey = bytes(known.publicKey)
const frame = { context: 'evm-frame', chain: 'eip155:11155111' }
const vectors = reference.sign.filter((v) => v.seed === known.seed).map((v) => ({ name: v.name, message: bytes(v.message), signature: bytes(v.signature) }))
const txHash = new Uint8Array(32).fill(0xab)

const refuses: PqSignerRefusal[] = [
  { name: 'a mainnet', message: txHash, options: { context: 'evm-frame', chain: 'eip155:1' } },
  { name: 'a network this package does not list', message: txHash, options: { context: 'evm-frame', chain: 'eip155:999999' } },
  { name: 'a transaction hash that does not say its chain', message: txHash, options: { context: 'evm-frame' } },
  { name: "a 'vault' signature over bytes pqDigest did not build", message: txHash, options: { context: 'vault' } },
  { name: 'a digest for a mainnet', message: pqDigest({ domain: 'vault', chain: 'tron:0x2b6653dc', account: 'TXYZ', nonce: 0n, payload: Uint8Array.of(1) }), options: { context: 'vault' } },
  { name: 'a digest stated for another chain than it names', message: pqDigest({ domain: 'vault', chain: 'tron:nile', account: 'TXYZ', nonce: 0n, payload: Uint8Array.of(1) }), options: { context: 'vault', chain: 'near:testnet' } },
]
const expected = { algorithm: 'lean-sphincs', version: LEAN_SPHINCS_VERSION, lifetime: LEAN_SPHINCS.lifetime, publicKey, signatureBytes: LEAN_SPHINCS.signatureBytes } as const

describePqSigner('LeanSphincsSigner', {
  create: () => LeanSphincsSigner.fromSecretSeed(secretSeed.slice()),
  verify: leanSphincsVerify,
  signOptions: frame,
  expected: { ...expected, kind: 'seed' },
  deterministic: true,
  vectors,
  refuses,
  secrets: [secretSeed],
})

describePqSigner('externalLeanSphincsSigner', {
  // Stands in for a native module or an HSM: it holds the seed and signs with this package's own code.
  create: () => {
    const held = secretSeed.slice()
    const { topTree } = leanSphincsKeygen(held)
    return externalLeanSphincsSigner({ publicKey, sign: async (message) => leanSphincsSign(held, message, topTree), dispose: () => void held.fill(0) })
  },
  verify: leanSphincsVerify,
  signOptions: frame,
  expected: { ...expected, kind: 'external' },
  deterministic: true,
  vectors,
  refuses,
  secrets: [secretSeed],
})
