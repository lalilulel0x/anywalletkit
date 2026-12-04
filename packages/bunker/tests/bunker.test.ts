import { describe, expect, it } from 'vitest'
import { applyPolicies, type WriteIntent } from '@anywalletkit/kit'
import { createMockAccount } from '@anywalletkit/conformance'
import { BunkerViolationError, ExposureLedger, bunkerPolicies, evmNonceProbe, exposureKey, nextSealedIndex, scanExposure, sealability, type ExposureEntry, type LedgerStorage } from '../src/index.js'

const VAULT = '0x1111111111111111111111111111111111111111'
const SEALED = '0x2222222222222222222222222222222222222222'
const STRANGER = '0x3333333333333333333333333333333333333333'
const sealedSet = new Set([SEALED.toLowerCase()])
const isSealedDestination = (_chain: string, address: string) => sealedSet.has(address.toLowerCase())

const memory = (): LedgerStorage & { saved: ExposureEntry[][] } => {
  const saved: ExposureEntry[][] = []
  return { saved, load: async () => saved.at(-1) ?? null, save: async (entries) => void saved.push(entries) }
}

describe('sealability', () => {
  it('knows which address types can hide their key', () => {
    expect(sealability('eip155:1', VAULT).sealability).toBe('sealable')
    expect(sealability('tron:0x2b6653dc', 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8').sealability).toBe('sealable')
    expect(sealability('bip122:000000000019d6689c085ae165831e93', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu').sealability).toBe('sealable')
    expect(sealability('bip122:000000000019d6689c085ae165831e93', 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr').sealability).toBe('unsealable')
    expect(sealability('zcash:mainnet', 't1Hsc1LR8yKnbbe3twRp88p6vFfC5t7DLbs').sealability).toBe('sealable')
    expect(sealability('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk').sealability).toBe('unsealable')
    expect(sealability('near:mainnet', 'a'.repeat(64)).sealability).toBe('unsealable')
    expect(sealability('ton:-239', 'UQ' + 'A'.repeat(46)).sealability).toBe('sealable')
    expect(sealability('cosmos:cosmoshub-4', 'cosmos1…').sealability).toBe('unknown')
  })

  it('one EVM key is one exposure on every EVM network', () => {
    expect(exposureKey('eip155:1', VAULT.toUpperCase().replace('0X', '0x'))).toBe(exposureKey('eip155:8453', VAULT))
    expect(exposureKey('tron:0x2b6653dc', 'TJRab')).not.toBe(exposureKey('eip155:1', 'TJRab'))
  })
})

describe('ExposureLedger', () => {
  it('records, persists and reloads', async () => {
    const storage = memory()
    const ledger = await ExposureLedger.load(storage)
    expect(ledger.isExposed('eip155:1', VAULT)).toBe(false)
    await ledger.record({ chain: 'eip155:10', address: VAULT, reason: 'message', at: 1 })
    expect(ledger.isExposed('eip155:1', VAULT)).toBe(true)
    expect(storage.saved).toHaveLength(1)
    const again = await ExposureLedger.load(storage)
    expect(again.isExposed('eip155:1', VAULT.toLowerCase())).toBe(true)
    expect(again.entries('eip155:1', VAULT)).toEqual([{ chain: 'eip155:10', address: VAULT, reason: 'message', at: 1 }])
    expect(again.isExposed('eip155:1', SEALED)).toBe(false)
  })
})

describe('bunkerPolicies through the kit', () => {
  const setup = async (options: { protect?: boolean; mode?: 'enforce' | 'warn'; sweep?: boolean; innerAnswer?: boolean } = {}) => {
    const storage = memory()
    const ledger = await ExposureLedger.load(storage)
    const order: string[] = []
    const warnings: string[] = []
    const seen: WriteIntent[] = []
    const mock = createMockAccount({ chain: 'eip155:1', address: VAULT, signTypedData: true })
    const original = mock.sendTransaction
    mock.sendTransaction = async (tx) => { order.push(`signed, ledger has ${storage.saved.length}`); return original(tx) }
    const account = applyPolicies(mock, bunkerPolicies(ledger, {
      protect: () => options.protect ?? true,
      isSealedDestination,
      ...(options.sweep === undefined ? {} : { isFullSweep: () => options.sweep! }),
      ...(options.mode ? { mode: options.mode } : {}),
      onWarning: (rule) => void warnings.push(rule),
      inner: { confirm: (intent) => { seen.push(intent); return options.innerAnswer ?? true } },
      now: () => 42,
    }), 'eip155:1')
    return { account, mock, ledger, storage, order, warnings, seen }
  }

  it('refuses a message signature of a protected account, and signs nothing', async () => {
    const { account, mock, ledger } = await setup()
    await expect(account.sign('Sign in to example.org')).rejects.toMatchObject({ name: 'BunkerViolationError', rule: 'off-chain-signature' })
    expect(mock.calls.some((c) => c.method === 'sign')).toBe(false)
    expect(ledger.isExposed('eip155:1', VAULT)).toBe(false)
  })

  it('refuses a send to anyone but a sealed address of the wallet', async () => {
    const { account, mock } = await setup({ sweep: true })
    await expect(account.sendTransaction({ to: STRANGER, value: 1n })).rejects.toMatchObject({ rule: 'unsealed-destination' })
    expect(mock.sent).toHaveLength(0)
  })

  it('refuses a partial send, and any send when no sweep check is given', async () => {
    const partial = await setup({ sweep: false })
    await expect(partial.account.sendTransaction({ to: SEALED, value: 1n })).rejects.toMatchObject({ rule: 'partial-spend' })
    const unchecked = await setup()
    await expect(unchecked.account.sendTransaction({ to: SEALED, value: 1n })).rejects.toBeInstanceOf(BunkerViolationError)
    expect(partial.mock.sent).toHaveLength(0)
  })

  it('allows a full sweep to a sealed address, and writes the ledger before the account signs', async () => {
    const { account, mock, ledger, order, storage } = await setup({ sweep: true })
    await account.sendTransaction({ to: SEALED, value: 5n })
    expect(mock.sent).toHaveLength(1)
    expect(order).toEqual(['signed, ledger has 1'])
    expect(storage.saved.at(-1)).toEqual([{ chain: 'eip155:1', address: VAULT, reason: 'transaction', at: 42 }])
    expect(ledger.isExposed('eip155:137', VAULT)).toBe(true)
  })

  it('records nothing when the app declines', async () => {
    const { account, ledger, mock } = await setup({ sweep: true, innerAnswer: false })
    await expect(account.sendTransaction({ to: SEALED, value: 5n })).rejects.toThrow()
    expect(ledger.isExposed('eip155:1', VAULT)).toBe(false)
    expect(mock.sent).toHaveLength(0)
  })

  it('an unprotected account signs as before, and its signature is recorded', async () => {
    const { account, ledger, seen } = await setup({ protect: false })
    await account.sign('Sign in to example.org')
    expect(seen).toHaveLength(1)
    expect(ledger.entries('eip155:1', VAULT).map((e) => e.reason)).toEqual(['message'])
  })

  it("'warn' mode tells the app and lets its confirm decide", async () => {
    const { account, warnings, ledger } = await setup({ mode: 'warn' })
    await account.sign('Sign in to example.org')
    expect(warnings).toEqual(['off-chain-signature'])
    expect(ledger.isExposed('eip155:1', VAULT)).toBe(true)
  })
})

describe('scanExposure and nextSealedIndex', () => {
  const nonces: Record<string, Record<string, string>> = {
    'eip155:1': { [VAULT]: '0x0', [SEALED]: '0x0', [STRANGER]: '0x0' },
    'eip155:8453': { [VAULT]: '0x0', [SEALED]: '0x0', [STRANGER]: '0x7' },
  }
  const request = async (chain: string, _method: string, params: unknown[]) => nonces[chain]![params[0] as string]!
  const probes = { eip155: evmNonceProbe(['eip155:1', 'eip155:8453'], request) }

  it('combines the address type, the ledger and the chain', async () => {
    const ledger = await ExposureLedger.load()
    await ledger.record({ chain: 'eip155:1', address: SEALED, reason: 'message', at: 1 })
    const reports = await scanExposure([
      { chain: 'eip155:1', address: VAULT, seedRooted: true },
      { chain: 'eip155:1', address: SEALED, seedRooted: true },
      { chain: 'eip155:1', address: STRANGER, seedRooted: false },
      { chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk', seedRooted: true },
      { chain: 'tron:0x2b6653dc', address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8', seedRooted: true },
    ], { ledger, probes, now: () => 9 })
    expect(reports.map((r) => r.status)).toEqual(['sealed', 'exposed', 'exposed', 'unsealable', 'unknown'])
    // Nonce 0 on mainnet, 7 on an L2: exposed everywhere, and now remembered.
    expect(ledger.entries('eip155:1', STRANGER)).toEqual([{ chain: 'eip155:1', address: STRANGER, reason: 'on-chain', at: 9 }])
    expect(reports[2]!.reasons.join(' ')).toMatch(/Imported private key/)
  })

  it('an RPC that fails is "unknown", never "sealed"', async () => {
    const ledger = await ExposureLedger.load()
    const flaky = { eip155: evmNonceProbe(['eip155:1', 'eip155:8453'], async (chain) => { if (chain === 'eip155:8453') throw new Error('down'); return '0x0' }) }
    const [report] = await scanExposure([{ chain: 'eip155:1', address: VAULT, seedRooted: true }], { ledger, probes: flaky })
    expect(report!.status).toBe('unknown')
  })

  it('picks the first index that neither the chain nor the ledger has seen', async () => {
    const ledger = await ExposureLedger.load()
    const addresses = [VAULT, SEALED, STRANGER, '0x4444444444444444444444444444444444444444']
    await ledger.record({ chain: 'eip155:10', address: SEALED, reason: 'message', at: 1 })
    const used = new Set([VAULT])
    const next = await nextSealedIndex({ chain: 'eip155:1', addressAt: (i) => addresses[i]!, isUsed: (a) => used.has(a), ledger })
    expect(next).toEqual({ index: 2, address: STRANGER })
    await expect(nextSealedIndex({ chain: 'eip155:1', addressAt: () => VAULT, isUsed: () => true, ledger, limit: 3 })).rejects.toThrow(/No sealed address/)
    await expect(nextSealedIndex({ chain: 'solana:mainnet', addressAt: () => 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk', isUsed: () => false, ledger })).rejects.toThrow(/cannot be sealed/)
  })
})
