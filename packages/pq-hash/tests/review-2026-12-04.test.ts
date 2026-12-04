// Review of 2026-12-04, second round (pull request 82). The maintainers chose one leanSPHINCS key type string per
// chain family, and left two notes: `fromSecretSeed` kept the caller's array (fixed; see signer.test.ts), and in the
// EVM contexts the signer signs any 32 bytes for a chain the caller states (open until Step 2; pinned at the end).
// Everything here follows from the first: a key belongs to one family, a signer signs for no other, and a
// commitment covers one.
import { describe, expect, it } from 'vitest'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { SignerError } from '@anywalletkit/core'
import {
  LEAN_SPHINCS,
  LeanSphincsSigner,
  PQ_CHAIN_FAMILIES,
  PQ_TESTNET_CHAINS,
  canonicalAccount,
  commitBindings,
  derivePqSecretSeed,
  externalLeanSphincsSigner,
  leanSphincsKeyType,
  leanSphincsSign,
  leanSphincsVerify,
  pqDigest,
  pqFamilyOf,
  verifyBinding,
  type PqBinding,
  type PqChainFamily,
} from '../src/index.js'

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)))
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
// BIP-39 seed of "abandon … about" with an empty passphrase.
const SEED = bytes('5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4')
const SEPOLIA = 'eip155:11155111'
const hash = new Uint8Array(32).fill(0x5a)
const VERSION = 'lean-sphincs/v0+c4474ed'
/** An account name each family's digest accepts. */
const ACCOUNT: Record<PqChainFamily, string> = {
  evm: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
  solana: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
  ton: '0:83dfd552e63729b472fcbcc8c45ebcc6691702558b68ec7527e1ba403a0f31a8',
  tron: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL',
  btc: 'tb1qcr8te4kr609gcawutmrza0j4xv80jy8zmfp6l0',
  near: 'alice.testnet',
  zcash: 'tmEZhbWHTpdKMw5it8YDspUXSMGQyFwovpU',
}
const testnetsOf = (family: PqChainFamily) => PQ_TESTNET_CHAINS.filter((chain) => pqFamilyOf(chain) === family)
const message = (chain: string) => pqDigest({ domain: 'pq-message', chain, account: ACCOUNT[pqFamilyOf(chain)!], nonce: 1n, payload: Uint8Array.of(7) })
/** Keccak-256 of the parts, written here from the documented layouts and not taken from the package. */
const keccak = (...parts: Array<Uint8Array | string>) => {
  const h = keccak_256.create()
  for (const part of parts) h.update(typeof part === 'string' ? new TextEncoder().encode(part) : part)
  return h.digest()
}
const word = (n: bigint) => bytes(n.toString(16).padStart(64, '0'))

