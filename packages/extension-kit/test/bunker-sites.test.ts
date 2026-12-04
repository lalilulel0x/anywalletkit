// Bunker adapter: a protected account is invisible to sites, on every provider surface the kit has.
//
// EVM goes through the request router (eth_accounts, eth_requestAccounts, wallet_getPermissions,
// wallet_requestPermissions, the signing methods, the events). Solana, TON Connect, Tron, Bitcoin and NEAR
// providers are the wallet's own code; what they may show a site is what the permission store hands them, so the
// store's Bunker view is their surface.
import { describe, expect, it } from 'vitest'
import { BunkerViolationError } from '@anywalletkit/bunker'
import { CHAIN_ACCOUNT_KEYS, PermissionStore, ReviewDeclined, memoryJsonStorage, toRelayError, type ChainAccountsKey, type OriginPermission, type PermissionsState } from '../src/index.js'
import { BUNKER_PERMISSION_CHAINS, type PermissionKey } from '../src/bunker/index.js'
import { A, B, SITE, bunkerFor, flush, routerHarness } from './bunker-setup.js'

const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => toRelayError(e))
const refusal = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a refusal') }, (e: unknown) => e as BunkerViolationError)

/** One account per list, and a second one that stays outside the bunker. The TON account is stored the way TON Connect names it. */
const TON_RAW = `0:${'ab'.repeat(32)}`
const TON_FRIENDLY = 'UQCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq5jh'
const SAFE: Record<ChainAccountsKey, string> = {
  solanaAccounts: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
  tonAccounts: TON_RAW,
  tronAccounts: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  btcAccounts: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
  nearAccounts: 'a'.repeat(64),
}
const OPEN: Record<ChainAccountsKey, string> = {
  solanaAccounts: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T',
  tonAccounts: `0:${'cd'.repeat(32)}`,
  tronAccounts: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
  btcAccounts: 'bc1q9vza2e8x573nczrlzms0wvx3gsqjx7vavgkx0l',
  nearAccounts: 'b'.repeat(64),
}

