// Bunker adapter: where the exposure ledger is kept, and the scan over the wallet's own networks.
//
// The ledger holds no secret, but an entry removed (or an older list put back) turns an exposed key into a
// "sealed" one. So it lives where the kit keeps state a page must not edit: a macJsonStorage store with the
// wallet's version ledger. A value that does not verify is refused loudly; it never loads as an empty ledger.
import { describe, expect, it } from 'vitest'
import { ExposureLedger, type ExposureEntry } from '@anywalletkit/bunker'
import { createMockAccount } from '@anywalletkit/conformance'
import {
  NetworksTable, STORAGE_MAC_FIELD, VaultError, deriveStorageMacKey, macJsonStorage, memoryJsonStorage, storageVersionLedger, type EvmNetwork,
} from '../src/index.js'
import { BunkerLedgerError, bunkerLedgerStorage, evmExposureProbe, extensionBunker } from '../src/bunker/index.js'
import { A, B, SEALED, bunkerFor } from './bunker-setup.js'

const ENTRY: ExposureEntry = { chain: 'eip155:1', address: A, reason: 'message', at: 1 }
const state = (p: Promise<unknown>) => p.then(() => 'loaded', (e: unknown) => (e instanceof BunkerLedgerError ? e.state : `other:${String(e)}`))

async function signedStore(options: { versions?: boolean } = {}) {
  const inner = memoryJsonStorage<unknown>()
  const holder: { key: Uint8Array | null } = { key: await deriveStorageMacKey(new Uint8Array(32).fill(7)) }
  const versions = options.versions ? storageVersionLedger({ manifest: memoryJsonStorage<unknown>(), mark: memoryJsonStorage<unknown>() }) : undefined
  const store = macJsonStorage<ExposureEntry[]>(inner, { label: 'bunker-ledger', key: async () => (holder.key ? Uint8Array.from(holder.key) : null), ...(versions ? { versions } : {}) })
  return { inner, holder, store, storage: bunkerLedgerStorage(store) }
}

describe('bunkerLedgerStorage over the integrity-protected store', () => {
  it('saves signed, reloads what it saved', async () => {
    const { inner, storage } = await signedStore()
    const ledger = await ExposureLedger.load(storage)
    expect(ledger.entries()).toEqual([])
    await ledger.record(ENTRY)
    expect(typeof (inner.value as Record<string, unknown>)[STORAGE_MAC_FIELD]).toBe('string')
    const again = await ExposureLedger.load(storage)
    expect(again.isExposed('eip155:8453', A)).toBe(true)
    expect(again.entries()).toEqual([ENTRY])
  })

  it('an edited ledger is refused, not loaded as empty: an entry taken out would un-expose a key', async () => {
    const { inner, storage } = await signedStore()
    await (await ExposureLedger.load(storage)).record(ENTRY)
    inner.value = { ...(inner.value as object), value: [] }
    expect(await state(ExposureLedger.load(storage))).toBe('invalid')
    inner.value = [ENTRY] // planted without a MAC
    expect(await state(ExposureLedger.load(storage))).toBe('unsigned')
  })

  it('an older ledger put back, or the ledger deleted, is refused when the wallet keeps a version ledger', async () => {
    const { inner, storage } = await signedStore({ versions: true })
    const ledger = await ExposureLedger.load(storage)
    await ledger.record(ENTRY)
    const older = structuredClone(inner.value)
    await ledger.record({ ...ENTRY, address: B })
    inner.value = older
    expect(await state(ExposureLedger.load(storage))).toBe('stale')
    inner.value = null
    expect(await state(ExposureLedger.load(storage))).toBe('stale')
  })

  it('a locked wallet neither loads nor saves: the signature the save was for is refused', async () => {
    const { holder, storage, inner } = await signedStore()
    const ledger = await ExposureLedger.load(storage)
    await ledger.record(ENTRY)
    const before = structuredClone(inner.value)
    holder.key = null
    expect(await state(ExposureLedger.load(storage))).toBe('no-key')
    const bunker = extensionBunker(ledger, { protect: () => false, isSealedDestination: () => false })
    const mock = createMockAccount({ chain: 'eip155:1', address: B })
    await expect(bunker.account(mock).sign('hello')).rejects.toBeInstanceOf(VaultError)
    expect(mock.calls.some((c) => c.method === 'sign')).toBe(false)
    expect(inner.value).toEqual(before) // nothing unsigned was written over the ledger
  })

  it('what is stored must be a list of ledger entries', async () => {
    const { store, storage } = await signedStore()
    await store.write([{ ...ENTRY, reason: 'rumour' } as unknown as ExposureEntry])
    expect(await state(ExposureLedger.load(storage))).toBe('malformed')
    await store.write({ nope: true } as unknown as ExposureEntry[])
    expect(await state(ExposureLedger.load(storage))).toBe('malformed')
  })

  it("starting again is the wallet's own write: after it the ledger loads, empty", async () => {
    const { inner, store, storage } = await signedStore()
    inner.value = [ENTRY]
    expect(await state(ExposureLedger.load(storage))).toBe('unsigned')
    await store.write([])
    expect((await ExposureLedger.load(storage)).entries()).toEqual([])
  })

  it('a plain store works too, without the guarantees', async () => {
    const plain = memoryJsonStorage<ExposureEntry[]>()
    const storage = bunkerLedgerStorage(plain)
    await (await ExposureLedger.load(storage)).record(ENTRY)
    expect(plain.value).toEqual([ENTRY])
    expect((await ExposureLedger.load(storage)).entries()).toEqual([ENTRY])
    plain.value = [{ chain: 1 }] as unknown as ExposureEntry[]
    expect(await state(ExposureLedger.load(storage))).toBe('malformed')
  })
})

