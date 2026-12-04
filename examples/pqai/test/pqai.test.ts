import { describe, expect, it } from 'vitest'
import { createMockAccount } from '@anywalletkit/conformance'
import { PQ_CHAIN_FAMILIES, PQ_TESTNET_CHAINS, canonicalAccount, leanSphincsSign, leanSphincsVerify, pqDigest, pqFamilyOf, verifyBinding } from '@anywalletkit/pq-hash'
import { ExposureLedger, SealedIndexError, bunkerGate, exposureKey, sealability, type ExposureEntry, type LedgerStorage } from '@anywalletkit/bunker'
import { commitAccounts, exposureOf, inBunker, leanKey, leanKeyOnPhone, planFor, signForLeanAccount, signVaultCall, sweepTarget, vaultWouldAccept } from '../src/pqai.ts'

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)))
// BIP-39 seed of "abandon … about".
const SEED = bytes('5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4')
const HOLDING = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const FRESH = '0x6fac4d18c912343bf86fa7049364dd4e424ab9c0'
const USED = '0xb6716976a3ebe8d39aceb04372f22ff8e6802d7a'
const SEPOLIA = 'eip155:11155111'

const storage = (): LedgerStorage => {
  let saved: ExposureEntry[] | null = null
  return { load: async () => saved, save: async (entries) => void (saved = entries) }
}