describe('one leanSPHINCS key per chain family', () => {
  const signers = Object.fromEntries(PQ_CHAIN_FAMILIES.map((family) => [family, LeanSphincsSigner.fromSeed(SEED, family)])) as Record<PqChainFamily, LeanSphincsSigner>

  it('gives an account seven different keys, and every (family, account) pair its own seed', () => {
    expect(new Set(PQ_CHAIN_FAMILIES.map((family) => hex(signers[family].publicKey))).size).toBe(7)
    const seeds = PQ_CHAIN_FAMILIES.flatMap((family) => [0, 1, 2, 2 ** 32 - 1].map((account) => hex(derivePqSecretSeed(SEED, 'lean-sphincs', account, family))))
    expect(new Set(seeds).size).toBe(28)
    for (const family of PQ_CHAIN_FAMILIES) {
      expect([signers[family].family, signers[family].keyType]).toEqual([family, leanSphincsKeyType(family)])
      expect(JSON.parse(JSON.stringify(signers[family])).family).toBe(family)
    }
    // No key type is the start of another: `…/ton` and `…/tron` are different strings of different lengths, and
    // ERC-8499 puts the length in front of the string.
    const types = PQ_CHAIN_FAMILIES.map(leanSphincsKeyType)
    for (const a of types) for (const b of types) if (a !== b) expect(b.startsWith(`${a}/`) || a === b.slice(0, a.length)).toBe(false)
  })

  it('a signer signs for every testnet of its own family', async () => {
    for (const family of PQ_CHAIN_FAMILIES) {
      const chains = testnetsOf(family)
      expect(chains.length, family).toBeGreaterThan(0)
      // One real signature per family; the checks before it are the same for the family's other testnets.
      const digest = message(chains[0]!)
      const signature = await signers[family].sign(digest, { context: 'pq-message' })
      expect(leanSphincsVerify(signers[family].publicKey, digest, signature), family).toBe(true)
      // And it verifies under no other family's key.
      for (const other of PQ_CHAIN_FAMILIES) if (other !== family) expect(leanSphincsVerify(signers[other].publicKey, digest, signature), `${family} under ${other}`).toBe(false)
    }
  })

  it('and for no testnet of another family: 78 refusals, nothing signed', async () => {
    let refused = 0
    for (const family of PQ_CHAIN_FAMILIES) {
      for (const chain of PQ_TESTNET_CHAINS) {
        if (pqFamilyOf(chain) === family) continue
        await expect(signers[family].sign(message(chain), { context: 'pq-message' }), `${family} for ${chain}`).rejects.toThrow(/Each chain family has its own key/)
        refused++
      }
    }
    expect(refused).toBe(7 * PQ_TESTNET_CHAINS.length - PQ_TESTNET_CHAINS.length)
    // The refusal says both families.
    await expect(signers.evm.sign(message('tron:nile'), { context: 'pq-message' })).rejects.toThrow("This is the leanSPHINCS key of the 'evm' family; 'tron:nile' belongs to 'tron'.")
  })

  it('a context exists only in the families that have it', async () => {
    const vaults: PqChainFamily[] = ['tron', 'solana', 'ton', 'near']
    for (const family of PQ_CHAIN_FAMILIES) {
      const chain = testnetsOf(family)[0]!
      // Ethereum's transaction contexts: the EVM key only. Refused before the chain is even read.
      for (const context of ['evm-frame', 'evm-userop']) {
        const asked = signers[family].sign(hash, { context, chain })
        if (family === 'evm') expect((await asked).length).toBe(LEAN_SPHINCS.signatureBytes)
        else await expect(asked, `${family} ${context}`).rejects.toThrow(`The '${context}' context exists in the chain families evm; this is the key of '${family}'.`)
      }
      // A lean vault: the chains that get one. The EVM networks have the standard account, Bitcoin and Zcash no contracts.
      const vault = pqDigest({ domain: 'vault', chain, account: ACCOUNT[family], nonce: 0n, payload: Uint8Array.of(1) })
      const asked = signers[family].sign(vault, { context: 'vault' })
      if (vaults.includes(family)) expect(leanSphincsVerify(signers[family].publicKey, vault, await asked), family).toBe(true)
      else await expect(asked, `${family} vault`).rejects.toThrow(/context exists in the chain families tron, solana, ton, near/)
    }
  })

  it('a signer is made for a family the SDK has, and for nothing else', () => {
    for (const family of ['EVM', 'eip155', 'bitcoin', '', 'evm ', '__proto__', 'constructor', undefined, null, 0, ['evm']]) {
      expect(() => LeanSphincsSigner.fromSeed(SEED, family as never), String(family)).toThrow(SignerError)
      expect(() => LeanSphincsSigner.fromSecretSeed(new Uint8Array(32).fill(1), family as never), String(family)).toThrow(SignerError)
      expect(() => externalLeanSphincsSigner({ publicKey: new Uint8Array(32), family: family as never, sign: async () => new Uint8Array(0) }), String(family)).toThrow(SignerError)
    }
    // The family cannot be changed afterwards.
    expect(() => { (signers.evm as { family: string }).family = 'tron' }).toThrow(TypeError)
    expect(signers.evm.family).toBe('evm')
  })

  it('a key held elsewhere is asked for no chain of another family, and its family is read once', async () => {
    const secret = derivePqSecretSeed(SEED, 'lean-sphincs', 0, 'near')
    let asked = 0
    let reads = 0
    const options = {
      publicKey: signers.near.publicKey,
      get family(): PqChainFamily { return reads++ === 0 ? 'near' : 'evm' },
      sign: async (m: Uint8Array) => (asked++, leanSphincsSign(secret, m)),
    }
    const external = externalLeanSphincsSigner(options)
    expect([external.family, reads]).toEqual(['near', 1])
    await expect(external.sign(hash, { context: 'evm-frame', chain: SEPOLIA })).rejects.toThrow(/this is the key of 'near'/)
    await expect(external.sign(message('tron:nile'), { context: 'pq-message' })).rejects.toThrow(/Each chain family has its own key/)
    await expect(external.sign(message(SEPOLIA), { context: 'pq-message' })).rejects.toThrow(/Each chain family has its own key/)
    expect(asked).toBe(0)
    const digest = message('near:testnet')
    expect(leanSphincsVerify(signers.near.publicKey, digest, await external.sign(digest, { context: 'pq-message' }))).toBe(true)
    expect([asked, reads]).toEqual([1, 1])
  })
})

