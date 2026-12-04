/**
 * leanSPHINCS: Lean Ethereum's stateless hash-based signature scheme, on Keccak-256 only.
 *
 * Written from the specification (`leanEthereum/leanVM`, `doc/lean_sphincs`) and checked against the
 * known-answer vectors of the Lean 4 reference (`ethereum/EthLib`, `EthLib/Cryptography/Sphincs`),
 * pinned in `vectors/lean-sphincs.json`.
 *
 *   hash               Keccak-256, outputs truncated to n = 16 bytes
 *   one-time signature WOTS+C: 64 chains of 2 bits, digit sum fixed at 128, a 4-byte counter
 *   hypertree          3 layers of heights 8, 8, 10 (2^26 FORS keys)
 *   few-time signature FORS, 24 trees of height 10
 *   sizes              secret seed 32 B, public key 32 B (PK.seed ‖ PK.root), signature 7,740 B
 *   message            exactly 32 bytes
 *   limit              2^30 signatures per key under the scheme's proof
 *
 * Signing is deterministic and keeps no state. Verification takes 515 Keccak-f permutations.
 *
 * The parameter set is not final upstream. {@link LEAN_SPHINCS_VERSION} names the EthLib commit this
 * file matches; a changed specification gets a new version and new vectors.
 */
import { keccakP } from '@noble/hashes/sha3.js'
import { plainBytes } from './keccak.js'

/** Parameters of the pinned leanSPHINCS set. */
export const LEAN_SPHINCS = Object.freeze({
  /** Hash output length in bytes. */
  n: 16,
  secretSeedBytes: 32,
  publicKeyBytes: 32,
  signatureBytes: 7740,
  messageBytes: 32,
  /** Signatures one key may produce under the scheme's proof. */
  lifetime: 1n << 30n,
  /** Keccak-f permutations of one verification. */
  verifyPermutations: 515,
} as const)

/** The pinned parameter set: scheme, format version and the EthLib commit of the vectors. */
export const LEAN_SPHINCS_VERSION = 'lean-sphincs/v0+c4474ed'

/**
 * A handle to the top hypertree layer of one key, as {@link leanSphincsKeygen} built it. The top
 * layer is the larger half of the work of every signature, so a signer may keep it between calls.
 *
 * The handle is opaque on purpose. It carries no data, so a caller cannot store it, restore it or
 * build one: the tree stays inside this module, tied to the seed it was built from, and
 * {@link leanSphincsSign} refuses a handle that is not of its seed.
 *
 * A top tree that does not belong to the seed is not harmless. The message digest depends on the
 * tree's root, so signing over a foreign tree opens FORS leaves of the real key for a digest the
 * real key never produced, and when the foreign tree is consistent in itself the result verifies
 * under the foreign root. A top tree is therefore never taken from stored data.
 */
export interface LeanSphincsTopTree {
  readonly kind: 'lean-sphincs-top-tree'
}

/** The trees behind the handles: PK.seed of the seed that built each one, and its levels. */
const TOP_TREES = new WeakMap<LeanSphincsTopTree, { pkSeed: Uint8Array; levels: Uint8Array[] }>()

const N = 16
const CHAINS = 64 // WOTS+C chains
const TARGET_SUM = 128 // required sum of the 64 two-bit digits
const FORS_TREES = 24
const FORS_HEIGHT = 10
const HEIGHTS = [8, 8, 10] as const
const TOP = 2
const SIG_BYTES = 7740
const RATE = 136
const NAME = new TextEncoder().encode('leanSPHINCS')

// Address types of the tweakable hash.
const T_CHAIN = 0
const T_WOTS_PK = 1
const T_TREE = 2
const T_FORS_TREE = 3
const T_FORS_ROOTS = 4
const T_WOTS_PRF = 5
const T_FORS_PRF = 6
const T_ENCODE = 7