describe('scan: the exposure of every account, over the wallet\'s networks and RPC', () => {
  const networks = new NetworksTable(memoryJsonStorage<EvmNetwork[]>())
  const nonces: Record<string, Record<string, string>> = {
    'eip155:1': { [A]: '0x0', [B]: '0x0', [SEALED]: '0x0' },
    'eip155:8453': { [A]: '0x0', [B]: '0x3', [SEALED]: '0x0' },
  }
  const asked: Array<[string, string, unknown[]]> = []
  const rpc = async (network: EvmNetwork, method: string, params: unknown[]): Promise<unknown> => {
    asked.push([network.caip2, method, params])
    return nonces[network.caip2]![params[0] as string]!
  }

  it('combines the address type, the ledger and the pending nonce on the networks the caller chose', async () => {
    const { bunker, ledger } = await bunkerFor()
    await ledger.record({ chain: 'eip155:10', address: SEALED, reason: 'message', at: 1 })
    asked.length = 0
    const reports = await bunker.scan([
      { chain: 'eip155:1', address: A, seedRooted: true },
      { chain: 'eip155:1', address: B, seedRooted: true },
      { chain: 'eip155:1', address: SEALED, seedRooted: true },
      { chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk', seedRooted: true },
      { chain: 'ton:-239', address: 'UQCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq5jh', seedRooted: true },
    ], { networks, rpc, chains: ['eip155:1', 'eip155:8453'] })
    expect(reports.map((r) => r.status)).toEqual(['sealed', 'exposed', 'exposed', 'unsealable', 'unknown'])
    // Codes to translate from: the chain's find, the ledger's own entry, and a family nobody gave a probe for.
    expect(reports.map((r) => r.codes)).toEqual([['key-hash'], ['key-hash', 'on-chain'], ['key-hash', 'message'], ['address-is-key'], ['code-and-key-hash', 'no-probe']])
    expect(reports.map((r) => r.firstExposedAt)).toEqual([undefined, 42, 1, undefined, undefined])
    // Only the networks named, read at `pending`, through the wallet's own RPC call; the ledger's answer needs no RPC.
    expect(asked.map(([chain, method, params]) => `${chain} ${method} ${String(params[1])}`).sort()).toEqual([
      'eip155:1 eth_getTransactionCount pending', 'eip155:1 eth_getTransactionCount pending',
      'eip155:8453 eth_getTransactionCount pending', 'eip155:8453 eth_getTransactionCount pending',
    ])
    expect(ledger.entries('eip155:1', B)).toEqual([{ chain: 'eip155:1', address: B, reason: 'on-chain', at: 42 }]) // remembered
  })

  it('a network that is not in the table, or does not answer, is "unknown", never "sealed"', async () => {
    const { bunker } = await bunkerFor()
    const account = [{ chain: 'eip155:1', address: A, seedRooted: true }]
    expect((await bunker.scan(account, { networks, rpc, chains: ['eip155:1', 'eip155:424242'] }))[0]).toMatchObject({ status: 'unknown', codes: ['key-hash', 'probe-failed'] })
    expect((await bunker.scan(account, { networks, rpc: async () => { throw new Error('rpc down') }, chains: ['eip155:1'] }))[0]!.status).toBe('unknown')
    expect((await bunker.scan(account, { networks, rpc: async () => 'not a nonce', chains: ['eip155:1'] }))[0]!.status).toBe('unknown')
  })

  it('the caller has to choose the networks; other namespaces take their own probe', async () => {
    const { bunker } = await bunkerFor()
    expect(() => evmExposureProbe({ networks, rpc, chains: [] })).toThrow(/at least one EVM network/)
    expect(() => bunker.scan([], { networks, rpc, chains: [] })).toThrow(/at least one EVM network/)
    const [report] = await bunker.scan([{ chain: 'tron:0x2b6653dc', address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', seedRooted: false }], { networks, rpc, chains: ['eip155:1'], probes: { tron: async () => false } })
    expect(report).toMatchObject({ status: 'sealed' })
    expect(report!.reasons.join(' ')).toMatch(/Imported private key/)
  })
})
