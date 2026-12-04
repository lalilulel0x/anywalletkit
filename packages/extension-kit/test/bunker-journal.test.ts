// Bunker adapter: every signature an extension produces is in the ledger before the key signs it.
//
// An extension uses a key in two places: the account handle the keyring opens (every chain family, whoever asks)
// and the EvmSigner that createSignHandler signs dApp requests with. Both are covered below, and the last block
// fails when either surface grows a path nobody classified.
import { describe, expect, it } from 'vitest'
import { recoverMessageAddress, type Hex } from 'viem'
import { GUARDED_WRITES, isGuardedWrite } from '@anywalletkit/kit'
import { Keyring, type ChainKey } from '@anywalletkit/keyring'
import type { IWalletAccount } from '@anywalletkit/core'
import { CHAIN_ACCOUNT_KEYS, PermissionStore, memoryJsonStorage, type EvmSigner, type PermissionsState } from '../src/index.js'
import { BUNKER_PERMISSION_CHAINS, type KeyringAccountSource } from '../src/bunker/index.js'
import { A, ABANDON, B, CHAINS, ETH, SITE, bunkerFor, memoryKeyring, routerHarness } from './bunker-setup.js'

const FAMILIES: ChainKey[] = ['evm', 'solana', 'ton', 'tron', 'btc', 'near', 'zcash']
const TON_RAW = `0:${'ab'.repeat(32)}`
const TON_FRIENDLY = 'UQCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq5jh'