if (new Uint8Array(new Uint32Array([1]).buffer)[0] !== 1) throw new Error('@anywalletkit/pq-hash needs a little-endian platform.')

/**
 * One Keccak state and one input buffer, reused for every hash of an operation. Secret values pass
 * through both, so each operation makes its own and wipes it when done.
 */
class Hasher {
  private readonly state8 = new Uint8Array(200)
  private readonly state32 = new Uint32Array(this.state8.buffer)
  /** PK.seed (16) ‖ address (32) ‖ payload. */
  readonly buf = new Uint8Array(48 + CHAINS * N)
  private readonly view = new DataView(this.buf.buffer)
  permutations = 0

  /** Keccak-256 of `input[0..len)`, first `outLen` bytes written at `out[outOff]`. */
  keccak(input: Uint8Array, len: number, out: Uint8Array, outOff: number, outLen: number): void {
    const s = this.state8
    s.fill(0)
    let off = 0
    while (len - off >= RATE) {
      for (let i = 0; i < RATE; i++) s[i] = s[i]! ^ input[off + i]!
      keccakP(this.state32, 24)
      this.permutations++
      off += RATE
    }
    for (let i = 0; off + i < len; i++) s[i] = s[i]! ^ input[off + i]!
    s[len - off] = s[len - off]! ^ 0x01
    s[RATE - 1] = s[RATE - 1]! ^ 0x80
    keccakP(this.state32, 24)
    this.permutations++
    for (let i = 0; i < outLen; i++) out[outOff + i] = s[i]!
  }

  setPublicSeed(pkSeed: Uint8Array): void {
    this.buf.set(pkSeed, 0)
  }

  address(layer: number, tree: number, type: number, a: number, b: number, c: number): void {
    const v = this.view
    v.setUint32(16, layer)
    v.setUint32(20, 0)
    v.setUint32(24, 0)
    v.setUint32(28, tree)
    v.setUint32(32, type)
    v.setUint32(36, a)
    v.setUint32(40, b)
    v.setUint32(44, c)
  }

  payload(bytes: Uint8Array, at = 0): void {
    this.buf.set(bytes, 48 + at)
  }

  payloadUint32(value: number, at: number): void {
    this.view.setUint32(48 + at, value)
  }

  /** The tweakable hash: n bytes of Keccak-256(PK.seed ‖ address ‖ payload). */
  th(payloadLen: number, out: Uint8Array, outOff: number): void {
    this.keccak(this.buf, 48 + payloadLen, out, outOff, N)
  }

  wipe(): void {
    this.state8.fill(0)
    this.buf.fill(0)
  }
}

interface Keys {
  skSeed: Uint8Array
  skPrf: Uint8Array
  pkSeed: Uint8Array
}

/** SK.prf and PK.seed are hashes of SK.seed, so the 32-byte seed is the whole secret key. */
function expand(h: Hasher, skSeed: Uint8Array): Keys {
  const tmp = new Uint8Array(NAME.length + 32 + 1)
  const skPrf = new Uint8Array(32)
  const full = new Uint8Array(32)
  tmp.set(NAME)
  tmp.set(skSeed, NAME.length)
  tmp[tmp.length - 1] = 1
  h.keccak(tmp, tmp.length, skPrf, 0, 32)
  tmp[tmp.length - 1] = 0
  h.keccak(tmp, tmp.length, full, 0, 32)
  tmp.fill(0)
  const pkSeed = full.slice(0, N)
  full.fill(0)
  h.setPublicSeed(pkSeed)
  return { skSeed, skPrf, pkSeed }
}

/**
 * The leaf (compressed one-time public key) of WOTS+C key `leaf` in tree (`layer`, `tree`).
 * With `keep`, every chain value is stored as well (4 per chain): what signing reveals from.
 */
