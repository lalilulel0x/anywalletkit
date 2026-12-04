import { describe, expect, it } from 'vitest'
import { createMockAccount } from '@anywalletkit/conformance'
import { leanSphincsSign, leanSphincsVerify, verifyBinding } from '@anywalletkit/pq-hash'
import type { ExposureEntry, LedgerStorage } from '@anywalletkit/bunker'
import { commitAccounts, exposureOf, inBunker, leanKey, leanKeyOnPhone, signForLeanAccount, signVaultCall, sweepTarget, vaultWouldAccept } from '../src/pqai.ts'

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

  it('derives one leanSPHINCS key per account, for every chain, and commits each address to it', () => {
    const accounts = [
      { account: 0, chain: SEPOLIA, address: HOLDING },
      { account: 0, chain: 'bip122:00000000da84f2bafbbc53dee25a72ae', address: 'tb1qcr8te4kr609gcawutmrza0j4xv80jy8zmfp6l0' },
      { account: 0, chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk' },
      { account: 1, chain: SEPOLIA, address: FRESH },
    ]
    const { root, bindings, proofs } = commitAccounts(SEED, new Uint8Array(32).fill(5), accounts)
    expect(root).toHaveLength(32)
    // Account 0 has one key on its three chains; account 1 has another.
    expect(new Set(bindings.map((b) => b.publicKey.join())).size).toBe(2)
    expect(bindings[0]!.publicKey).toEqual(bindings[2]!.publicKey)
    bindings.forEach((b, i) => expect(verifyBinding(root, b, proofs[i]!)).toBe(true))
    // The key's derivation is a draft: no commitment for a mainnet address until it is settled.
    expect(() => commitAccounts(SEED, new Uint8Array(32).fill(5), [{ account: 0, chain: 'eip155:1', address: HOLDING }])).toThrow(/locked to testnets/)
  })
})

describe('Steps 2 and 3: what the key signs', () => {
  const signer = leanKey(SEED)

  it('signs an account transaction hash (Step 2)', async () => {
    const hash = new Uint8Array(32).fill(0xee)
    expect(leanSphincsVerify(signer.publicKey, hash, await signForLeanAccount(signer, SEPOLIA, hash))).toBe(true)
    // Testnets only, until the derivation is settled and the package audited.
    await expect(signForLeanAccount(signer, 'eip155:1', hash)).rejects.toThrow(/locked to testnets/)
  })

  it('signs a vault call that only this vault, chain and nonce accept (Step 3)', async () => {
    const vault = { chain: 'tron:nile', address: 'TLeanVault1111111111111111111111111', publicKey: signer.publicKey, nonce: 4n }
    const payload = new TextEncoder().encode('transfer 25 USDT to TRecipient')
    const { signature } = await signVaultCall(signer, { chain: vault.chain, vault: vault.address, nonce: vault.nonce, payload })
    expect(signature).toHaveLength(7740)
    expect(vaultWouldAccept(vault, payload, signature)).toBe(true)
    expect(vaultWouldAccept({ ...vault, nonce: 5n }, payload, signature)).toBe(false) // replay
    expect(vaultWouldAccept({ ...vault, chain: 'tron:0x2b6653dc' }, payload, signature)).toBe(false) // another network
    await expect(signVaultCall(signer, { chain: 'tron:0x2b6653dc', vault: vault.address, nonce: vault.nonce, payload })).rejects.toThrow(/locked to testnets/) // mainnet
    expect(vaultWouldAccept({ ...vault, address: 'TOtherVault' }, payload, signature)).toBe(false) // another vault
    expect(vaultWouldAccept(vault, new TextEncoder().encode('transfer 2500 USDT to TAttacker'), signature)).toBe(false)
  })

  it('on a phone: the native module signs, TypeScript checks before release', async () => {
    const key = bytes('11'.repeat(32))
    const honest = leanKeyOnPhone(leanKey(SEED).publicKey, { sign: async (m) => (await leanKey(SEED).sign(m, { context: 'evm-frame', chain: SEPOLIA })) })
    const hash = new Uint8Array(32).fill(1)
    expect((await signForLeanAccount(honest, SEPOLIA, hash)).length).toBe(7740)
    const faulty = leanKeyOnPhone(leanKey(SEED).publicKey, { sign: async (m) => leanSphincsSign(key, m) })
    await expect(signForLeanAccount(faulty, SEPOLIA, hash)).rejects.toThrow(/does not verify/)
  })
})
