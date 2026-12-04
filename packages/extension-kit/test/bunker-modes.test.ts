// Bunker adapter: `warn` mode never blocks, and no state of Bunker mode can lock funds.
import { describe, expect, it } from 'vitest'
import { BunkerViolationError, ExposureLedger } from '@anywalletkit/bunker'
import { createMockAccount } from '@anywalletkit/conformance'
import { CHAIN_ACCOUNT_KEYS, PermissionStore, memoryJsonStorage, type PermissionsState } from '../src/index.js'
import { BUNKER_PERMISSION_CHAINS, extensionBunker } from '../src/bunker/index.js'
import { A, B, SEALED, SITE, WALLET, bunkerFor, flush, routerHarness } from './bunker-setup.js'

const ROUTER = '0x1111111254EEB25477B68fb85Ed929f73A960582'
const TON_RAW = `0:${'ab'.repeat(32)}`
const typed = { domain: { name: 'X', version: '1', chainId: 1 }, types: { M: [{ name: 'v', type: 'uint256' }] }, message: { v: '7' }, primaryType: 'M' }
const refusal = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a refusal') }, (e: unknown) => e as BunkerViolationError)

describe("'warn' mode never blocks", () => {
  it('a protected account signs everything at its keyring account; the wallet is told each rule', async () => {
    const h = await bunkerFor({ mode: 'warn' })
    h.protect('eip155:1', A)
    const mock = createMockAccount({ chain: 'eip155:1', address: A, signTypedData: true })
    const account = h.bunker.account(mock) as typeof mock & { signTypedData(t: unknown): Promise<string> }
    await account.sign('hello')
    await account.signTypedData(typed)
    await account.sendTransaction({ to: ROUTER, value: 1n, data: '0x12aa3caf' })
    await account.sendTransaction({ value: 1n })
    await account.transfer({ recipient: SEALED, amount: 1n })
    expect(h.warnings.map((w) => w.rule)).toEqual(['off-chain-signature', 'off-chain-signature', 'unsealed-destination', 'unknown-destination', 'partial-spend'])
    expect(mock.calls.filter((c) => ['sign', 'signTypedData', 'sendTransaction', 'transfer'].includes(c.method))).toHaveLength(5)
    expect(h.ledger.entries('eip155:1', A).map((e) => e.reason)).toEqual(['message', 'typed-data', 'transaction'])
    expect(h.bunker.mode).toBe('warn')
  })

  it('a protected account stays visible to sites, connects and signs for them; the wallet is told', async () => {
    const h = await bunkerFor({ mode: 'warn' })
    h.protect('eip155:1', A)
    const r = routerHarness(h.bunker)
    const asked = r.ask('eth_requestAccounts')
    await flush()
    expect(r.window.opened[0]).toMatchObject({ payload: { accounts: [A] } })
    r.approvals.resolve(r.window.opened[0]!.id, [A])
    expect(await asked).toEqual([A])
    expect(await r.ask('eth_accounts')).toEqual([A])
    expect(await r.call('personal_sign', ['0x68656c6c6f', A])).toBe('0xmessage')
    expect(await r.call('eth_signTypedData_v4', [A, JSON.stringify(typed)])).toBe('0xtyped')
    expect(await r.call('eth_sendTransaction', [{ from: A, to: B, value: '0x1' }])).toBe(`0x${'ab'.repeat(32)}`)
    // The connection, then each signature: a site asked.
    expect(h.warnings.map((w) => [w.rule, w.request.kind])).toEqual([['dapp-request', 'session'], ['dapp-request', 'message'], ['dapp-request', 'typed-data'], ['dapp-request', 'send']])
    expect(r.order).toHaveLength(3)
  })

  it('every list of a grant is shown and connectable; a key-exposing connection is still recorded', async () => {
    const h = await bunkerFor({ mode: 'warn' })
    const store = new PermissionStore(memoryJsonStorage<PermissionsState>())
    const view = h.bunker.permissions(store)
    const address = { solanaAccounts: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk', tonAccounts: TON_RAW, tronAccounts: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', btcAccounts: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', nearAccounts: 'a'.repeat(64) }
    for (const key of CHAIN_ACCOUNT_KEYS) {
      h.protect(BUNKER_PERMISSION_CHAINS[key], address[key])
      expect((await view.connectChain(SITE, key, [address[key]], 'eip155:1'))[key]).toEqual([address[key]])
    }
    expect(Object.keys((await view.get(SITE))!).filter((k) => k.endsWith('Accounts')).sort()).toEqual([...CHAIN_ACCOUNT_KEYS].sort())
    expect(h.warnings.map((w) => w.rule)).toEqual(CHAIN_ACCOUNT_KEYS.map(() => 'dapp-request'))
    expect(h.ledger.entries().map((e) => e.reason)).toEqual(['dapp-session', 'dapp-session'])
    expect(await h.bunker.hiddenGrants(store)).toHaveLength(5) // still listed for the wallet's own screen
  })

  it('check() resolves; with ledgerFailure "continue" not even a broken ledger blocks', async () => {
    const h = await bunkerFor({ mode: 'warn', ledgerFailure: 'continue' })
    h.protect('eip155:1', A)
    await expect(h.bunker.check({ kind: 'other', what: 'swap', chain: 'eip155:1', from: A })).resolves.toBeUndefined()
    await expect(h.bunker.check({ kind: 'session', chain: 'eip155:1', from: A })).resolves.toBeUndefined()
    h.storage.fail = true
    const mock = createMockAccount({ chain: 'eip155:1', address: A })
    await h.bunker.account(mock).sign('hello')
    const r = routerHarness(h.bunker)
    await r.store.grant(SITE, [A], 'eip155:1')
    expect(await r.call('eth_sendTransaction', [{ from: A, to: B, value: '0x1' }])).toBe(`0x${'ab'.repeat(32)}`)
    expect(h.ledgerErrors).toHaveLength(2)
    expect(h.warnings.map((w) => w.rule)).toEqual(['not-a-sweep', 'dapp-request', 'off-chain-signature', 'dapp-request'])
    expect(h.ledger.isExposed('eip155:1', A)).toBe(true) // known in memory all the same
  })
})

describe('a wallet that only warns needs no sealed-address check', () => {
  it("'warn' without isSealedDestination: a send is reported and goes through, at the keyring account and at the signer", async () => {
    const warnings: string[] = []
    const ledger = await ExposureLedger.load()
    const bunker = extensionBunker(ledger, { protect: () => true, mode: 'warn', own: (origin) => origin === WALLET, onWarning: (rule) => void warnings.push(rule) })
    const mock = createMockAccount({ chain: 'eip155:1', address: A })
    await bunker.account(mock).transfer({ recipient: SEALED, amount: 5n })
    expect(mock.sent).toHaveLength(1)
    const r = routerHarness(bunker)
    expect(await r.own('eth_sendTransaction', [{ from: A, to: SEALED, value: '0x5' }])).toBe(`0x${'ab'.repeat(32)}`)
    expect(warnings).toEqual(['unsealed-destination', 'unsealed-destination'])
  })

  it("'enforce' without it fails closed: no send of a protected account passes", async () => {
    const ledger = await ExposureLedger.load()
    const bunker = extensionBunker(ledger, { protect: () => true, isFullSweep: () => true, own: (origin) => origin === WALLET })
    const mock = createMockAccount({ chain: 'eip155:1', address: A })
    expect((await refusal(bunker.account(mock).transfer({ recipient: SEALED, amount: 5n }))).rule).toBe('unsealed-destination')
    expect((await refusal(routerHarness(bunker).own('eth_sendTransaction', [{ from: A, to: SEALED, value: '0x5' }]))).rule).toBe('unsealed-destination')
    expect((await refusal(bunker.check({ kind: 'send', chain: 'eip155:1', from: A, destinations: [SEALED] }))).rule).toBe('unsealed-destination')
    expect(mock.sent).toHaveLength(0)
    expect(ledger.entries()).toEqual([])
  })
})

describe('a way out: nothing here can lock funds', () => {
  it("the wallet's own call takes the account out of the bunker; from then on it signs, connects and sends as any other", async () => {
    const h = await bunkerFor()
    h.protect('eip155:1', A)
    const mock = createMockAccount({ chain: 'eip155:1', address: A })
    const account = h.bunker.account(mock)
    expect((await refusal(account.transfer({ recipient: B, amount: 5n }))).rule).toBe('unsealed-destination')
    const r = routerHarness(h.bunker)
    await r.store.grant(SITE, [A], 'eip155:1')
    expect(await r.ask('eth_accounts')).toEqual([])

    h.release('eip155:1', A)
    await account.transfer({ recipient: B, amount: 5n }) // the same guarded account object, no restart
    expect(mock.sent).toHaveLength(1)
    expect(await r.ask('eth_accounts')).toEqual([A])
    expect(await r.call('personal_sign', ['0x68656c6c6f', A])).toBe('0xmessage')
  })

  it('no request a site can make changes who is protected', async () => {
    const h = await bunkerFor()
    h.protect('eip155:1', A)
    const r = routerHarness(h.bunker)
    await r.store.grant(SITE, [A], 'eip155:1')
    for (const method of ['wallet_revokePermissions', 'wallet_getPermissions', 'eth_accounts', 'wallet_bunkerRelease', 'wallet_unprotect']) await r.ask(method, [{ eth_accounts: {} }]).catch(() => undefined)
    expect(await h.bunker.isProtected('eip155:1', A)).toBe(true)
    expect(await r.ask('eth_accounts')).toEqual([])
    // The site saw no grant, so its revoke touched nothing either.
    expect((await r.store.get(SITE))!.accounts).toEqual([A])
  })

  it('a ledger that cannot be saved: a protected account is refused, and out of the bunker it sends again', async () => {
    const h = await bunkerFor({ sweep: true, ledgerFailure: 'continue' })
    h.protect('eip155:1', A)
    h.storage.fail = true
    const mock = createMockAccount({ chain: 'eip155:1', address: A })
    const account = h.bunker.account(mock)
    await expect(account.transfer({ recipient: SEALED, amount: 5n })).rejects.toThrow('disk full') // fail closed
    expect(mock.sent).toHaveLength(0)
    h.release('eip155:1', A)
    await account.transfer({ recipient: SEALED, amount: 5n })
    expect(mock.sent).toHaveLength(1)
    expect(h.ledgerErrors).toHaveLength(1)
  })

  it('with the default ledgerFailure, a broken ledger refuses every signature until it is repaired, protected or not', async () => {
    const h = await bunkerFor()
    h.storage.fail = true
    const mock = createMockAccount({ chain: 'eip155:1', address: A })
    await expect(h.bunker.account(mock).sign('hello')).rejects.toThrow('disk full')
    h.storage.fail = false
    await h.bunker.account(mock).sign('hello')
    expect(h.storage.saved.at(-1)).toHaveLength(1)
  })
})