function wotsLeaf(h: Hasher, k: Keys, layer: number, tree: number, leaf: number, out: Uint8Array, outOff: number, keep?: Uint8Array): void {
  const ends = new Uint8Array(CHAINS * N)
  const value = new Uint8Array(N)
  for (let i = 0; i < CHAINS; i++) {
    h.address(layer, tree, T_WOTS_PRF, leaf, i, 0)
    h.payload(k.skSeed)
    h.th(32, value, 0)
    keep?.set(value, i * 4 * N)
    for (let step = 0; step < 3; step++) {
      h.address(layer, tree, T_CHAIN, leaf, i, step)
      h.payload(value)
      h.th(N, value, 0)
      keep?.set(value, (i * 4 + step + 1) * N)
    }
    ends.set(value, i * N)
  }
  h.address(layer, tree, T_WOTS_PK, leaf, 0, 0)
  h.payload(ends)
  h.th(CHAINS * N, out, outOff)
  value.fill(0)
}

/** All nodes of tree (`layer`, `tree`): `levels[z]` is the row at height z, `levels[height]` the root. */
function buildTree(h: Hasher, k: Keys, layer: number, tree: number): Uint8Array[] {
  const height = HEIGHTS[layer]!
  const leaves = new Uint8Array((1 << height) * N)
  for (let leaf = 0; leaf < 1 << height; leaf++) wotsLeaf(h, k, layer, tree, leaf, leaves, leaf * N)
  const levels = [leaves]
  for (let z = 1; z <= height; z++) {
    const below = levels[z - 1]!
    const row = new Uint8Array((1 << (height - z)) * N)
    for (let j = 0; j < 1 << (height - z); j++) {
      h.address(layer, tree, T_TREE, 0, z, j)
      h.payload(below.subarray(2 * j * N, (2 * j + 2) * N))
      h.th(2 * N, row, j * N)
    }
    levels.push(row)
  }
  return levels
}

/**
 * WOTS+C encoding: hash the message with a counter and read 64 two-bit digits. Valid only when the
 * digits sum to {@link TARGET_SUM}, which is what makes a checksum unnecessary.
 */
function encode(h: Hasher, layer: number, tree: number, leaf: number, message: Uint8Array, counter: number, digits: Uint8Array): boolean {
  const d = new Uint8Array(N)
  h.address(layer, tree, T_ENCODE, leaf, 0, 0)
  h.payload(message)
  h.payloadUint32(counter, N)
  h.th(N + 4, d, 0)
  let sum = 0
  for (let i = 0; i < CHAINS; i++) {
    const digit = (d[i >> 2]! >> (6 - 2 * (i & 3))) & 3
    digits[i] = digit
    sum += digit
  }
  return sum === TARGET_SUM
}

/** H_msg: the 24 FORS indexes (10 bits each) and the 26-bit hypertree leaf index. */
function messageDigest(h: Hasher, r: Uint8Array, pkSeed: Uint8Array, pkRoot: Uint8Array, message: Uint8Array): { fors: number[]; index: number } {
  const input = new Uint8Array(84)
  const out = new Uint8Array(64)
  input.set(r, 0)
  input.set(pkSeed, 16)
  input.set(pkRoot, 32)
  input.set(message, 48)
  h.keccak(input, 84, out, 0, 32)
  input[83] = 1
  h.keccak(input, 84, out, 32, 32)
  const fors: number[] = []
  for (let i = 0; i < FORS_TREES; i++) {
    const bit = i * FORS_HEIGHT
    const byte = bit >> 3
    const window = (out[byte]! << 16) | (out[byte + 1]! << 8) | out[byte + 2]!
    fors.push((window >> (14 - (bit & 7))) & 1023)
  }
  const index = ((((out[30]! << 16) | (out[31]! << 8) | out[32]!) & 0x3ffff) << 8) | out[33]!
  return { fors, index }
}

/** Which tree, and which leaf in it, the 26-bit index selects at `layer`. */
function position(index: number, layer: number): [tree: number, leaf: number] {
  if (layer === 0) return [index >>> 8, index & 255]
  if (layer === 1) return [index >>> 16, (index >>> 8) & 255]
  return [0, index >>> 16]
}