describe('Step 1: Bunker mode and the leanSPHINCS key', () => {
  it('scans exposure, keeps a protected account sealed, and sweeps to a fresh address', async () => {
    const rpc = async (_chain: string, _method: string, params: unknown[]) => (params[0] === USED ? '0x3' : '0x0')
    const { ledger, reports } = await exposureOf([
      { chain: 'eip155:1', address: HOLDING, seedRooted: true },
      { chain: 'eip155:1', address: USED, seedRooted: true },
      { chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk', seedRooted: true },
    ], storage(), rpc)
    expect(reports.map((r) => r.status)).toEqual(['sealed', 'exposed', 'unsealable'])

    const target = await sweepTarget(ledger, 'eip155:1', (i) => [USED, FRESH][i]!, async (a) => a === USED)
    expect(target).toEqual({ index: 1, address: FRESH })

    const mock = createMockAccount({ chain: 'eip155:1', address: HOLDING, balance: 1_000_000n, fee: 21_000n })
    const account = inBunker(mock, ledger, { protectedAddresses: new Set([HOLDING]), sealedAddresses: new Set([target.address]) })

    await expect(account.sign('Sign in to example.org')).rejects.toMatchObject({ rule: 'off-chain-signature' })
    await expect(account.transfer({ recipient: USED, amount: 979_000n })).rejects.toMatchObject({ rule: 'unsealed-destination' })
    await expect(account.transfer({ recipient: FRESH, amount: 1n })).rejects.toMatchObject({ rule: 'partial-spend' })
    expect(mock.sent).toHaveLength(0)
    expect(ledger.isExposed('eip155:1', HOLDING)).toBe(false)

    await account.transfer({ recipient: FRESH, amount: 979_000n })
    expect(mock.sent).toHaveLength(1)
    expect(ledger.isExposed('eip155:1', HOLDING)).toBe(true)
  })

  it('derives one leanSPHINCS key per account and chain family, and commits each address to its key', () => {
    const accounts = [
      { account: 0, chain: SEPOLIA, address: HOLDING },
      { account: 0, chain: 'eip155:84532', address: HOLDING },
      { account: 0, chain: 'bip122:00000000da84f2bafbbc53dee25a72ae', address: 'tb1qcr8te4kr609gcawutmrza0j4xv80jy8zmfp6l0' },
      { account: 0, chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk' },
      { account: 1, chain: SEPOLIA, address: FRESH },
    ]
    const commitments = commitAccounts(SEED, new Uint8Array(32).fill(5), accounts)
    expect(commitments.map((c) => [c.family, c.bindings.length])).toEqual([['evm', 3], ['btc', 1], ['solana', 1]])
    for (const { root, bindings, proofs } of commitments) bindings.forEach((b, i) => expect(verifyBinding(root, b, proofs[i]!)).toBe(true))
    const [evm, btc, solana] = commitments as [(typeof commitments)[0], (typeof commitments)[0], (typeof commitments)[0]]
    // Account 0 has one key on every EVM network, and account 1 has another.
    expect(evm.bindings[0]!.publicKey).toEqual(evm.bindings[1]!.publicKey)
    expect(evm.bindings[0]!.publicKey).not.toEqual(evm.bindings[2]!.publicKey)
    // No key appears in two families, and neither does a root or a leaf salt: nothing links them.
    const shown = (c: (typeof commitments)[0]) => [c.root, ...c.bindings.map((b) => b.publicKey), ...c.proofs.flatMap((p) => [p.leafSalt, ...p.siblings])].map((b) => b.join())
    const all = [evm, btc, solana].map(shown)
    expect(all[0]!.filter((v) => all[1]!.includes(v) || all[2]!.includes(v))).toEqual([])
    expect(all[1]!.filter((v) => all[2]!.includes(v))).toEqual([])
    // The key's derivation is a draft: no commitment for a mainnet address until it is settled.
    expect(() => commitAccounts(SEED, new Uint8Array(32).fill(5), [{ account: 0, chain: 'eip155:1', address: HOLDING }])).toThrow(/locked to testnets/)
  })
})

// The two packages of Step 1 are released apart (`bunker` 0.1.0 is on npm, `pq-hash` is not). These keep them in step.
describe('Bunker mode and the leanSPHINCS key, together', () => {
  const ADDRESS: Record<string, string> = { evm: HOLDING, solana: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk', ton: 'UQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqEBI', tron: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL', btc: 'tb1qcr8te4kr609gcawutmrza0j4xv80jy8zmfp6l0', near: 'alice.testnet', zcash: 'tmEZhbWHTpdKMw5it8YDspUXSMGQyFwovpU' }

  it('every chain Bunker mode knows has a chain family, so every account it scans has a key waiting', () => {
    for (const chain of PQ_TESTNET_CHAINS) {
      const family = pqFamilyOf(chain)!
      expect(PQ_CHAIN_FAMILIES, chain).toContain(family)
      expect(sealability(chain, ADDRESS[family]!).code, chain).not.toBe('unknown-chain')
      expect(sealability(chain, ADDRESS[family]!).sealability, chain).not.toBe('unknown')
    }
    // And a chain neither knows is unknown to both: no key is made for it, and it is never called sealed.
    expect([pqFamilyOf('cosmos:cosmoshub-4'), sealability('cosmos:cosmoshub-4', 'cosmos1abc').code]).toEqual([undefined, 'unknown-chain'])
    expect(() => leanKey(SEED, 'cosmos:cosmoshub-4')).toThrow(RangeError)
    // `bitcoin:` is the same family as `bip122:` in both.
    expect([pqFamilyOf('bitcoin:testnet'), sealability('bitcoin:testnet', ADDRESS.btc!).code]).toEqual(['btc', 'key-or-script-hash'])
  })

  it('both read one EVM key under either spelling of its address', async () => {
    const checksum = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'
    expect(exposureKey(SEPOLIA, checksum)).toBe(`eip155:${canonicalAccount(SEPOLIA, checksum)}`)
    expect(exposureKey('eip155:1', HOLDING)).toBe(`eip155:${canonicalAccount('eip155:84532', checksum)}`)
    // An exposure recorded under one spelling is found under the other, and the digest of a message is one too.
    const ledger = await ExposureLedger.load(storage())
    await ledger.record({ chain: 'eip155:1', address: checksum, reason: 'message', at: 1 })
    expect(ledger.isExposed(SEPOLIA, HOLDING)).toBe(true)
    const fields = { domain: 'pq-message', chain: SEPOLIA, nonce: 0n, payload: Uint8Array.of(1) } as const
    expect(pqDigest({ ...fields, account: checksum })).toEqual(pqDigest({ ...fields, account: HOLDING }))
  })

  it('plans every scanned account: keep sealed, sweep, vault, or look again', async () => {
    const down = async (chain: string, _method: string, params: unknown[]) => {
      if (chain === 'eip155:8453') throw new Error('rpc down')
      return params[0] === USED ? '0x3' : '0x0'
    }
    const accounts = [
      { chain: 'eip155:1', address: USED, seedRooted: true },
      { chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', address: ADDRESS.solana!, seedRooted: true },
      { chain: 'near:mainnet', address: 'alice.near', seedRooted: true },
      { chain: 'bip122:000000000019d6689c085ae165831e93', address: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr', seedRooted: true },
      { chain: 'eip155:1', address: HOLDING, seedRooted: true },
      { chain: 'tron:0x2b6653dc', address: ADDRESS.tron!, seedRooted: true },
    ]
    const { reports } = await exposureOf(accounts, storage(), down)
    expect(reports.map((r) => [r.status, r.codes])).toEqual([
      ['exposed', ['key-hash', 'on-chain']],
      ['unsealable', ['address-is-key']],
      ['unsealable', ['keys-on-chain']],
      ['unsealable', ['taproot-output-key']],
      // One network did not answer and no other shows a transaction: not called sealed.
      ['unknown', ['key-hash', 'probe-failed']],
      ['unknown', ['key-hash', 'no-probe']],
    ])
    expect(reports.map(planFor).map((p) => [p.family, p.next])).toEqual([['evm', 'sweep'], ['solana', 'vault'], ['near', 'vault'], ['btc', 'vault'], ['evm', 'look-again'], ['tron', 'look-again']])
    // With every network answering, the unused account is sealed and stays in the bunker.
    const { reports: clean } = await exposureOf([accounts[4]!], storage(), async () => '0x0')
    expect(planFor(clean[0]!)).toEqual({ chain: 'eip155:1', address: HOLDING, family: 'evm', next: 'keep-sealed' })
  })

  it('the sweep target is not guessed when the chain cannot be asked', async () => {
    const ledger = await ExposureLedger.load(storage())
    const asked = sweepTarget(ledger, 'eip155:1', (i) => [USED, FRESH][i]!, async (a) => (a === USED ? true : undefined))
    await expect(asked).rejects.toBeInstanceOf(SealedIndexError)
    await expect(asked).rejects.toMatchObject({ code: 'cannot-tell', index: 1, address: FRESH })
  })

  it('a leanSPHINCS signature does not show the old key: the protected account stays sealed', async () => {
    // The account in the bunker is the old (ECDSA) key. The leanSPHINCS key of the same account signs a message
    // for a testnet; the gate is asked about the old key only when the old key signs.
    const ledger = await ExposureLedger.load(storage())
    const gate = bunkerGate(ledger, { protect: (request) => request.from === HOLDING })
    const pq = leanKey(SEED, SEPOLIA)
    const digest = pqDigest({ domain: 'pq-message', chain: SEPOLIA, account: HOLDING, nonce: 0n, payload: new TextEncoder().encode('Sign in to example.org') })
    expect(leanSphincsVerify(pq.publicKey, digest, await pq.sign(digest, { context: 'pq-message' }))).toBe(true)
    expect(ledger.isExposed(SEPOLIA, HOLDING)).toBe(false)
    // The same sign-in with the old key is what Bunker mode refuses, for the wallet's own screens and for a site.
    await expect(gate.admit({ kind: 'message', chain: SEPOLIA, from: HOLDING })).rejects.toMatchObject({ rule: 'off-chain-signature' })
    await expect(gate.admit({ kind: 'message', chain: SEPOLIA, from: HOLDING, dapp: true })).rejects.toMatchObject({ rule: 'dapp-request' })
    expect(ledger.isExposed(SEPOLIA, HOLDING)).toBe(false)
  })
})

describe('Steps 2 and 3: what the key signs', () => {
  const signer = leanKey(SEED, SEPOLIA)
  const tron = leanKey(SEED, 'tron:nile')

  it('signs an account transaction hash (Step 2)', async () => {
    const hash = new Uint8Array(32).fill(0xee)
    expect(leanSphincsVerify(signer.publicKey, hash, await signForLeanAccount(signer, SEPOLIA, hash))).toBe(true)
    // Testnets only, until the derivation is settled and the package audited.
    await expect(signForLeanAccount(signer, 'eip155:1', hash)).rejects.toThrow(/locked to testnets/)
    // And only the EVM key: each chain family has its own.
    await expect(signForLeanAccount(tron, SEPOLIA, hash)).rejects.toThrow(/this is the key of 'tron'/)
  })

  it('signs a vault call that only this vault, chain and nonce accept (Step 3)', async () => {
    const vault = { chain: 'tron:nile', address: 'TLeanVault1111111111111111111111111', publicKey: tron.publicKey, nonce: 4n }
    const payload = new TextEncoder().encode('transfer 25 USDT to TRecipient')
    const { signature } = await signVaultCall(tron, { chain: vault.chain, vault: vault.address, nonce: vault.nonce, payload })
    expect(signature).toHaveLength(7740)
    expect(vaultWouldAccept(vault, payload, signature)).toBe(true)
    expect(vaultWouldAccept({ ...vault, nonce: 5n }, payload, signature)).toBe(false) // replay
    expect(vaultWouldAccept({ ...vault, chain: 'tron:0x2b6653dc' }, payload, signature)).toBe(false) // another network
    await expect(signVaultCall(tron, { chain: 'tron:0x2b6653dc', vault: vault.address, nonce: vault.nonce, payload })).rejects.toThrow(/locked to testnets/) // mainnet
    expect(vaultWouldAccept({ ...vault, address: 'TOtherVault' }, payload, signature)).toBe(false) // another vault
    expect(vaultWouldAccept(vault, new TextEncoder().encode('transfer 2500 USDT to TAttacker'), signature)).toBe(false)
    // The EVM key does not sign for a Tron vault, and the Tron key not for a Solana one.
    await expect(signVaultCall(signer, { chain: vault.chain, vault: vault.address, nonce: vault.nonce, payload })).rejects.toThrow(/this is the key of 'evm'/)
    await expect(signVaultCall(tron, { chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', vault: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk', nonce: 0n, payload })).rejects.toThrow(/Each chain family has its own key/)
  })

  it('on a phone: the native module signs, TypeScript checks before release', async () => {
    const key = bytes('11'.repeat(32))
    const honest = leanKeyOnPhone(signer.publicKey, 'evm', { sign: async (m) => signer.sign(m, { context: 'evm-frame', chain: SEPOLIA }) })
    const hash = new Uint8Array(32).fill(1)
    expect((await signForLeanAccount(honest, SEPOLIA, hash)).length).toBe(7740)
    const faulty = leanKeyOnPhone(signer.publicKey, 'evm', { sign: async (m) => leanSphincsSign(key, m) })
    await expect(signForLeanAccount(faulty, SEPOLIA, hash)).rejects.toThrow(/does not verify/)
  })
})
