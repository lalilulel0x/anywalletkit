/**
 * A commitment to "this old address is bound to this post-quantum key", for every account of one
 * chain family at once (RFC 0001, section 9.3).
 *
 * The holder builds one Merkle root over the bindings and publishes only the root, by default in an
 * Ethereum transaction, long before any curve is broken. The root reveals nothing: each leaf is
 * salted. Later, a chain rule or a recovery program can prefer bindings that were committed early,
 * and the holder opens one leaf with its proof.
 *
 *   leafSalt_i = keccak256("anywalletkit/pq-binding/v1/salt" ‖ salt ‖ keccak256(family) ‖ uint256(i))
 *   leaf_i     = keccak256(0x00 ‖ leafSalt_i ‖ keccak256(chain) ‖ keccak256(address)
 *                               ‖ keccak256(version) ‖ publicKey)
 *   node       = keccak256(0x01 ‖ left ‖ right)
 *
 * Leaves are padded to a power of two with keccak256(0x02).
 *
 * ONE FAMILY PER COMMITMENT. Each chain family has its own leanSPHINCS key so that nothing links
 * an account's addresses across families. A root over two families would undo that the day two of
 * its leaves are opened: both proofs name the same root. So a commitment covers one family, and
 * the family is part of every leaf salt: the seven commitments of one wallet share no value even
 * when the holder uses one `salt` for all of them. Publishing them from one address links them all
 * the same; that part is the publisher's to avoid (RFC 0001, section 9.3).
 *
 * An EVM address is hashed in lowercase, so its checksum spelling gives the same leaf. For every
 * other family the string is hashed as it is: use one spelling (Step 3 fixes them per chain).
 */
import { canonicalAccount, pqFamilyOf, type PqChainFamily } from './derive.js'
import { keccak256, plainBytes, uint256 } from './keccak.js'
import { assertPqTestnet } from './testnets.js'

/** One legacy address and the post-quantum key that takes it over. */
export interface PqBinding {
  /** CAIP-2 chain id of the legacy address. */
  chain: string
  /** The legacy address, in the chain's canonical form. */
  address: string
  /** Pinned scheme version of the key, e.g. `lean-sphincs/v0+c4474ed`. */
  version: string
  /** The post-quantum public key. */
  publicKey: Uint8Array
}

/** What opens one leaf of a commitment. */
export interface PqBindingProof {
  index: number
  leafSalt: Uint8Array
  siblings: Uint8Array[]
}

const EMPTY = keccak256(Uint8Array.of(2))
const LEAF = Uint8Array.of(0)
const NODE = Uint8Array.of(1)

/** Every part of a leaf has a fixed length, so two different bindings never give the same input. */
function leafOf(binding: PqBinding, leafSalt: Uint8Array): Uint8Array {
  if (leafSalt.length !== 32) throw new RangeError('A leaf salt is 32 bytes.')
  if (!(binding.publicKey instanceof Uint8Array) || binding.publicKey.length !== 32) throw new RangeError('A binding names a 32-byte public key.')
  if (typeof binding.address !== 'string' || binding.address === '') throw new RangeError('A binding names an address.')
  if (typeof binding.version !== 'string' || binding.version === '') throw new RangeError('A binding names the pinned version of its key.')
  return keccak256(LEAF, leafSalt, keccak256(binding.chain), keccak256(canonicalAccount(binding.chain, binding.address)), keccak256(binding.version), binding.publicKey)
}

/** The family every binding of a commitment belongs to. */
function familyOfBindings(bindings: readonly PqBinding[]): PqChainFamily {
  let family: PqChainFamily | undefined
  for (const binding of bindings) {
    // A published commitment ties an address to a key for good: not for a mainnet address while the key type is a draft.
    assertPqTestnet(binding.chain, 'A binding commitment')
    const of = pqFamilyOf(binding.chain)
    if (of === undefined) throw new RangeError(`'${binding.chain}' belongs to no chain family this package knows.`)
    if (family !== undefined && of !== family) {
      throw new RangeError(`A commitment covers one chain family; this one names '${family}' and '${of}'. Their keys differ so that nothing links them, and one root over both would. Build one commitment per family.`)
    }
    family = of
  }
  if (family === undefined) throw new RangeError('Nothing to commit to.')
  return family
}