/** A copy of `bytes` to work on: the caller's object is read once and cannot change under the computation. */
function bytesOf(what: string, bytes: Uint8Array, length: number): Uint8Array {
  const copy = plainBytes(bytes)
  if (!copy || copy.length !== length) throw new RangeError(`leanSPHINCS: ${what} must be ${length} bytes in a Uint8Array.`)
  return copy
}

/** Result of {@link leanSphincsKeygen}. */
export interface LeanSphincsPublic {
  /** PK.seed ‖ PK.root, 32 bytes. Public: store it, show it, build addresses from it. */
  publicKey: Uint8Array
  /** A handle to the top tree, for {@link leanSphincsSign} with the same seed, in this session. */
  topTree: LeanSphincsTopTree
}

/**
 * The public key of `secretSeed`. Costs 271,361 Keccak-f permutations (the whole top tree). The
 * public key may be stored. A stored public key is not proof of what the seed's key is: whoever
 * signs computes it again from the seed (see `LeanSphincsSigner`).
 */
export function leanSphincsKeygen(secretSeed: Uint8Array): LeanSphincsPublic {
  const seed = bytesOf('the secret seed', secretSeed, 32)
  const h = new Hasher()
  const k = expand(h, seed)
  try {
    const levels = buildTree(h, k, TOP, 0)
    const publicKey = new Uint8Array(32)
    publicKey.set(k.pkSeed, 0)
    publicKey.set(levels[HEIGHTS[TOP]]!, N)
    const topTree: LeanSphincsTopTree = Object.freeze({ kind: 'lean-sphincs-top-tree' })
    TOP_TREES.set(topTree, { pkSeed: k.pkSeed.slice(), levels })
    return { publicKey, topTree }
  } finally {
    seed.fill(0)
    k.skPrf.fill(0)
    h.wipe()
  }
}

/**
 * Sign a 32-byte `message`. Deterministic: the same seed and message give the same signature.
 * `topTree` (the handle {@link leanSphincsKeygen} returned for the same seed, in this session) skips
 * rebuilding the top tree, about half of the work.
 *
 * leanSPHINCS verification checks no context string. The 32 bytes must already bind the chain, the
 * account and a nonce: a transaction hash does, and `pqDigest` does for everything else.
 *
 * @throws RangeError for a seed or message of the wrong length, and for a `topTree` that
 * `leanSphincsKeygen` did not return for this seed in this session. Nothing is signed then.
 */
