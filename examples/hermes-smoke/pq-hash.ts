/**
 * @anywalletkit/pq-hash in the Hermes VM: leanSPHINCS VERIFICATION against the EthLib vectors, the
 * digest helper and the seed derivation. Signing is not run here: it takes tens of seconds on Hermes
 * (RFC 0001, section 5.5), which is why phones sign through a native module and verify in TypeScript.
 * The verification time is printed: it is what every signature on a phone pays before release.
 */
import { LEAN_SPHINCS, PQ_TESTNET_ONLY, derivePqSecretSeed, isPqChainAllowed, leanSphincsVerify, pqDigest } from '@anywalletkit/pq-hash'
import vectors from '../../packages/pq-hash/vectors/lean-sphincs.json'

type Check = (what: string, ok: boolean, detail?: string) => void
const bytes = (hex: string) => Uint8Array.from(hex.replace(/^0x/, '').match(/../g)!.map((b) => parseInt(b, 16)))
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
// Public keys of the three signing vectors (their seeds are the key-generation vectors' seeds or zero).
const PUBLIC_KEYS: Record<string, string> = Object.fromEntries(vectors.keygen.map((k) => [k.seed, k.publicKey]))

export function smokePqHash(check: Check, note: (line: string) => void): void {
  let verified = 0
  let ms = 0
  for (const v of vectors.sign) {
    const publicKey = PUBLIC_KEYS[v.seed]
    if (!publicKey) continue
    const stats = { permutations: 0 }
    const t = Date.now()
    const ok = leanSphincsVerify(bytes(publicKey), bytes(v.message), bytes(v.signature), stats)
    ms += Date.now() - t
    verified++
    check(`pq-hash: leanSPHINCS verifies ${v.name}`, ok && stats.permutations === LEAN_SPHINCS.verifyPermutations, `${stats.permutations} permutations`)
    const bad = bytes(v.signature)
    bad[100] = bad[100]! ^ 1
    check(`pq-hash: leanSPHINCS refuses a flipped bit (${v.name})`, !leanSphincsVerify(bytes(publicKey), bytes(v.message), bad))
  }
  check('pq-hash: at least two vectors verified', verified >= 2, String(verified))
  const seed = bytes('5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4')
  check('pq-hash: ERC-8499 derivation from the BIP-39 seed, EVM family', hex(derivePqSecretSeed(seed, 'lean-sphincs', 0, 'evm')) === 'e712ca37522c86b99bab4bbfda2851d9443c786eab25b460bde31ec45239752d')
  check('pq-hash: ERC-8499 derivation from the BIP-39 seed, Tron family', hex(derivePqSecretSeed(seed, 'lean-sphincs', 0, 'tron')) === 'fc3b9d937470d9e83ec4941e4515a8431330eb3d6d06fbf23bb9fde95bd4c7f0')
  check('pq-hash: locked to testnets', PQ_TESTNET_ONLY && isPqChainAllowed('eip155:11155111') && !isPqChainAllowed('eip155:1'))
  const digest = pqDigest({ domain: 'vault', chain: 'eip155:1', account: '0x000000000000000000000000000000000000dEaD', nonce: 7n, payload: Uint8Array.of(1, 2, 3) })
  check('pq-hash: vault digest is 32 bytes', digest.length === 32)
  note(`[pq-hash] leanSPHINCS verify: ${Math.round(ms / verified)} ms per signature`)
}
