// The chain-neutral judge: the rules read a small request, not a kit WriteIntent, so a wallet that does not sign
// through the kit's policies (a browser extension) is held to the same rules. `bunkerPolicies` judges through it.
import { describe, expect, it } from 'vitest'
import { applyPolicies, type WriteIntent } from '@anywalletkit/kit'
import { createMockAccount } from '@anywalletkit/conformance'
import {
  BunkerViolationError, ExposureLedger, bunkerGate, bunkerPolicies, bunkerRequestOf, evmNonceProbe, exposureKey, exposureReasonOf, judgeBunker,
  type BunkerRequest, type BunkerRule, type ExposureEntry,
} from '../src/index.js'

const VAULT = '0x1111111111111111111111111111111111111111'
const SEALED = '0x2222222222222222222222222222222222222222'
const STRANGER = '0x3333333333333333333333333333333333333333'
const isSealedDestination = (_chain: string, address: string) => address.toLowerCase() === SEALED
const base = { chain: 'eip155:1', from: VAULT }
const rule = async (request: BunkerRequest, isFullSweep?: () => boolean) => (await judgeBunker(request, { isSealedDestination, ...(isFullSweep ? { isFullSweep } : {}) }))?.rule

describe('judgeBunker', () => {
  it('names the rule each request of a protected account breaks', async () => {
    expect(await rule({ ...base, kind: 'message' })).toBe('off-chain-signature')
    expect(await rule({ ...base, kind: 'typed-data' })).toBe('off-chain-signature')
    expect(await rule({ ...base, kind: 'other' })).toBe('not-a-sweep')
    expect(await rule({ ...base, kind: 'send' })).toBe('unknown-destination')
    expect(await rule({ ...base, kind: 'send', destinations: [] })).toBe('unknown-destination')
    expect(await rule({ ...base, kind: 'send', destinations: [SEALED], destinationUnknown: true })).toBe('unknown-destination')
    expect(await rule({ ...base, kind: 'send', destinations: [SEALED, STRANGER] }, () => true)).toBe('unsealed-destination')
    expect(await rule({ ...base, kind: 'send', destinations: [SEALED] })).toBe('partial-spend') // no sweep check: every send is partial
    expect(await rule({ ...base, kind: 'send', destinations: [SEALED] }, () => false)).toBe('partial-spend')
  })

  it('lets one thing through: a full sweep to a sealed address, started in the wallet', async () => {
    expect(await rule({ ...base, kind: 'send', destinations: [SEALED] }, () => true)).toBeUndefined()
  })

  it('refuses whatever a site asks for, a full sweep included, and every connection', async () => {
    expect(await rule({ ...base, kind: 'send', destinations: [SEALED], dapp: true }, () => true)).toBe('dapp-request')
    expect(await rule({ ...base, kind: 'message', dapp: true })).toBe('dapp-request')
    expect(await rule({ ...base, kind: 'session' })).toBe('dapp-request')
  })

  it("says what an 'other' request was, when told", async () => {
    const refused = await judgeBunker({ ...base, kind: 'other', what: 'swap' }, { isSealedDestination })
    expect(refused?.message).toContain("this one is 'swap'")
    expect((await judgeBunker({ ...base, kind: 'other' }, { isSealedDestination }))?.message).toContain("this one is 'other'")
  })

  it('maps a request kind to the way it exposes the key', () => {
    expect((['message', 'typed-data', 'send', 'other', 'session'] as const).map(exposureReasonOf)).toEqual(['message', 'typed-data', 'transaction', 'transaction', 'dapp-session'])
  })
})

describe('bunkerGate', () => {
  const setup = async (options: { protect?: boolean; mode?: 'enforce' | 'warn'; failing?: boolean; ledgerFailure?: 'refuse' | 'continue' } = {}) => {
    const saved: ExposureEntry[][] = []
    const ledger = await ExposureLedger.load({ load: async () => null, save: async (e) => { if (options.failing) throw new Error('disk full'); saved.push(e) } })
    const warnings: BunkerRule[] = []
    const errors: unknown[] = []
    const gate = bunkerGate(ledger, {
      protect: () => options.protect ?? true,
      isSealedDestination,
      isFullSweep: () => true,
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.ledgerFailure ? { ledgerFailure: options.ledgerFailure } : {}),
      onWarning: (r) => void warnings.push(r),
      onLedgerError: (e) => void errors.push(e),
      now: () => 7,
    })
    return { gate, ledger, saved, warnings, errors }
  }

  it('refuses before anything is recorded, and carries the request on the error', async () => {
    const { gate, ledger } = await setup()
    const request: BunkerRequest = { ...base, kind: 'message' }
    const error = await gate.admit(request).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BunkerViolationError)
    expect(error).toMatchObject({ rule: 'off-chain-signature', request, intent: undefined })
    expect(ledger.isExposed('eip155:1', VAULT)).toBe(false)
  })

  it('records what passes, with the reason of its kind', async () => {
    const { gate, saved } = await setup()
    await gate.admit({ ...base, kind: 'send', destinations: [SEALED] })
    expect(saved.at(-1)).toEqual([{ chain: 'eip155:1', address: VAULT, reason: 'transaction', at: 7 }])
    const open = await setup({ protect: false })
    await open.gate.admit({ chain: 'ton:-239', from: 'UQCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq5jh', kind: 'session' })
    expect(open.saved.at(-1)?.[0]).toMatchObject({ reason: 'dapp-session' })
  })

  it("'judge' decides without throwing or recording; an account that is not protected breaks no rule", async () => {
    const { gate, ledger } = await setup()
    expect(await gate.judge({ ...base, kind: 'other' })).toMatchObject({ guarded: true, refusal: { rule: 'not-a-sweep' } })
    expect(ledger.entries()).toEqual([])
    const open = await setup({ protect: false })
    expect(await open.gate.judge({ ...base, kind: 'other', dapp: true })).toEqual({ guarded: false, refusal: undefined })
  })

  it("'warn' tells the app and lets the request through", async () => {
    const { gate, warnings, ledger } = await setup({ mode: 'warn' })
    await gate.admit({ ...base, kind: 'typed-data', dapp: true })
    expect(warnings).toEqual(['dapp-request'])
    expect(ledger.entries('eip155:1', VAULT).map((e) => e.reason)).toEqual(['typed-data'])
  })

  it('a ledger that cannot be saved: refused by default, and always for a protected account under enforce', async () => {
    const sweep: BunkerRequest = { ...base, kind: 'send', destinations: [SEALED] }
    await expect((await setup({ protect: false, failing: true })).gate.admit(sweep)).rejects.toThrow('disk full')
    const guarded = await setup({ failing: true, ledgerFailure: 'continue' })
    await expect(guarded.gate.admit(sweep)).rejects.toThrow('disk full')
    expect(guarded.errors).toHaveLength(0)
    const open = await setup({ protect: false, failing: true, ledgerFailure: 'continue' })
    await open.gate.admit(sweep)
    expect(open.errors).toHaveLength(1)
    const warned = await setup({ mode: 'warn', failing: true, ledgerFailure: 'continue' })
    await warned.gate.admit({ ...base, kind: 'message' })
    expect(warned.errors).toHaveLength(1)
  })
})