export function leanSphincsSign(secretSeed: Uint8Array, message: Uint8Array, topTree?: LeanSphincsTopTree): Uint8Array {
  const seed = bytesOf('the secret seed', secretSeed, 32)
  message = bytesOf('the message', message, 32)
  const h = new Hasher()
  const k = expand(h, seed)
  const secrets: Uint8Array[] = [seed, k.skPrf]
  try {
    let top: Uint8Array[]
    if (topTree === undefined) {
      top = buildTree(h, k, TOP, 0)
    } else {
      const kept = TOP_TREES.get(topTree)
      let diff = kept ? 0 : 1
      if (kept) for (let i = 0; i < N; i++) diff |= kept.pkSeed[i]! ^ k.pkSeed[i]!
      if (!kept || diff !== 0) throw new RangeError('leanSPHINCS: not a top tree of this seed. A top tree is the handle leanSphincsKeygen returned for the same seed, in this session.')
      top = kept.levels
    }
    const pkRoot = top[HEIGHTS[TOP]]!

    const sig = new Uint8Array(SIG_BYTES)
    let p = 0

    // R = PRF(SK.prf, PK.seed, message): the per-message randomizer.
    const prfInput = new Uint8Array(32 + 16 + 2 + NAME.length + 32)
    secrets.push(prfInput)
    prfInput.set(k.skPrf, 0)
    prfInput.set(k.pkSeed, 32)
    prfInput[48] = 0
    prfInput[49] = NAME.length
    prfInput.set(NAME, 50)
    prfInput.set(message, 50 + NAME.length)
    const r = new Uint8Array(N)
    h.keccak(prfInput, prfInput.length, r, 0, N)
    sig.set(r, p)
    p += N

    const { fors, index } = messageDigest(h, r, k.pkSeed, pkRoot, message)

    // FORS: one revealed secret and its authentication path per tree.
    const [forsTree, forsLeaf] = position(index, 0)
    const roots = new Uint8Array(FORS_TREES * N)
    const secret = new Uint8Array(N)
    secrets.push(secret)
    for (let t = 0; t < FORS_TREES; t++) {
      const chosen = fors[t]!
      let row = new Uint8Array((1 << FORS_HEIGHT) * N)
      for (let j = 0; j < 1 << FORS_HEIGHT; j++) {
        h.address(0, forsTree, T_FORS_PRF, forsLeaf, 0, t * (1 << FORS_HEIGHT) + j)
        h.payload(k.skSeed)
        h.th(32, secret, 0)
        if (j === chosen) sig.set(secret, p)
        h.address(0, forsTree, T_FORS_TREE, forsLeaf, 0, t * (1 << FORS_HEIGHT) + j)
        h.payload(secret)
        h.th(N, row, j * N)
      }
      p += N
      for (let z = 0; z < FORS_HEIGHT; z++) {
        const sibling = (chosen >> z) ^ 1
        sig.set(row.subarray(sibling * N, sibling * N + N), p)
        p += N
        const width = 1 << (FORS_HEIGHT - z - 1)
        const next = new Uint8Array(width * N)
        for (let j = 0; j < width; j++) {
          h.address(0, forsTree, T_FORS_TREE, forsLeaf, z + 1, t * width + j)
          h.payload(row.subarray(2 * j * N, 2 * j * N + 2 * N))
          h.th(2 * N, next, j * N)
        }
        row = next
      }
      roots.set(row, t * N)
    }
    let node = new Uint8Array(N)
    h.address(0, forsTree, T_FORS_ROOTS, forsLeaf, 0, 0)
    h.payload(roots)
    h.th(FORS_TREES * N, node, 0)

    // Hypertree: each layer signs the root below it with one WOTS+C key.
    const digits = new Uint8Array(CHAINS)
    const sigView = new DataView(sig.buffer)
    for (let layer = 0; layer < HEIGHTS.length; layer++) {
      const [tree, leaf] = position(index, layer)
      let counter = 0
      while (!encode(h, layer, tree, leaf, node, counter, digits)) counter++
      sigView.setUint32(p, counter)
      p += 4
      const chains = new Uint8Array(CHAINS * 4 * N)
      secrets.push(chains)
      wotsLeaf(h, k, layer, tree, leaf, new Uint8Array(N), 0, chains)
      for (let i = 0; i < CHAINS; i++) {
        const from = (i * 4 + digits[i]!) * N
        sig.set(chains.subarray(from, from + N), p)
        p += N
      }
      const levels = layer === TOP ? top : buildTree(h, k, layer, tree)
      const height = HEIGHTS[layer]!
      for (let z = 0; z < height; z++) {
        const sibling = (leaf >> z) ^ 1
        sig.set(levels[z]!.subarray(sibling * N, sibling * N + N), p)
        p += N
      }
      node = levels[height]!.slice()
    }
    return sig
  } finally {
    for (const s of secrets) s.fill(0)
    h.wipe()
  }
}

/**
 * True when `signature` is a leanSPHINCS signature of the 32-byte `message` under `publicKey`.
 * Never throws: a malformed input is `false`. It verifies its own copies of the three arrays, read
 * from their storage: a `length`, a `subarray` or a `buffer` put on an object changes nothing.
 * `stats.permutations` reports the Keccak-f count: 515 for a signature that verifies, fewer when a
 * check fails early, 0 for input that is not bytes of the right length. All inputs are public.
 */