describe('EVM: the request router', () => {
  const typed = { domain: { name: 'X', version: '1', chainId: 1 }, types: { M: [{ name: 'v', type: 'uint256' }] }, message: { v: '7' }, primaryType: 'M' }

  it('a site that was connected to an account stops seeing it once it is protected, and sees it again once it is not', async () => {
    const made = await bunkerFor()
    const h = routerHarness(made.bunker)
    await h.store.grant(SITE, [A], 'eip155:1')
    expect(await h.ask('eth_accounts')).toEqual([A])

    made.protect('eip155:1', A) // the wallet's own screen
    expect(await h.ask('eth_accounts')).toEqual([])
    expect(await h.ask('wallet_getPermissions')).toEqual([])
    // The chain it is on, and reads, are answered as for any site.
    expect(await h.ask('eth_chainId')).toBe('0x1')

    made.release('eip155:1', A) // the way out: the wallet's own call, nothing else
    expect(await h.ask('eth_accounts')).toEqual([A])
    expect((await h.ask('wallet_getPermissions') as Array<{ caveats: Array<{ value: string[] }> }>)[0]!.caveats[0]!.value).toEqual([A])
  })

  it('a signing request for a protected account is answered exactly as for a site that never connected: no sheet, no key', async () => {
    const made = await bunkerFor()
    const h = routerHarness(made.bunker)
    await h.store.grant(SITE, [A], 'eip155:1')
    made.protect('eip155:1', A)
    const stranger = routerHarness((await bunkerFor()).bunker) // a site with no grant at all
    for (const [method, params] of [
      ['personal_sign', ['0x68656c6c6f', A]],
      ['eth_signTypedData_v4', [A, JSON.stringify(typed)]],
      ['eth_sendTransaction', [{ from: A, to: B, value: '0x1' }]],
    ] as const) {
      const answered = await failure(h.ask(method, params))
      expect(answered, method).toMatchObject({ code: 4100 })
      expect(answered, method).toEqual(await failure(stranger.ask(method, params)))
    }
    await flush()
    expect(h.window.opened).toEqual([])
    expect(h.contexts).toEqual([])
    expect(made.ledger.entries()).toEqual([])
  })

  it('eth_requestAccounts and wallet_requestPermissions never connect a protected account, whatever the sheet answers', async () => {
    const made = await bunkerFor()
    made.protect('eip155:1', A)
    const h = routerHarness(made.bunker)
    for (const method of ['eth_requestAccounts', 'wallet_requestPermissions']) {
      const asked = h.ask(method, method === 'wallet_requestPermissions' ? [{ eth_accounts: {} }] : undefined)
      asked.catch(() => undefined)
      await flush()
      // The sheet is not offered the protected account…
      expect(h.window.opened.at(-1)).toMatchObject({ kind: 'connect', payload: { accounts: [] } })
      // …and an answer that names it anyway connects nothing.
      h.approvals.resolve(h.window.opened.at(-1)!.id, [A])
      await expect(asked).rejects.toBeInstanceOf(ReviewDeclined)
    }
    expect(await h.store.get(SITE)).toBeNull()
    expect(h.events).toEqual([])
  })

  it('with two accounts, the site sees and connects the one outside the bunker only', async () => {
    const made = await bunkerFor()
    made.protect('eip155:1', A)
    const h = routerHarness(made.bunker, { accounts: () => [A, B] })
    const asked = h.ask('eth_requestAccounts')
    await flush()
    expect(h.window.opened[0]).toMatchObject({ payload: { accounts: [B] } })
    h.approvals.resolve(h.window.opened[0]!.id, [A, B])
    expect(await asked).toEqual([B])
    expect(h.events).toEqual([[SITE, 'connect', { chainId: '0x1' }], [SITE, 'accountsChanged', [B]]])
    expect((await h.store.get(SITE))!.accounts).toEqual([B])

    // A grant from before the account was protected holds both: the site still gets one.
    await h.store.grant(SITE, [A], 'eip155:1')
    expect((await h.store.get(SITE))!.accounts).toEqual([A, B])
    expect(await h.ask('eth_accounts')).toEqual([B])
    // Asked to sign with the protected one, it is told what it is told for an address it was never granted.
    const never = '0x00000000000000000000000000000000000000Aa'
    const hidden = await failure(h.ask('personal_sign', ['0x68656c6c6f', A]))
    expect(hidden).toMatchObject({ code: 4100 })
    expect(hidden).toEqual(await failure(h.ask('personal_sign', ['0x68656c6c6f', never])))
    expect(await failure(h.ask('eth_sendTransaction', [{ from: A, to: B }]))).toEqual(await failure(h.ask('eth_sendTransaction', [{ from: never, to: B }])))
    expect(await h.call('personal_sign', ['0x68656c6c6f', B])).toBe('0xmessage')
  })

  it('the account list alone hides a protected account, in any spelling of the address', async () => {
    const made = await bunkerFor()
    made.protect('eip155:1', A)
    expect(await made.bunker.accounts(async () => [A.toLowerCase(), B])()).toEqual([B])
    made.release('eip155:8453', A.toUpperCase().replace('0X', '0x'))
    expect(await made.bunker.accounts(async () => [A, B])()).toEqual([A, B])
  })
})