describe('bunkerPolicies judges through the same rules', () => {
  it('a kit write maps to the request the rules read', async () => {
    const seen: WriteIntent[] = []
    const ledger = await ExposureLedger.load()
    const mock = createMockAccount({ chain: 'eip155:1', address: VAULT, signTypedData: true })
    const account = applyPolicies(mock, bunkerPolicies(ledger, { protect: () => false, isSealedDestination, inner: { confirm: (intent) => { seen.push(intent); return true } } }), 'eip155:1')
    await account.sign('Sign in to example.org')
    await account.sendTransaction({ to: SEALED, value: 5n })
    await account.sendTransaction({ to: STRANGER, value: 0n, data: `0x095ea7b3${STRANGER.slice(2).padStart(64, '0')}${'f'.repeat(64)}` })
    expect(seen.map(bunkerRequestOf)).toMatchObject([
      { kind: 'message', chain: 'eip155:1', from: VAULT },
      { kind: 'send', destinations: [SEALED], destinationUnknown: false },
      { kind: 'other', what: 'approval' },
    ])
    expect(seen.map(bunkerRequestOf).some((r) => r.dapp !== undefined)).toBe(false)
  })

  it('a refusal from the policies carries both the request and the kit intent', async () => {
    const ledger = await ExposureLedger.load()
    const account = applyPolicies(createMockAccount({ chain: 'eip155:1', address: VAULT }), bunkerPolicies(ledger, { protect: () => true, isSealedDestination }), 'eip155:1')
    const error = await account.sendTransaction({ to: STRANGER, value: 1n }).catch((e: unknown) => e) as BunkerViolationError
    expect(error).toBeInstanceOf(BunkerViolationError)
    expect(error.rule).toBe('unsealed-destination')
    expect(error.request).toMatchObject({ kind: 'send', from: VAULT, destinations: [STRANGER] })
    expect(error.intent).toMatchObject({ method: 'sendTransaction', from: VAULT })
  })
})

describe('exposureKey: one key for every spelling of an address', () => {
  const RAW = `0:${'ab'.repeat(32)}`
  it('TON: raw, bounceable and non-bounceable name one account', () => {
    const key = exposureKey('ton:-239', RAW)
    expect(key).toBe(`ton:${RAW}`)
    expect(exposureKey('ton:-239', 'EQCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq8Uk')).toBe(key)
    expect(exposureKey('ton:-239', 'UQCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq5jh')).toBe(key)
    expect(exposureKey('ton:-239', RAW.toUpperCase())).toBe(key)
    expect(exposureKey('ton:-3', 'Ef8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDyjR')).toBe(`ton:-1:${'0f'.repeat(32)}`)
    expect(exposureKey('ton:-239', 'not an address')).toBe('ton:not an address')
  })

  it('Tron: base58 and hex name one account', () => {
    const key = exposureKey('tron:0x2b6653dc', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t')
    expect(key).toBe('tron:41a614f803b6fd780986a42c78ec9c7f77e6ded13c')
    expect(exposureKey('tron:0x2b6653dc', '41A614F803B6FD780986A42C78EC9C7F77E6DED13C')).toBe(key)
    expect(exposureKey('tron:0x2b6653dc', '0x41a614f803b6fd780986a42c78ec9c7f77e6ded13c')).toBe(key)
    expect(exposureKey('tron:0x2b6653dc', 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8')).not.toBe(key)
  })

  it('an exposure recorded under one spelling is found under the other', async () => {
    const ledger = await ExposureLedger.load()
    await ledger.record({ chain: 'ton:-239', address: RAW, reason: 'dapp-session', at: 1 })
    expect(ledger.isExposed('ton:-239', 'UQCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq5jh')).toBe(true)
  })
})

describe('evmNonceProbe with no network to ask', () => {
  it('cannot tell: an empty list is not "nothing signed anywhere"', async () => {
    expect(await evmNonceProbe([], async () => '0x0')({ chain: 'eip155:1', address: VAULT, seedRooted: true })).toBeUndefined()
  })
})
