import { describe, expect, it } from 'vitest'
import { BunkerViolationError, ExposureLedger, type ExposureEntry } from '@anywalletkit/bunker'
import { derivationVectors } from '@anywalletkit/conformance'
import {
  ApprovalQueue, NetworksTable, PermissionStore, deriveStorageMacKey, macJsonStorage, memoryApprovalWindow, memoryJsonStorage, storageVersionLedger,
  type EvmNetwork, type EvmSigner, type PermissionsState, type StorageAreaLike,
} from '@anywalletkit/extension-kit'
import { BunkerLedgerError } from '@anywalletkit/extension-kit/bunker'
import { Keyring, type KeyringState } from '@anywalletkit/keyring'
import { WalletManagerEvm } from '@anywalletkit/wallet-evm'
import { connectTon, createBunker, createGuardedRouter, openLedger, protectAccount, safeAccounts, scanAccounts, sweep } from '../src/bunker.ts'

const PHRASE = derivationVectors.seeds['bip39-abandon-12']!
const ADDRESS = derivationVectors.vectors.evm['bip39-abandon-12']!.accounts[0]!.address
const SEALED = derivationVectors.vectors.evm['bip39-abandon-12']!.accounts[1]!.address
const SITE = 'https://dapp.example'
const OWN = 'chrome-extension://my-wallet'
const TON = `0:${'ab'.repeat(32)}`
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) }

function memoryArea(): StorageAreaLike & { items: Map<string, unknown> } {
  const items = new Map<string, unknown>()
  return {
    items,
    async get(keys) { const out: Record<string, unknown> = {}; for (const k of Array.isArray(keys) ? keys : [keys]) if (items.has(k)) out[k] = structuredClone(items.get(k)); return out },
    async set(o) { for (const [k, v] of Object.entries(o)) items.set(k, structuredClone(v)) },
    async remove(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) items.delete(k) },
  }
}

async function wallet() {
  const local = memoryArea()
  const macKey = await deriveStorageMacKey(new Uint8Array(32).fill(7))
  const key = async () => Uint8Array.from(macKey)
  const versions = storageVersionLedger({ manifest: memoryJsonStorage<unknown>(), mark: memoryJsonStorage<unknown>() })
  let state: KeyringState | null = null
  const secrets = new Map<string, string>()
  const raw = await Keyring.load({
    storage: { load: async () => state, save: async (s) => { state = structuredClone(s) } },
    secrets: { get: async (id) => secrets.get(id) ?? null, set: async (id, v) => { secrets.set(id, v) }, delete: async (id) => { secrets.delete(id) } },
    chains: { evm: { Manager: WalletManagerEvm, config: {} } },
  })
  const { accounts } = await raw.importMnemonic(PHRASE)
  const ledger = await openLedger(local, key, versions)
  const safe = safeAccounts(macJsonStorage<string[]>(memoryJsonStorage<unknown>(), { label: 'bunker-safe', key, versions }))
  const notices: string[] = []
  const { bunker, keyring } = createBunker(raw, {
    ledger, safe, ownOrigin: OWN,
    isSealedDestination: async (_chain, address) => address === SEALED && !ledger.isExposed('eip155:1', address),
    isFullSweep: async (s) => s.amount === 1000n,
    notify: (rule) => { notices.push(rule) },
  })
  const store = new PermissionStore(memoryJsonStorage<PermissionsState>())
  const window = memoryApprovalWindow()
  const approvals = new ApprovalQueue(window)
  const events: Array<[string, string, unknown]> = []
  const signer: EvmSigner = { signMessage: async () => '0xmessage', signTypedData: async () => '0xtyped', signTransaction: async () => '0xraw' }
  const { router, permissions } = createGuardedRouter(bunker, {
    permissions: store, networks: new NetworksTable(memoryJsonStorage<EvmNetwork[]>()), approvals,
    accounts: async () => [ADDRESS],
    rpc: async (_network, method) => (method === 'eth_getTransactionCount' ? '0x0' : null),
    emit: (origin, event, data) => { events.push([origin, event, data]) },
    signerFor: async () => ({ signer, dispose: () => undefined }),
  })
  return { local, key, versions, ledger, safe, bunker, keyring, account: accounts[0]!, store, permissions, router, window, approvals, events, notices }
}