describe('the keyring account: every chain family', () => {
  it.each(FAMILIES)('%s: a signature is recorded under the account, and the key signs nothing when the record cannot be saved', async (family) => {
    const { keyring, account } = await memoryKeyring()
    const { bunker, ledger, storage } = await bunkerFor()
    const guarded = bunker.keyring(keyring)
    const address = account.addresses[family]!

    // Write-ahead: with a ledger that cannot be saved, the signing method never runs.
    storage.fail = true
    await expect(guarded.withAccount(account.id, family, (a) => a.sign('Sign in to example.org'))).rejects.toThrow('disk full')
    storage.fail = false

    const chain = await guarded.withAccount(account.id, family, async (a) => {
      expect(typeof (await a.sign('Sign in to example.org'))).toBe('string')
      return a.chain
    })
    expect(ledger.isExposed(chain, address)).toBe(true)
    expect(ledger.entries(chain, address)).toEqual([{ chain, address, reason: 'message', at: 42 }])
    expect(storage.saved.at(-1)).toHaveLength(1)
  })

  it('getAccount hands out the same guarded account as withAccount, and disposes the real one', async () => {
    const { keyring, account } = await memoryKeyring({ evm: CHAINS.evm })
    const { bunker, ledger } = await bunkerFor()
    const handle = await bunker.keyring(keyring).getAccount(account.id, 'evm')
    const signature = await handle.account.sign('hello')
    expect(await recoverMessageAddress({ message: 'hello', signature: signature as Hex })).toBe(A)
    expect(ledger.isExposed('eip155:1', A)).toBe(true)
    handle.dispose()
    await expect(handle.account.sign('again')).rejects.toThrow()
  })

  it('every method that signs is behind the guard, on every family; a write nobody listed is refused', async () => {
    const { keyring, account } = await memoryKeyring()
    const { bunker } = await bunkerFor()
    const guarded = bunker.keyring(keyring)
    for (const family of FAMILIES) {
      const raw = await keyring.getAccount(account.id, family)
      const safe = await guarded.getAccount(account.id, family)
      const names = new Set<string>()
      for (let o: object | null = raw.account; o && o !== Object.prototype; o = Object.getPrototypeOf(o) as object | null) for (const n of Object.getOwnPropertyNames(o)) names.add(n)
      const writes = [...names].filter((n) => typeof (raw.account as unknown as Record<string, unknown>)[n] === 'function' && isGuardedWrite(n))
      expect(writes.length, family).toBeGreaterThanOrEqual(4) // sign, signTransaction, sendTransaction, transfer at least
      for (const name of writes) {
        const method = (safe.account as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[name]!
        // Not the account's own method: the guard's.
        expect(method, `${family}.${name}`).not.toBe((raw.account as unknown as Record<string, unknown>)[name])
        // A method the policies have no reading for cannot be called at all.
        if (!(GUARDED_WRITES as readonly string[]).includes(name)) await expect(method(), `${family}.${name}`).rejects.toThrow(/not a write the policies can check/)
      }
      // The raw signer never comes through.
      expect((safe.account as unknown as { signer?: unknown }).signer, family).toBeUndefined()
      raw.dispose()
      safe.dispose()
    }
  })

  it('an account wrapped on its own is journaled the same way', async () => {
    const { keyring, account } = await memoryKeyring()
    const { bunker, ledger } = await bunkerFor()
    await keyring.withAccount(account.id, 'solana', async (a: IWalletAccount) => {
      await bunker.account(a).sign('hello')
      expect(ledger.isExposed(a.chain, await a.getAddress())).toBe(true)
    })
  })
})

describe("the request router's signer: every dApp signature", () => {
  async function harness() {
    const made = await bunkerFor()
    const h = routerHarness(made.bunker)
    await h.store.grant(SITE, [A], 'eip155:1')
    return { ...made, ...h }
  }
  const typed = { domain: { name: 'X', version: '1', chainId: 1 }, types: { M: [{ name: 'v', type: 'uint256' }] }, message: { v: '7' }, primaryType: 'M' }

  it('personal_sign, typed data and a transaction are each recorded before the signer is called', async () => {
    const h = await harness()
    expect(await h.call('personal_sign', ['0x68656c6c6f', A])).toBe('0xmessage')
    expect(await h.call('eth_signTypedData_v4', [A, JSON.stringify(typed)])).toBe('0xtyped')
    expect(await h.call('eth_sendTransaction', [{ from: A, to: B, value: '0x1' }])).toBe(`0x${'ab'.repeat(32)}`)
    expect(h.order).toEqual([
      'signMessage: ledger has message',
      'signTypedData: ledger has message+typed-data',
      'signTransaction: ledger has message+typed-data+transaction',
    ])
    expect(h.ledger.entries('eip155:8453', A).map((e) => e.reason)).toEqual(['message', 'typed-data', 'transaction'])
  })

  it('the signer is told who asked and for what; a ledger that cannot be saved signs nothing', async () => {
    const h = await harness()
    h.storage.fail = true
    await expect(h.call('personal_sign', ['0x68656c6c6f', A])).rejects.toThrow('disk full')
    expect(h.order).toEqual([])
    expect(h.contexts).toEqual([{ origin: SITE, request: expect.objectContaining({ kind: 'sign-message', account: A }) }])
  })
})

describe('both guards together', () => {
  it('a signer that opens its key through the guarded keyring: a real signature, one journal entry per key and reason', async () => {
    const { keyring, account } = await memoryKeyring({ evm: CHAINS.evm })
    const { bunker, ledger, storage } = await bunkerFor()
    const guarded = bunker.keyring(keyring)
    const signerFor = bunker.signerFor(async () => {
      const handle = await guarded.getAccount<IWalletAccount & { signTypedData(t: unknown): Promise<string>; signTransaction(tx: unknown): Promise<string> }>(account.id, 'evm')
      const signer: EvmSigner = { signMessage: (m) => handle.account.sign(m), signTypedData: (t) => handle.account.signTypedData(t), signTransaction: (tx) => handle.account.signTransaction(tx) }
      return { signer, dispose: () => handle.dispose() }
    })
    const { signer, dispose } = await signerFor(A, ETH, { origin: SITE, request: { kind: 'sign-message', method: 'personal_sign', account: A, text: 'hello', raw: 'hello' } })
    const signature = await signer.signMessage('hello')
    dispose()
    expect(await recoverMessageAddress({ message: 'hello', signature: signature as Hex })).toBe(A)
    // The signer's guard recorded it on eip155:1, the account's own on its (offline) chain: one key, one entry.
    expect(ledger.entries().map((e) => e.reason)).toEqual(['message'])
    expect(storage.saved).toHaveLength(1)
  })
})

describe('a session that hands out the public key', () => {
  it('TON Connect and Bitcoin connections are recorded before the grant is stored; address-only connections are not', async () => {
    const { bunker, ledger, storage } = await bunkerFor()
    const raw = memoryJsonStorage<PermissionsState>()
    const view = bunker.permissions(new PermissionStore(raw))
    const address: Record<(typeof CHAIN_ACCOUNT_KEYS)[number], string> = {
      solanaAccounts: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk', tonAccounts: TON_RAW, tronAccounts: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
      btcAccounts: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', nearAccounts: 'a'.repeat(64),
    }
    for (const key of CHAIN_ACCOUNT_KEYS) await view.connectChain(SITE, key, [address[key]], 'eip155:1')
    await view.grant(SITE, [A], 'eip155:1')
    expect(ledger.entries().map((e) => [e.chain, e.reason])).toEqual([[BUNKER_PERMISSION_CHAINS.tonAccounts, 'dapp-session'], [BUNKER_PERMISSION_CHAINS.btcAccounts, 'dapp-session']])
    // The wallet shows the TON account in its friendly form: the same key.
    expect(ledger.isExposed('ton:-239', TON_FRIENDLY)).toBe(true)
    expect(ledger.isExposed('eip155:1', A)).toBe(false)

    storage.fail = true
    await expect(view.connectChain('https://other.example', 'tonAccounts', [`0:${'cd'.repeat(32)}`], 'eip155:1')).rejects.toThrow('disk full')
    expect(raw.value!['https://other.example']).toBeUndefined() // not recorded, so not connected
  })

  it('the lists that expose a key are the wallet\'s to name', async () => {
    const { bunker, ledger } = await bunkerFor({ sessionExposesKey: ['solanaAccounts'], chains: { solanaAccounts: 'solana:devnet' } })
    const view = bunker.permissions(new PermissionStore(memoryJsonStorage<PermissionsState>()))
    await view.connectChain(SITE, 'tonAccounts', [TON_RAW], 'eip155:1')
    await view.connectChain(SITE, 'solanaAccounts', ['HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk'], 'eip155:1')
    expect(ledger.entries()).toEqual([{ chain: 'solana:devnet', address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk', reason: 'dapp-session', at: 42 }])
  })

  it('admit() records a hand-out that passes no grant', async () => {
    const { bunker, ledger } = await bunkerFor()
    await bunker.admit({ kind: 'session', chain: 'ton:-239', from: TON_FRIENDLY })
    expect(ledger.entries('ton:-239', TON_RAW).map((e) => e.reason)).toEqual(['dapp-session'])
  })
})

describe('no path is missed', () => {
  // A new method on one of these surfaces must be classified in src/bunker/adapter.ts before this passes again:
  // does it hand out a key, a signature, or an account a site can see?
  it('Keyring: getAccount and withAccount are the only methods that hand out a signing account', async () => {
    // `KeyringAccountSource` is worked out from the keyring's types: `pnpm typecheck` fails on this line, and in the
    // adapter, when the keyring gains a method that returns an account or passes one to a callback.
    const sources: Record<KeyringAccountSource, true> = { getAccount: true, withAccount: true }
    const { keyring, account } = await memoryKeyring({ evm: CHAINS.evm })
    const { bunker } = await bunkerFor()
    const guarded = bunker.keyring(keyring) as unknown as Record<string, unknown>
    for (const name of Object.keys(sources)) expect(guarded[name], name).not.toBe((keyring as unknown as Record<string, unknown>)[name])
    // Everything else is the keyring's own: reads, the active account, the user's backup.
    const safe = bunker.keyring(keyring)
    expect(safe).toBeInstanceOf(Keyring)
    expect(safe.listAccounts()).toEqual(keyring.listAccounts())
    expect(safe.activeAccount?.id).toBe(account.id)
    expect((await safe.exportSecret(account.sourceId)).secret).toBe(ABANDON)
    expect(() => { (safe as unknown as { getAccount: unknown }).getAccount = keyring.getAccount }).toThrow(TypeError)
  })

  it('EvmSigner: the guarded signer has exactly the methods the sign handler can call', async () => {
    const { bunker } = await bunkerFor()
    const inner = async () => ({ signer: { signMessage: async () => '', signTypedData: async () => '', signTransaction: async () => '' } satisfies EvmSigner, dispose: () => undefined })
    const { signer } = await bunker.signerFor(inner)(A, { caip2: 'eip155:1', chainId: 1, name: 'Ethereum', symbol: 'ETH', rpcs: [] })
    expect(Object.keys(signer).sort()).toEqual(['signMessage', 'signTransaction', 'signTypedData'])
  })

  it('PermissionStore: the view answers for every public method and for nothing else', async () => {
    const { bunker } = await bunkerFor()
    const view = bunker.permissions(new PermissionStore(memoryJsonStorage<PermissionsState>())) as unknown as Record<string, unknown>
    const internal = ['serialize', 'state', 'write']
    const names = Object.getOwnPropertyNames(PermissionStore.prototype).filter((n) => n !== 'constructor')
    expect(names.sort()).toEqual(['connect', 'connectChain', 'disconnect', 'disconnectChain', 'get', 'grant', 'list', 'onChange', 'serialize', 'setAccountsEverywhere', 'setChain', 'state', 'write'])
    for (const name of names) {
      expect(typeof view[name], name).toBe('function')
      if (internal.includes(name)) expect(() => (view[name] as () => unknown)(), name).toThrow(/not available through the Bunker view/)
    }
    // Every list of a grant has a chain the predicate is asked with.
    expect(Object.keys(BUNKER_PERMISSION_CHAINS).sort()).toEqual([...CHAIN_ACCOUNT_KEYS].sort())
  })
})