/**
 * The root over `bindings` and one proof per binding, in the same order. Every binding is of one
 * chain family. `salt` is 32 random bytes the holder keeps (it can be derived from the seed);
 * without it a proof cannot be rebuilt.
 *
 * @throws RangeError for no bindings, bindings of two chain families, a salt or a public key that
 * is not 32 bytes, and an EVM address that is not `0x` and 40 hex digits.
 * @throws `SignerError` for a binding on a chain that is not a testnet, while the package is
 * locked to testnets (`PQ_TESTNET_ONLY`).
 */
export function commitBindings(bindings: readonly PqBinding[], salt: Uint8Array): { root: Uint8Array; proofs: PqBindingProof[] } {
  if (!(salt instanceof Uint8Array) || salt.length !== 32) throw new RangeError('The salt is 32 bytes.')
  // Read once: a caller's array or getter cannot show one thing to the checks and another to the tree.
  bindings = Array.from({ length: Math.min(bindings.length, 2 ** 20) }, (_, i) => bindings[i]!).map((b) => ({ chain: b.chain, address: b.address, version: b.version, publicKey: plainBytes(b.publicKey) ?? new Uint8Array(0) }))
  const family = familyOfBindings(bindings)
  const salts = bindings.map((_, i) => keccak256('anywalletkit/pq-binding/v1/salt', salt, keccak256(family), uint256(BigInt(i))))
  let width = 1
  while (width < bindings.length) width *= 2
  let row = Array.from({ length: width }, (_, i) => (i < bindings.length ? leafOf(bindings[i]!, salts[i]!) : EMPTY))
  const rows = [row]
  while (row.length > 1) {
    const next: Uint8Array[] = []
    for (let i = 0; i < row.length; i += 2) next.push(keccak256(NODE, row[i]!, row[i + 1]!))
    rows.push(next)
    row = next
  }
  const proofs = bindings.map((_, index) => {
    const siblings: Uint8Array[] = []
    let at = index
    for (let level = 0; level < rows.length - 1; level++) {
      // A copy per proof: a caller that writes to one proof's sibling changes no other proof.
      siblings.push(rows[level]![at ^ 1]!.slice())
      at >>= 1
    }
    return { index, leafSalt: salts[index]!.slice(), siblings }
  })
  return { root: row[0]!, proofs }
}

/**
 * True when `binding` is the leaf at `proof.index` of the commitment `root`. Never throws: a proof,
 * a salt, a sibling, a root, a public key or an address of the wrong shape is `false`.
 */
export function verifyBinding(root: Uint8Array, binding: PqBinding, proof: PqBindingProof): boolean {
  try {
    // Everything is read once, into plain values: a getter, a `length` or an iterator on the caller's
    // objects cannot show one thing to the checks and another to the hashing.
    const expected = plainBytes(root)
    const index: unknown = proof.index
    const leafSalt = plainBytes(proof.leafSalt)
    const given: unknown = proof.siblings
    const publicKey = plainBytes(binding.publicKey)
    const { chain, address, version } = binding
    if (!expected || expected.length !== 32 || !leafSalt || !publicKey) return false
    if (!Array.isArray(given)) return false
    const height: unknown = given.length
    if (typeof height !== 'number' || !Number.isInteger(height) || height < 0 || height > 64) return false
    const siblings: Uint8Array[] = []
    for (let i = 0; i < height; i++) {
      const sibling = plainBytes(given[i])
      if (!sibling || sibling.length !== 32) return false
      siblings.push(sibling)
    }
    // A position in the tree: 0 … 2^height − 1, and not `-0`, which is another value to `Object.is` and to JSON.
    if (typeof index !== 'number' || !Number.isInteger(index) || Object.is(index, -0) || index < 0 || index >= 2 ** height) return false
    if (typeof chain !== 'string') return false
    let node = leafOf({ chain, address, version, publicKey }, leafSalt)
    // Bit by bit, not with `>>`: an index past 2^31 would wrap there.
    let at = BigInt(index)
    for (const sibling of siblings) {
      node = at & 1n ? keccak256(NODE, sibling, node) : keccak256(NODE, node, sibling)
      at >>= 1n
    }
    let diff = 0
    for (let i = 0; i < 32; i++) diff |= node[i]! ^ expected[i]!
    return diff === 0
  } catch {
    return false
  }
}