describe('one spelling of an EVM account', () => {
  const lower = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
  const checksum = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'

  it('is lowercase, on every EVM network; every other account is taken as it is written', () => {
    for (const chain of ['eip155:1', SEPOLIA, 'eip155:84532']) expect([canonicalAccount(chain, checksum), canonicalAccount(chain, lower), canonicalAccount(chain, lower.toUpperCase().replace('0X', '0x'))]).toEqual([lower, lower, lower])
    for (const [chain, account] of [['tron:nile', 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL'], ['near:testnet', 'Alice.testnet'], ['ton:-3', 'UQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqEBI'], ['cosmos:hub', 'Cosmos1ABC']] as const) {
      expect(canonicalAccount(chain, account)).toBe(account)
    }
  })

  it('is refused when it is not an address', () => {
    for (const account of ['', '0x', '9858effd232b4033e47d90003d41ec34ecaeda94', `${lower}00`, lower.slice(0, 41), '0x9858effd232b4033e47d90003d41ec34ecaedaZZ', ` ${lower}`, 'vitalik.eth', `0X${lower.slice(2)}`]) {
      expect(() => canonicalAccount(SEPOLIA, account), account).toThrow(RangeError)
    }
    for (const account of [undefined, null, 5, {}, Uint8Array.of(1)]) expect(() => canonicalAccount('tron:nile', account as never), String(account)).toThrow(RangeError)
  })

  it('gives one digest for both spellings, and the digest is the documented five words', () => {
    const fields = { domain: 'pq-message', chain: SEPOLIA, nonce: 9n, payload: Uint8Array.of(1, 2, 3) } as const
    const digest = pqDigest({ ...fields, account: checksum })
    expect(hex(digest)).toBe(hex(pqDigest({ ...fields, account: lower })))
    expect(hex(digest)).toBe(hex(keccak(keccak('anywalletkit/pq-digest/v1/pq-message'), keccak(SEPOLIA), keccak(lower), word(9n), keccak(Uint8Array.of(1, 2, 3)))))
    // A Tron account is hashed as written: two spellings are two digests, until Step 3 fixes one.
    const tron = { domain: 'vault', chain: 'tron:nile', nonce: 0n, payload: Uint8Array.of(1) } as const
    expect(hex(pqDigest({ ...tron, account: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL' }))).not.toBe(hex(pqDigest({ ...tron, account: '418840e6c55b9ada326d211d818c34a994aeced808' })))
    expect(() => pqDigest({ ...fields, account: 'vitalik.eth' })).toThrow(RangeError)
    expect(() => pqDigest({ ...fields, account: lower, nonce: 1 as never })).toThrow(RangeError)
    expect(() => pqDigest({ ...fields, account: lower, payload: 'abc' as never })).toThrow(RangeError)
  })
})

describe('a commitment covers one chain family', () => {
  const key = (n: number) => new Uint8Array(32).fill(n)
  const salt = new Uint8Array(32).fill(9)
  const evm: PqBinding[] = [
    { chain: SEPOLIA, address: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94', version: VERSION, publicKey: key(1) },
    { chain: 'eip155:84532', address: '0x6fac4d18c912343bf86fa7049364dd4e424ab9c0', version: VERSION, publicKey: key(1) },
    { chain: SEPOLIA, address: '0xb6716976a3ebe8d39aceb04372f22ff8e6802d7a', version: VERSION, publicKey: key(2) },
  ]

  it('refuses bindings of two families, whatever their order', () => {
    const tron: PqBinding = { chain: 'tron:nile', address: ACCOUNT.tron, version: VERSION, publicKey: key(3) }
    for (const bindings of [[...evm, tron], [tron, ...evm], [evm[0]!, tron, evm[1]!]]) {
      expect(() => commitBindings(bindings, salt)).toThrow(/A commitment covers one chain family; this one names/)
    }
    expect(commitBindings([tron], salt).root).toHaveLength(32)
    expect(() => commitBindings([], salt)).toThrow(/Nothing to commit/)
  })

  it('the seven commitments of one wallet share no value, even with one salt, one key and one address', () => {
    // The worst case on purpose: the same salt, the same public key bytes and the same position in every family.
    const shown = PQ_CHAIN_FAMILIES.map((family) => {
      const chain = testnetsOf(family)[0]!
      const bindings = [0, 1, 2].map((i) => ({ chain, address: family === 'evm' ? `0x${String(i).repeat(40)}` : `account-${i}`, version: VERSION, publicKey: key(1) }))
      const { root, proofs } = commitBindings(bindings, salt)
      bindings.forEach((b, i) => expect(verifyBinding(root, b, proofs[i]!), family).toBe(true))
      // Everything an opened leaf shows, except the key itself (which is one here on purpose).
      return new Set([hex(root), ...proofs.flatMap((p) => [hex(p.leafSalt), ...p.siblings.map(hex)])])
    })
    for (let a = 0; a < shown.length; a++) {
      for (let b = a + 1; b < shown.length; b++) {
        const padding = hex(keccak(Uint8Array.of(2))) // the empty leaf every tree pads with: public, the same for everyone
        expect([...shown[a]!].filter((v) => shown[b]!.has(v) && v !== padding), `${PQ_CHAIN_FAMILIES[a]} and ${PQ_CHAIN_FAMILIES[b]}`).toEqual([])
      }
    }
  })

  it('is the documented tree: leaf salts with the family, leaves, nodes, padding', () => {
    const { root, proofs } = commitBindings(evm, salt)
    const salts = evm.map((_, i) => keccak('anywalletkit/pq-binding/v1/salt', salt, keccak('evm'), word(BigInt(i))))
    expect(proofs.map((p) => hex(p.leafSalt))).toEqual(salts.map(hex))
    const leaves = evm.map((b, i) => keccak(Uint8Array.of(0), salts[i]!, keccak(b.chain), keccak(b.address.toLowerCase()), keccak(b.version), b.publicKey))
    const node = (l: Uint8Array, r: Uint8Array) => keccak(Uint8Array.of(1), l, r)
    expect(hex(root)).toBe(hex(node(node(leaves[0]!, leaves[1]!), node(leaves[2]!, keccak(Uint8Array.of(2))))))
  })

  it('opens under either spelling of an EVM address, and not under a string that is no address', () => {
    const { root, proofs } = commitBindings(evm, salt)
    const lower = evm.map((b) => ({ ...b, address: b.address.toLowerCase() }))
    expect(hex(commitBindings(lower, salt).root)).toBe(hex(root))
    expect(verifyBinding(root, lower[0]!, proofs[0]!)).toBe(true)
    expect(verifyBinding(root, { ...evm[0]!, address: 'vitalik.eth' }, proofs[0]!)).toBe(false)
    expect(() => commitBindings([{ ...evm[0]!, address: 'vitalik.eth' }], salt)).toThrow(RangeError)
    // The same address on another network of the family is another leaf.
    expect(verifyBinding(root, { ...evm[0]!, chain: 'eip155:84532' }, proofs[0]!)).toBe(false)
  })

  it('reads every binding once: what was checked is what is in the tree', () => {
    let reads = 0
    const shifty = { ...evm[0]!, get chain() { return reads++ === 0 ? SEPOLIA : 'eip155:1' } }
    const { root, proofs } = commitBindings([shifty], salt)
    expect(reads).toBe(1)
    expect(verifyBinding(root, evm[0]!, proofs[0]!)).toBe(true)
    // The caller's key array is copied: writing to it afterwards changes no leaf already built, and no proof.
    const publicKey = key(5)
    const built = commitBindings([{ ...evm[0]!, publicKey }], salt)
    publicKey.fill(6)
    expect(verifyBinding(built.root, { ...evm[0]!, publicKey: key(5) }, built.proofs[0]!)).toBe(true)
  })

  it('verifyBinding answers false, and never throws, for anything that is not a proof', () => {
    const { root, proofs } = commitBindings(evm, salt)
    const proof = proofs[0]!
    const binding = evm[0]!
    const junk: unknown[] = [undefined, null, 0, 'x', {}, [], new Uint8Array(0), new Uint8Array(33), Array.from(root)]
    for (const bad of junk) {
      expect(verifyBinding(bad as never, binding, proof)).toBe(false)
      expect(verifyBinding(root, bad as never, proof)).toBe(false)
      expect(verifyBinding(root, binding, bad as never)).toBe(false)
      expect(verifyBinding(root, binding, { ...proof, leafSalt: bad as never })).toBe(false)
      expect(verifyBinding(root, binding, { ...proof, siblings: bad as never })).toBe(false)
      expect(verifyBinding(root, binding, { ...proof, siblings: [bad as never, ...proof.siblings.slice(1)] })).toBe(false)
      expect(verifyBinding(root, { ...binding, publicKey: bad as never }, proof)).toBe(false)
      expect(verifyBinding(root, { ...binding, chain: bad as never }, proof)).toBe(false)
      expect(verifyBinding(root, { ...binding, address: bad as never }, proof)).toBe(false)
      expect(verifyBinding(root, { ...binding, version: bad as never }, proof)).toBe(false)
    }
    for (const index of [-1, 0.5, 4, 2 ** 31, 2 ** 32, 2 ** 53, NaN, Infinity, '0', 0n, null]) {
      // Only the leaf's own position opens it. `2 ** 32` would be position 0 again if the index were cut to 32 bits.
      expect(verifyBinding(root, binding, { ...proof, index: index as never }), String(index)).toBe(false)
    }
    // A proof longer than any tree is refused before any hashing.
    expect(verifyBinding(root, binding, { ...proof, siblings: Array.from({ length: 65 }, () => new Uint8Array(32)) })).toBe(false)
    expect(verifyBinding(root, binding, proof)).toBe(true)
  })

  it('a padding leaf cannot be opened as a binding, and a node cannot be opened as a leaf', () => {
    const { root, proofs } = commitBindings(evm, salt)
    // Position 3 is padding: keccak256(0x02). No binding hashes to it, because a leaf starts with 0x00.
    const padding = { index: 3, leafSalt: new Uint8Array(32), siblings: [proofs[2]!.siblings[0]!, proofs[0]!.siblings[1]!] }
    for (const binding of evm) expect(verifyBinding(root, binding, padding)).toBe(false)
    // A shorter proof would have to open an inner node as a leaf: nodes start with 0x01.
    expect(verifyBinding(root, evm[0]!, { index: 0, leafSalt: proofs[0]!.leafSalt, siblings: [proofs[0]!.siblings[1]!] })).toBe(false)
    expect(verifyBinding(root, evm[0]!, { index: 0, leafSalt: proofs[0]!.leafSalt, siblings: [] })).toBe(false)
  })
})

/**
 * The maintainers' first note. In 'evm-frame' and 'evm-userop' the 32 bytes are a transaction hash, which does not
 * show its chain, so the signer goes by the chain the caller states. A digest is recognised by identity, so a copy
 * of one is just 32 bytes there.
 *
 * Per-family keys close the cross-family half of this today: what the EVM key signs is worth nothing to a vault on
 * another chain. The rest closes in Step 2, when the EVM path takes the transaction and computes the hash inside.
 * The second test below pins what is still open. It has to FAIL when Step 2 lands: replace it then with a test
 * that shows the refusal.
 */
describe("still open until Step 2: the EVM contexts go by the caller's word", () => {
  const evm = LeanSphincsSigner.fromSeed(SEED, 'evm')
  const tron = LeanSphincsSigner.fromSeed(SEED, 'tron')

  it('closed today: a copied vault digest of another family is signed by a key no vault of that family has', async () => {
    const vault = pqDigest({ domain: 'vault', chain: 'tron:0x2b6653dc', account: ACCOUNT.tron, nonce: 0n, payload: Uint8Array.of(1) })
    // The Tron key refuses it: the digest names a mainnet. A copy does not get it past that key either.
    await expect(tron.sign(vault, { context: 'vault' })).rejects.toThrow(/locked to testnets/)
    await expect(tron.sign(vault.slice(), { context: 'vault' })).rejects.toThrow(/pqDigest/)
    await expect(tron.sign(vault.slice(), { context: 'evm-frame', chain: SEPOLIA })).rejects.toThrow(/this is the key of 'tron'/)
    // The EVM key signs the copy as "a transaction hash on Sepolia". The Tron vault checks the Tron key: worthless there.
    const signature = await evm.sign(vault.slice(), { context: 'evm-frame', chain: SEPOLIA })
    expect(leanSphincsVerify(tron.publicKey, vault, signature)).toBe(false)
  })

  it('KNOWN LIMIT: a copy of an EVM mainnet digest is signed when the caller says "Sepolia"', async () => {
    const mainnet = pqDigest({ domain: 'pq-message', chain: 'eip155:1', account: ACCOUNT.evm, nonce: 0n, payload: Uint8Array.of(1) })
    // The digest itself is refused, in its own context and in a transaction context.
    await expect(evm.sign(mainnet, { context: 'pq-message' })).rejects.toThrow(/locked to testnets/)
    await expect(evm.sign(mainnet, { context: 'evm-frame', chain: SEPOLIA })).rejects.toThrow(/signed in the 'pq-message' context/)
    // Its copy is not: 32 bytes and a stated testnet are all the signer can see.
    for (const context of ['evm-frame', 'evm-userop']) {
      const signature = await evm.sign(mainnet.slice(), { context, chain: SEPOLIA })
      expect(leanSphincsVerify(evm.publicKey, mainnet, signature)).toBe(true)
    }
  })
})
