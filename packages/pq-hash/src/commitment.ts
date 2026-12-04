/**
 * A commitment to "this old address is bound to this post-quantum key", for every account at once
 * (RFC 0001, section 9.3).
 *
 * The holder builds one Merkle root over all bindings and publishes only the root, by default in an
 * Ethereum transaction, long before any curve is broken. The root reveals nothing: each leaf is
 * salted. Later, a chain rule or a recovery program can prefer bindings that were committed early,
 * and the holder opens one leaf with its proof.
 *
 *   leafSalt_i = keccak256("anywalletkit/pq-binding/v1/salt" ‖ salt ‖ uint256(i))
 *   leaf_i     = keccak256(0x00 ‖ leafSalt_i ‖ keccak256(chain) ‖ keccak256(address)
 *                               ‖ keccak256(version) ‖ publicKey)
 *   node       = keccak256(0x01 ‖ left ‖ right)
 *
 * Leaves are padded to a power of two with keccak256(0x02).
 */
import { keccak256, uint256 } from './keccak.js'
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
  if (binding.publicKey.length !== 32) throw new RangeError('A binding names a 32-byte public key.')
  return keccak256(LEAF, leafSalt, keccak256(binding.chain), keccak256(binding.address), keccak256(binding.version), binding.publicKey)
}

/**
 * The root over `bindings` and one proof per binding, in the same order. `salt` is 32 random bytes
 * the holder keeps (it can be derived from the seed); without it a proof cannot be rebuilt.
 *
 * @throws `SignerError` for a binding on a chain that is not a testnet, while the package is
 * locked to testnets (`PQ_TESTNET_ONLY`).
 */
export function commitBindings(bindings: readonly PqBinding[], salt: Uint8Array): { root: Uint8Array; proofs: PqBindingProof[] } {
  if (bindings.length === 0) throw new RangeError('Nothing to commit to.')
  if (salt.length !== 32) throw new RangeError('The salt is 32 bytes.')
  // A published commitment ties an address to a key for good: not for a mainnet address while the key type is a draft.
  for (const binding of bindings) assertPqTestnet(binding.chain, 'A binding commitment')
  const salts = bindings.map((_, i) => keccak256('anywalletkit/pq-binding/v1/salt', salt, uint256(BigInt(i))))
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
      siblings.push(rows[level]![at ^ 1]!)
      at >>= 1
    }
    return { index, leafSalt: salts[index]!, siblings }
  })
  return { root: row[0]!, proofs }
}

/**
 * True when `binding` is the leaf at `proof.index` of the commitment `root`. Never throws: a proof,
 * a salt, a sibling, a root or a public key of the wrong length is `false`.
 */
export function verifyBinding(root: Uint8Array, binding: PqBinding, proof: PqBindingProof): boolean {
  if (!Number.isInteger(proof.index) || proof.index < 0 || proof.index >= 2 ** proof.siblings.length) return false
  if (root.length !== 32 || proof.leafSalt.length !== 32 || binding.publicKey.length !== 32) return false
  if (proof.siblings.some((sibling) => sibling.length !== 32)) return false
  let node = leafOf(binding, proof.leafSalt)
  let at = proof.index
  for (const sibling of proof.siblings) {
    node = at & 1 ? keccak256(NODE, sibling, node) : keccak256(NODE, node, sibling)
    at >>= 1
  }
  return node.length === root.length && node.every((b, i) => b === root[i])
}