describe('Bunker mode in an extension (the guide\'s code)', () => {
  it('an account outside the bunker connects and signs; the signature is in the signed ledger, which reloads', async () => {
    const w = await wallet()
    const connected = w.router.handle(SITE, 'eip155', 'eth_requestAccounts', undefined)
    await flush()
    w.approvals.resolve(w.window.opened[0]!.id, [ADDRESS])
    expect(await connected).toEqual([ADDRESS])
    const signed = w.router.handle(SITE, 'eip155', 'personal_sign', ['0x68656c6c6f', ADDRESS])
    await flush()
    w.approvals.resolve(w.window.opened[1]!.id, null)
    expect(await signed).toBe('0xmessage')
    expect(w.ledger.entries('eip155:1', ADDRESS).map((e) => e.reason)).toEqual(['message'])
    const again = await openLedger(w.local, w.key, w.versions)
    expect(again.isExposed('eip155:1', ADDRESS)).toBe(true)
    // An edited journal is refused, never read as empty.
    const stored = w.local.items.get('my-wallet.bunker-ledger') as { value: ExposureEntry[] }
    w.local.items.set('my-wallet.bunker-ledger', { ...stored, value: [] })
    await expect(openLedger(w.local, w.key, w.versions)).rejects.toBeInstanceOf(BunkerLedgerError)
  })

  it('a protected account: hidden from the site it was connected to, signs nothing but the sweep, and has a way out', async () => {
    const w = await wallet()
    await w.store.grant(SITE, [ADDRESS], 'eip155:1')
    await protectAccount(w.bunker, w.safe, w.store, { chain: 'eip155:1', address: ADDRESS }, (origin, event, data) => { w.events.push([origin, event, data]) })
    expect(w.events).toEqual([[SITE, 'accountsChanged', []]])
    expect(await w.router.handle(SITE, 'eip155', 'eth_accounts', undefined)).toEqual([])
    await expect(w.router.handle(SITE, 'eip155', 'personal_sign', ['0x68656c6c6f', ADDRESS])).rejects.toMatchObject({ code: 4100 })

    // Its keyring account refuses a message, whoever asks the keyring for it.
    await expect(w.keyring.withAccount(w.account.id, 'evm', (a) => a.sign('hello'))).rejects.toMatchObject({ name: 'BunkerViolationError', rule: 'off-chain-signature' })
    await expect(sweep(w.bunker, w.keyring, w.account.id, SEALED, 999n)).rejects.toMatchObject({ rule: 'partial-spend' })
    await expect(sweep(w.bunker, w.keyring, w.account.id, SITE, 1000n)).rejects.toMatchObject({ rule: 'unsealed-destination' })
    expect(w.ledger.entries()).toEqual([])

    // The full sweep passes the rules and is recorded before the account signs. This wallet has no RPC,
    // so the send itself then fails: the key stays marked exposed, never the other way round.
    const sent = await sweep(w.bunker, w.keyring, w.account.id, SEALED, 1000n).catch((e: unknown) => e)
    expect(sent).not.toBeInstanceOf(BunkerViolationError)
    expect(w.ledger.entries('eip155:1', ADDRESS).map((e) => e.reason)).toEqual(['transaction'])

    await w.safe.release({ chain: 'eip155:1', address: ADDRESS })
    expect(await w.router.handle(SITE, 'eip155', 'eth_accounts', undefined)).toEqual([ADDRESS])
    expect(typeof (await w.keyring.withAccount(w.account.id, 'evm', (a) => a.sign('hello')))).toBe('string')
  })

  it('a list of protected accounts that does not verify protects every account, until the wallet writes it again', async () => {
    const inner = memoryJsonStorage<unknown>()
    const macKey = await deriveStorageMacKey(new Uint8Array(32).fill(7))
    const safe = safeAccounts(macJsonStorage<string[]>(inner, { label: 'bunker-safe', key: async () => Uint8Array.from(macKey) }))
    const account = { chain: 'eip155:1', address: ADDRESS }
    expect(await safe.isProtected(account)).toBe(false)
    await safe.protect(account)
    expect(await safe.isProtected({ chain: 'eip155:8453', address: ADDRESS.toLowerCase() })).toBe(true)
    inner.value = { ...(inner.value as object), value: [] } // edited on disk
    expect(await safe.isProtected({ chain: 'eip155:1', address: SEALED })).toBe(true)
    await expect(safe.release(account)).rejects.toThrow(/cannot be read/)
    await safe.reset([])
    expect(await safe.isProtected(account)).toBe(false)
  })

  it('TON Connect: the hand-out of the public key is recorded with the grant; a protected account is never connected', async () => {
    const w = await wallet()
    let replied = 0
    await connectTon(w.permissions, SITE, TON, async () => { replied++ })
    expect(replied).toBe(1)
    expect(w.ledger.entries('ton:-239', TON).map((e) => e.reason)).toEqual(['dapp-session'])
    await w.safe.protect({ chain: 'ton:-239', address: 'UQCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq5jh' }) // the same account, as the wallet shows it
    await expect(connectTon(w.permissions, 'https://other.example', TON, async () => { replied++ })).rejects.toMatchObject({ rule: 'dapp-request' })
    expect(replied).toBe(1)
    expect((await w.permissions.get(SITE))?.tonAccounts).toBeUndefined()
  })

  it('scan: sealed until the chain or the ledger says otherwise', async () => {
    const w = await wallet()
    const rpc = async (_network: EvmNetwork, _method: string, params: unknown[]) => (params[0] === ADDRESS ? '0x0' : '0x2')
    expect((await scanAccounts(w.bunker, w.keyring, new NetworksTable(memoryJsonStorage<EvmNetwork[]>()), rpc)).map((r) => [r.address, r.status, r.seedRooted])).toEqual([[ADDRESS, 'sealed', true]])
    await w.ledger.record({ chain: 'eip155:10', address: ADDRESS, reason: 'message', at: 1 })
    expect((await scanAccounts(w.bunker, w.keyring, new NetworksTable(memoryJsonStorage<EvmNetwork[]>()), rpc))[0]!.status).toBe('exposed')
    expect(w.ledger).toBeInstanceOf(ExposureLedger)
  })
})