describe('Solana, TON Connect, Tron, Bitcoin, NEAR: the permission store as sites see it', () => {
  const setup = async () => {
    const made = await bunkerFor()
    const raw = memoryJsonStorage<PermissionsState>()
    const store = new PermissionStore(raw)
    await store.grant(SITE, [A, B], 'eip155:1')
    for (const key of CHAIN_ACCOUNT_KEYS) await store.connectChain(SITE, key, [SAFE[key], OPEN[key]], 'eip155:1')
    const view = made.bunker.permissions(store)
    const protectAll = () => {
      made.protect('eip155:1', A)
      for (const key of CHAIN_ACCOUNT_KEYS) made.protect(BUNKER_PERMISSION_CHAINS[key], SAFE[key])
    }
    return { ...made, raw, store, view, protectAll }
  }

  it.each(CHAIN_ACCOUNT_KEYS)('%s: a protected account is in no list a site-facing reader gets', async (key) => {
    const h = await setup()
    expect((await h.view.get(SITE))![key]).toEqual([SAFE[key], OPEN[key]])
    h.protect(BUNKER_PERMISSION_CHAINS[key], SAFE[key])
    expect((await h.view.get(SITE))![key]).toEqual([OPEN[key]])
    expect((await h.view.list())[0]![key]).toEqual([OPEN[key]])
    // The other lists are untouched, and the stored grant is not rewritten.
    expect((await h.view.get(SITE))!.accounts).toEqual([A, B])
    expect(h.raw.value![SITE]![key]).toEqual([SAFE[key], OPEN[key]])
    h.release(BUNKER_PERMISSION_CHAINS[key], SAFE[key])
    expect((await h.view.get(SITE))![key]).toEqual([SAFE[key], OPEN[key]])
  })

  it.each(CHAIN_ACCOUNT_KEYS)('%s: a connection that names a protected account is refused, nothing stored, nothing recorded', async (key) => {
    const h = await setup()
    h.protect(BUNKER_PERMISSION_CHAINS[key], SAFE[key])
    const before = structuredClone(h.raw.value)
    const error = await refusal(h.view.connectChain('https://other.example', key, [OPEN[key], SAFE[key]], 'eip155:1'))
    expect(error).toBeInstanceOf(BunkerViolationError)
    expect(error.rule).toBe('dapp-request')
    expect(error.request).toMatchObject({ kind: 'session', chain: BUNKER_PERMISSION_CHAINS[key], from: SAFE[key] })
    expect(h.raw.value).toEqual(before)
    expect(h.ledger.entries()).toEqual([]) // not even the account outside the bunker: no session was made
    // The account outside the bunker connects.
    expect((await h.view.connectChain('https://other.example', key, [OPEN[key]], 'eip155:1'))[key]).toEqual([OPEN[key]])
  })

  it('TON: the account is hidden whichever way its address is spelled', async () => {
    const h = await setup()
    h.protect('ton:-239', TON_FRIENDLY) // the wallet knows it by its friendly form; TON Connect stored the raw one
    expect((await h.view.get(SITE))!.tonAccounts).toEqual([OPEN.tonAccounts])
    expect((await refusal(h.view.connectChain(SITE, 'tonAccounts', ['EQCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq8Uk'], 'eip155:1'))).rule).toBe('dapp-request')
  })

  it('EVM grants written through the view: connect, grant and the deprecated setAccountsEverywhere refuse a protected account', async () => {
    const h = await setup()
    h.protect('eip155:1', A)
    expect((await refusal(h.view.grant('https://other.example', [A], 'eip155:1'))).rule).toBe('dapp-request')
    expect((await refusal(h.view.connect('https://other.example', [B, A], 'eip155:8453'))).rule).toBe('dapp-request')
    expect((await refusal(h.view.setAccountsEverywhere([A]))).rule).toBe('dapp-request')
    expect(await h.store.get('https://other.example')).toBeNull()
    expect((await h.view.grant('https://other.example', [B], 'eip155:1')).accounts).toEqual([B])
    // What a write returns is what the site may see, too.
    expect((await h.view.setChain(SITE, 'eip155:10'))!.accounts).toEqual([B])
    expect((await h.view.setAccountsEverywhere([B])).every((p) => !p.accounts.includes(A))).toBe(true)
  })

  it('an origin whose grant holds only protected accounts reads as not connected', async () => {
    const h = await setup()
    await h.store.connect('https://only.example', [A], 'eip155:1')
    await h.store.connectChain('https://only.example', 'tonAccounts', [TON_RAW], 'eip155:1')
    h.protectAll()
    expect(await h.view.get('https://only.example')).toBeNull()
    expect((await h.view.list()).map((p) => p.origin)).toEqual([SITE])
    expect(await h.view.setChain('https://only.example', 'eip155:10')).toBeNull()
    const seen = (await h.view.get(SITE))!
    expect(seen.accounts).toEqual([B])
    for (const key of CHAIN_ACCOUNT_KEYS) expect(seen[key]).toEqual([OPEN[key]])
  })

  it('a change listener is told what the site may see', async () => {
    const h = await setup()
    h.protectAll()
    const told: Array<[string, OriginPermission | null]> = []
    h.view.onChange((origin, permission) => { told.push([origin, permission]) })
    await h.store.setChain(SITE, 'eip155:10')
    await h.store.connect('https://only.example', [A], 'eip155:1')
    await flush()
    expect(told.map(([origin, p]) => [origin, p?.accounts ?? null, p?.tonAccounts ?? null])).toEqual([[SITE, [B], [OPEN.tonAccounts]], ['https://only.example', null, null]])
  })

  it('a listener that throws does not silence the changes after it', async () => {
    const h = await setup()
    const told: string[] = []
    h.view.onChange((origin) => { told.push(origin); if (told.length === 1) throw new Error('listener bug') })
    await h.store.setChain(SITE, 'eip155:10')
    await h.store.setChain(SITE, 'eip155:1')
    await flush()
    expect(told).toEqual([SITE, SITE])
  })

  it('disconnecting goes to the store as it is', async () => {
    const h = await setup()
    h.protectAll()
    await h.view.disconnectChain(SITE, 'tonAccounts')
    expect(h.raw.value![SITE]!.tonAccounts).toBeUndefined()
    await h.view.disconnect(SITE)
    expect(h.raw.value![SITE]).toBeUndefined()
  })

  it('the view shows nothing of the store behind it', async () => {
    const h = await setup()
    h.protectAll()
    const view = h.view as unknown as Record<string, unknown>
    expect(h.view).toBeInstanceOf(PermissionStore)
    expect(Object.keys(view)).toEqual([])
    expect(view._state).toBeUndefined()
    expect(view.storage).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(view, '_state')).toBeUndefined()
    expect(JSON.stringify(view)).toBe('{}')
    expect(() => { view.get = () => null }).toThrow(TypeError)
    expect(await Promise.resolve(h.view)).toBe(h.view) // not a thenable
  })

  it('hiddenGrants: what the wallet\'s own screen shows, and which pages to tell', async () => {
    const h = await setup()
    expect(await h.bunker.hiddenGrants(h.store)).toEqual([])
    h.protectAll()
    const found = await h.bunker.hiddenGrants(h.store)
    expect(found).toHaveLength(6)
    expect(found.map((g) => g.key).sort()).toEqual((['accounts', ...CHAIN_ACCOUNT_KEYS] satisfies PermissionKey[]).sort())
    expect(found.find((g) => g.key === 'accounts')).toEqual({ origin: SITE, key: 'accounts', accounts: [A] })
    expect(found.find((g) => g.key === 'tonAccounts')).toEqual({ origin: SITE, key: 'tonAccounts', accounts: [TON_RAW] })
  })

  it('a predicate that throws shows nothing: the request fails, a listener is told nothing', async () => {
    const made = await bunkerFor({ protect: () => { throw new Error('safe list unreadable') } })
    const store = new PermissionStore(memoryJsonStorage<PermissionsState>())
    await store.grant(SITE, [A], 'eip155:1')
    const view = made.bunker.permissions(store)
    await expect(view.get(SITE)).rejects.toThrow('safe list unreadable')
    await expect(made.bunker.accounts(async () => [A])()).rejects.toThrow('safe list unreadable')
    const told: unknown[] = []
    view.onChange((...args) => { told.push(args) })
    await store.setChain(SITE, 'eip155:10')
    await flush()
    expect(told).toEqual([])
  })
})