export function leanSphincsVerify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array, stats?: { permutations: number }): boolean {
  let permutations = 0
  let ok = false
  try {
    const key = plainBytes(publicKey)
    const signed = plainBytes(message)
    const proof = plainBytes(signature)
    if (key && signed && proof && key.length === 32 && signed.length === 32 && proof.length === SIG_BYTES) {
      const h = new Hasher()
      try {
        ok = verify(h, key, signed, proof)
      } finally {
        permutations = h.permutations
      }
    }
  } catch {
    ok = false
  }
  if (stats) {
    try {
      stats.permutations = permutations
    } catch {
      // A caller's read-only object: the count is lost, the answer is not.
    }
  }
  return ok
}

function verify(h: Hasher, publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  const pkSeed = publicKey.subarray(0, N)
  const pkRoot = publicKey.subarray(N)
  h.setPublicSeed(pkSeed)
  let p = N
  const { fors, index } = messageDigest(h, signature.subarray(0, N), pkSeed, pkRoot, message)

  const [forsTree, forsLeaf] = position(index, 0)
  const roots = new Uint8Array(FORS_TREES * N)
  const node = new Uint8Array(N)
  const merge = (bit: number): void => {
    // The path node goes right when this level's index bit is 1.
    if (bit) {
      h.payload(signature.subarray(p, p + N))
      h.payload(node, N)
    } else {
      h.payload(node)
      h.payload(signature.subarray(p, p + N), N)
    }
    h.th(2 * N, node, 0)
    p += N
  }
  for (let t = 0; t < FORS_TREES; t++) {
    const chosen = fors[t]!
    h.address(0, forsTree, T_FORS_TREE, forsLeaf, 0, t * (1 << FORS_HEIGHT) + chosen)
    h.payload(signature.subarray(p, p + N))
    h.th(N, node, 0)
    p += N
    for (let z = 0; z < FORS_HEIGHT; z++) {
      h.address(0, forsTree, T_FORS_TREE, forsLeaf, z + 1, t * (1 << (FORS_HEIGHT - z - 1)) + (chosen >> (z + 1)))
      merge((chosen >> z) & 1)
    }
    roots.set(node, t * N)
  }
  let current = new Uint8Array(N)
  h.address(0, forsTree, T_FORS_ROOTS, forsLeaf, 0, 0)
  h.payload(roots)
  h.th(FORS_TREES * N, current, 0)

  const digits = new Uint8Array(CHAINS)
  const sigView = new DataView(signature.buffer, signature.byteOffset, signature.byteLength)
  const ends = new Uint8Array(CHAINS * N)
  const value = new Uint8Array(N)
  for (let layer = 0; layer < HEIGHTS.length; layer++) {
    const [tree, leaf] = position(index, layer)
    const counter = sigView.getUint32(p)
    p += 4
    if (!encode(h, layer, tree, leaf, current, counter, digits)) return false
    for (let i = 0; i < CHAINS; i++) {
      value.set(signature.subarray(p, p + N))
      p += N
      for (let step = digits[i]!; step < 3; step++) {
        h.address(layer, tree, T_CHAIN, leaf, i, step)
        h.payload(value)
        h.th(N, value, 0)
      }
      ends.set(value, i * N)
    }
    h.address(layer, tree, T_WOTS_PK, leaf, 0, 0)
    h.payload(ends)
    h.th(CHAINS * N, node, 0)
    for (let z = 0; z < HEIGHTS[layer]!; z++) {
      h.address(layer, tree, T_TREE, 0, z + 1, leaf >> (z + 1))
      merge((leaf >> z) & 1)
    }
    current = node.slice()
  }
  let diff = 0
  for (let i = 0; i < N; i++) diff |= current[i]! ^ pkRoot[i]!
  return diff === 0
}
