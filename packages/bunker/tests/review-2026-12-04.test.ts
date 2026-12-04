// Review fixes of 2026-12-04: the ledger keeps one entry per key and reason and saves in order; a ledger that cannot
// be saved does not have to block a write the package does not guard; the EVM probe reads the pending nonce on every
// network together.
import { describe, expect, it } from 'vitest'
import { applyPolicies } from '@anywalletkit/kit'
import { createMockAccount } from '@anywalletkit/conformance'
import { ExposureLedger, bunkerPolicies, evmNonceProbe, type ExposureEntry, type LedgerStorage } from '../src/index.js'

const VAULT = '0x1111111111111111111111111111111111111111'
const SEALED = '0x2222222222222222222222222222222222222222'

describe('ExposureLedger keeps one entry per key and reason', () => {
  it('a second transaction of the same key adds nothing and saves nothing', async () => {
    const saved: ExposureEntry[][] = []
    const ledger = await ExposureLedger.load({ load: async () => null, save: async (e) => void saved.push(e) })
    await ledger.record({ chain: 'eip155:1', address: VAULT, reason: 'transaction', at: 1 })
    await ledger.record({ chain: 'eip155:8453', address: VAULT.toUpperCase().replace('0X', '0x'), reason: 'transaction', at: 2 })
    await ledger.record({ chain: 'eip155:1', address: VAULT, reason: 'message', at: 3 })
    expect(ledger.entries('eip155:1', VAULT).map((e) => [e.reason, e.at])).toEqual([['transaction', 1], ['message', 3]])
    expect(saved).toHaveLength(2)
  })

  it('saves run in order: a slow first save cannot overwrite the second', async () => {
    const stored: number[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let first = true
    const storage: LedgerStorage = {
      load: async () => null,
      save: async (entries) => { if (first) { first = false; await gate } stored.push(entries.length) },
    }
    const ledger = await ExposureLedger.load(storage)
    const a = ledger.record({ chain: 'eip155:1', address: VAULT, reason: 'transaction', at: 1 })
    const b = ledger.record({ chain: 'eip155:1', address: SEALED, reason: 'transaction', at: 2 })
    release()
    await Promise.all([a, b])
    expect(stored).toEqual([2, 2])
  })

  it('a failed save is retried by the next record, even one that adds nothing', async () => {
    let fail = true
    const saved: ExposureEntry[][] = []
    const ledger = await ExposureLedger.load({ load: async () => null, save: async (e) => { if (fail) throw new Error('disk full'); saved.push(e) } })
    await expect(ledger.record({ chain: 'eip155:1', address: VAULT, reason: 'transaction', at: 1 })).rejects.toThrow('disk full')
    expect(ledger.isExposed('eip155:1', VAULT)).toBe(true) // known in memory all the same
    fail = false
    await ledger.record({ chain: 'eip155:1', address: VAULT, reason: 'transaction', at: 2 })
    expect(saved).toEqual([[{ chain: 'eip155:1', address: VAULT, reason: 'transaction', at: 1 }]])
  })
})

describe('a ledger that cannot be saved', () => {
  const setup = async (options: { protect: boolean; mode?: 'enforce' | 'warn'; ledgerFailure?: 'refuse' | 'continue' }) => {
    const ledger = await ExposureLedger.load({ load: async () => null, save: async () => { throw new Error('disk full') } })
    const errors: unknown[] = []
    const mock = createMockAccount({ chain: 'eip155:1', address: VAULT })
    const account = applyPolicies(mock, bunkerPolicies(ledger, {
      protect: () => options.protect,
      isSealedDestination: (_chain, address) => address.toLowerCase() === SEALED,
      isFullSweep: () => true,
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.ledgerFailure ? { ledgerFailure: options.ledgerFailure } : {}),
      onLedgerError: (error) => void errors.push(error),
    }))
    return { account, mock, errors, ledger }
  }

  it('refuses the write by default', async () => {
    const { account, mock } = await setup({ protect: false })
    await expect(account.sendTransaction({ to: SEALED, value: 1n })).rejects.toThrow('disk full')
    expect(mock.sent).toHaveLength(0)
  })

  it("with ledgerFailure 'continue' an unprotected account still sends, and the app is told", async () => {
    const { account, mock, errors, ledger } = await setup({ protect: false, ledgerFailure: 'continue' })
    await account.sendTransaction({ to: SEALED, value: 1n })
    expect(mock.sent).toHaveLength(1)
    expect(errors).toHaveLength(1)
    expect(ledger.isExposed('eip155:1', VAULT)).toBe(true)
  })

  it("'warn' mode with 'continue' never blocks, protected or not", async () => {
    const { account, mock } = await setup({ protect: true, mode: 'warn', ledgerFailure: 'continue' })
    await account.sendTransaction({ to: SEALED, value: 1n })
    expect(mock.sent).toHaveLength(1)
  })

  it("a protected account in 'enforce' mode is refused even with 'continue'", async () => {
    const { account, mock, errors } = await setup({ protect: true, ledgerFailure: 'continue' })
    await expect(account.sendTransaction({ to: SEALED, value: 1n })).rejects.toThrow('disk full')
    expect(mock.sent).toHaveLength(0)
    expect(errors).toHaveLength(0)
  })
})

describe('evmNonceProbe', () => {
  it('reads the pending nonce, asks every network, and one used network is enough', async () => {
    const asked: Array<[string, unknown[]]> = []
    const probe = evmNonceProbe(['eip155:1', 'eip155:8453', 'eip155:10'], async (chain, _method, params) => {
      asked.push([chain, params])
      if (chain === 'eip155:1') throw new Error('rpc down')
      return chain === 'eip155:10' ? '0x1' : '0x0'
    })
    expect(await probe({ chain: 'eip155:1', address: VAULT, seedRooted: true })).toBe(true)
    expect(asked.map(([chain]) => chain).sort()).toEqual(['eip155:1', 'eip155:10', 'eip155:8453'])
    expect(asked.every(([, params]) => params[1] === 'pending')).toBe(true)
  })

  it('cannot tell when a network failed and no other shows a transaction; sealed only when all answered zero', async () => {
    const down = evmNonceProbe(['eip155:1', 'eip155:8453'], async (chain) => { if (chain === 'eip155:1') throw new Error('rpc down'); return '0x0' })
    expect(await down({ chain: 'eip155:1', address: VAULT, seedRooted: true })).toBeUndefined()
    const odd = evmNonceProbe(['eip155:1'], async () => 12)
    expect(await odd({ chain: 'eip155:1', address: VAULT, seedRooted: true })).toBeUndefined()
    const clean = evmNonceProbe(['eip155:1', 'eip155:8453'], async () => '0x0')
    expect(await clean({ chain: 'eip155:1', address: VAULT, seedRooted: true })).toBe(false)
  })
})
