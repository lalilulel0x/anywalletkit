// What the first app built on this package needed before 0.1.0: scan reports an app can translate (codes), that
// say how a key was exposed and why a status is unknown; a sealed-index search that stops when it cannot tell;
// policies a warn-only app can build without a dummy check; and a kit peer that is a range, and optional.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { applyPolicies } from '@anywalletkit/kit'
import { createMockAccount } from '@anywalletkit/conformance'
import {
  BunkerViolationError, ExposureLedger, SealedIndexError, bunkerGate, bunkerPolicies, evmNonceProbe, judgeBunker, nextSealedIndex, scanExposure, sealability,
  type BunkerRule, type ExposureCode, type ExposureProbe, type ScanAccount,
} from '../src/index.js'

const VAULT = '0x1111111111111111111111111111111111111111'
const SEALED = '0x2222222222222222222222222222222222222222'
const STRANGER = '0x3333333333333333333333333333333333333333'
const SOLANA = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk'
const TRON = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
const evm = (address: string, seedRooted = true): ScanAccount => ({ chain: 'eip155:1', address, seedRooted })
const root = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('sealability: the reason as a code', () => {
  it('names why each address type can or cannot hide its key', () => {
    const code = (chain: string, address: string) => sealability(chain, address).code
    expect(code('eip155:8453', VAULT)).toBe('key-hash')
    expect(code('tron:0x2b6653dc', TRON)).toBe('key-hash')
    expect(code('bip122:000000000019d6689c085ae165831e93', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')).toBe('key-or-script-hash')
    expect(code('zcash:mainnet', 't1Hsc1LR8yKnbbe3twRp88p6vFfC5t7DLbs')).toBe('key-or-script-hash')
    expect(code('bip122:000000000019d6689c085ae165831e93', 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr')).toBe('taproot-output-key')
    expect(code('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', SOLANA)).toBe('address-is-key')
    expect(code('near:mainnet', 'a'.repeat(64))).toBe('keys-on-chain')
    expect(code('ton:-239', `0:${'ab'.repeat(32)}`)).toBe('code-and-key-hash')
    expect(code('bip122:000000000019d6689c085ae165831e93', 'zzz')).toBe('unknown-address-type')
    expect(code('cosmos:cosmoshub-4', 'cosmos1…')).toBe('unknown-chain')
    expect(sealability('eip155:1', VAULT).why).toMatch(/hash of the public key/) // the sentence stays, as the default text
  })
})

describe('scanExposure: codes beside the sentences', () => {
  const probes = (answers: Record<string, boolean | undefined | Error>, asked: string[] = []): Record<string, ExposureProbe> => ({
    eip155: async (account) => {
      asked.push(account.address)
      const answer = answers[account.address]
      if (answer instanceof Error) throw answer
      return answer
    },
  })

  it('every sentence has its code, in the same order, on every status', async () => {
    const ledger = await ExposureLedger.load()
    await ledger.record({ chain: 'eip155:1', address: STRANGER, reason: 'message', at: 5 })
    const reports = await scanExposure([
      evm(VAULT), evm(SEALED, false), evm(STRANGER),
      { chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', address: SOLANA, seedRooted: false },
      { chain: 'tron:0x2b6653dc', address: TRON, seedRooted: true },
    ], { ledger, probes: probes({ [VAULT]: false, [SEALED]: false }) })
    expect(reports.map((r) => [r.status, r.codes])).toEqual([
      ['sealed', ['key-hash']],
      ['sealed', ['key-hash', 'imported-key']],
      ['exposed', ['key-hash', 'message']],
      ['unsealable', ['address-is-key', 'imported-key']],
      ['unknown', ['key-hash', 'no-probe']],
    ])
    for (const report of reports) {
      expect(report.reasons).toHaveLength(report.codes.length)
      expect(report.reasons[0]).toBe(sealability(report.chain, report.address).why)
      expect(report.reasons.every((sentence) => typeof sentence === 'string' && sentence.length > 10)).toBe(true)
    }
    expect(reports[1]!.reasons[1]).toMatch(/Imported private key/)
  })

  it('an exposed key lists every way the ledger knows, oldest first, and when it was first known', async () => {
    const ledger = await ExposureLedger.load()
    await ledger.record({ chain: 'eip155:10', address: VAULT, reason: 'typed-data', at: 30 })
    await ledger.record({ chain: 'eip155:1', address: VAULT, reason: 'message', at: 20 })
    await ledger.record({ chain: 'eip155:1', address: VAULT, reason: 'transaction', at: 40 })
    await ledger.record({ chain: 'eip155:1', address: VAULT, reason: 'dapp-session', at: 50 })
    const [report] = await scanExposure([evm(VAULT)], { ledger })
    expect(report).toMatchObject({ status: 'exposed', codes: ['key-hash', 'typed-data', 'message', 'transaction', 'dapp-session'], firstExposedAt: 20 })
    expect(report!.reasons.slice(1)).toEqual([
      'This wallet signed typed data with this key.',
      'This wallet signed a message with this key.',
      'This wallet signed a transaction with this key.',
      'A dApp connection handed out this public key.',
    ])
  })

  it('a transaction found on the chain reads "on-chain" on that scan and on every later one, never "this wallet signed"', async () => {
    const ledger = await ExposureLedger.load()
    const asked: string[] = []
    const first = (await scanExposure([evm(VAULT)], { ledger, probes: probes({ [VAULT]: true }, asked), now: () => 7 }))[0]!
    const later = (await scanExposure([evm(VAULT)], { ledger, probes: probes({ [VAULT]: true }, asked), now: () => 99 }))[0]!
    const offline = (await scanExposure([evm(VAULT)], { ledger }))[0]! // no probe at all: the ledger remembers
    for (const report of [first, later, offline]) {
      expect(report).toMatchObject({ status: 'exposed', codes: ['key-hash', 'on-chain'], firstExposedAt: 7 })
      expect(report.reasons[1]).toBe('The chain shows a transaction signed by this key.')
      expect(report.reasons.join(' ')).not.toMatch(/wallet (has )?signed/)
    }
    expect(asked).toEqual([VAULT]) // the ledger's answer needs no second question
    // The wallet signs with it later: both facts are told, the earlier time kept.
    await ledger.record({ chain: 'eip155:1', address: VAULT, reason: 'message', at: 200 })
    expect((await scanExposure([evm(VAULT)], { ledger }))[0]).toMatchObject({ codes: ['key-hash', 'on-chain', 'message'], firstExposedAt: 7 })
  })

  it('"unknown" says whether nobody could ask the chain or the chain did not answer', async () => {
    const ledger = await ExposureLedger.load()
    const code = async (account: ScanAccount, given?: Record<string, ExposureProbe>) => {
      const [report] = await scanExposure([account], { ledger, ...(given ? { probes: given } : {}) })
      return [report!.status, report!.codes.at(-1), report!.reasons.at(-1), report!.firstExposedAt]
    }
    const brief = async (account: ScanAccount, given?: Record<string, ExposureProbe>) => (await code(account, given)).slice(0, 2)
    expect(await code(evm(VAULT))).toEqual(['unknown', 'no-probe', 'No probe was given for this chain, so the chain was not asked; treat this key as exposed.', undefined])
    expect(await brief(evm(VAULT), {})).toEqual(['unknown', 'no-probe'])
    expect(await brief({ chain: 'tron:0x2b6653dc', address: TRON, seedRooted: true }, probes({}))).toEqual(['unknown', 'no-probe']) // a probe for another family
    expect(await code(evm(VAULT), probes({ [VAULT]: undefined }))).toEqual(['unknown', 'probe-failed', 'The chain could not be asked; treat this key as exposed.', undefined])
    expect(await brief(evm(VAULT), probes({ [VAULT]: new Error('rpc down') }))).toEqual(['unknown', 'probe-failed'])
    expect(await brief(evm(VAULT), { eip155: evmNonceProbe([], async () => '0x0') })).toEqual(['unknown', 'probe-failed']) // a probe with no network to ask
    expect(ledger.entries()).toEqual([]) // nothing was learned
  })

  it('an address type nobody knows is "unknown" by its own code; no probe is asked, and the ledger still counts', async () => {
    const ledger = await ExposureLedger.load()
    const asked: string[] = []
    const cosmos = { chain: 'cosmos:cosmoshub-4', address: 'cosmos1abc', seedRooted: true }
    const odd = { chain: 'bip122:000000000019d6689c085ae165831e93', address: 'zzz', seedRooted: false }
    const all = { cosmos: async (a: ScanAccount) => { asked.push(a.address); return false }, bip122: async (a: ScanAccount) => { asked.push(a.address); return false } }
    const reports = await scanExposure([cosmos, odd], { ledger, probes: all })
    expect(reports.map((r) => [r.status, r.codes])).toEqual([['unknown', ['unknown-chain']], ['unknown', ['unknown-address-type', 'imported-key']]])
    expect(asked).toEqual([])
    await ledger.record({ ...cosmos, reason: 'transaction', at: 3 })
    expect((await scanExposure([cosmos], { ledger }))[0]).toMatchObject({ status: 'exposed', codes: ['unknown-chain', 'transaction'], firstExposedAt: 3 })
  })

  it('the codes are a closed set an app can switch on', async () => {
    const all: Record<ExposureCode, true> = {
      'key-hash': true, 'key-or-script-hash': true, 'taproot-output-key': true, 'address-is-key': true, 'keys-on-chain': true, 'code-and-key-hash': true,
      'unknown-address-type': true, 'unknown-chain': true, 'imported-key': true,
      transaction: true, message: true, 'typed-data': true, 'dapp-session': true, 'on-chain': true, 'no-probe': true, 'probe-failed': true,
    }
    const ledger = await ExposureLedger.load()
    for (const reason of ['transaction', 'message', 'typed-data', 'dapp-session', 'on-chain'] as const) await ledger.record({ chain: 'eip155:1', address: VAULT, reason, at: 1 })
    const [report] = await scanExposure([evm(VAULT, false)], { ledger })
    expect(report!.codes.every((c) => all[c])).toBe(true)
    expect(report!.codes).toEqual(['key-hash', 'imported-key', 'transaction', 'message', 'typed-data', 'dapp-session', 'on-chain'])
    expect(new Set(report!.reasons).size).toBe(report!.reasons.length) // one sentence per code
  })
})

describe('nextSealedIndex: stop when it cannot tell', () => {
  const addresses = [VAULT, SEALED, STRANGER, '0x4444444444444444444444444444444444444444']
  const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('expected an error') }, (e: unknown) => e as SealedIndexError)

  it('an "isUsed" that cannot tell stops the search there: the index is neither skipped nor taken', async () => {
    const ledger = await ExposureLedger.load()
    for (const answer of [undefined, Promise.resolve(undefined), null as unknown as undefined]) {
      const asked: string[] = []
      const error = await failure(nextSealedIndex({
        chain: 'eip155:1', ledger, addressAt: (i) => addresses[i]!,
        isUsed: (address) => { asked.push(address); return address === VAULT ? true : address === SEALED ? answer : false },
      }))
      expect(error).toBeInstanceOf(SealedIndexError)
      expect(error).toMatchObject({ name: 'SealedIndexError', code: 'cannot-tell', index: 1, address: SEALED })
      expect(error.message).toContain(SEALED)
      expect(asked).toEqual([VAULT, SEALED]) // index 2 would have answered "unused": it was never asked
    }
  })

  it('only a plain "false" takes an address; a plain "true" moves on', async () => {
    const ledger = await ExposureLedger.load()
    const answers: Record<string, unknown> = { [VAULT]: true, [SEALED]: false }
    expect(await nextSealedIndex({ chain: 'eip155:1', ledger, addressAt: (i) => addresses[i]!, isUsed: async (a) => answers[a] as boolean })).toEqual({ index: 1, address: SEALED })
    for (const junk of [0, '', Number.NaN, 'no', 1]) {
      const error = await failure(nextSealedIndex({ chain: 'eip155:1', ledger, addressAt: (i) => addresses[i]!, isUsed: () => junk as unknown as boolean }))
      expect(error.code, String(junk)).toBe('cannot-tell')
    }
  })

  it('an address the ledger lists is passed over without asking the chain', async () => {
    const ledger = await ExposureLedger.load()
    await ledger.record({ chain: 'eip155:10', address: VAULT, reason: 'message', at: 1 })
    const asked: string[] = []
    expect(await nextSealedIndex({ chain: 'eip155:1', ledger, addressAt: (i) => addresses[i]!, isUsed: (a) => { asked.push(a); return false } })).toEqual({ index: 1, address: SEALED })
    expect(asked).toEqual([SEALED])
  })

  it('"none-found" and "unsealable" carry their code; an error "isUsed" throws is passed on as it is', async () => {
    const ledger = await ExposureLedger.load()
    const none = await failure(nextSealedIndex({ chain: 'eip155:1', ledger, addressAt: () => VAULT, isUsed: () => true, from: 4, limit: 3 }))
    expect(none).toBeInstanceOf(SealedIndexError)
    expect(none).toMatchObject({ code: 'none-found', index: undefined, address: undefined })
    expect(none.message).toBe('No sealed address in indexes 4..6.')
    const solana = await failure(nextSealedIndex({ chain: 'solana:mainnet', ledger, addressAt: () => SOLANA, isUsed: () => false }))
    expect(solana).toMatchObject({ code: 'unsealable', index: 0, address: SOLANA })
    expect(solana.message).toMatch(/cannot be sealed/)
    const down = new Error('rpc down')
    expect(await failure(nextSealedIndex({ chain: 'eip155:1', ledger, addressAt: () => VAULT, isUsed: () => { throw down } }))).toBe(down)
  })
})

describe('isSealedDestination is optional', () => {
  const setup = async (mode?: 'enforce' | 'warn', protect = true) => {
    const ledger = await ExposureLedger.load()
    const warnings: BunkerRule[] = []
    const mock = createMockAccount({ chain: 'eip155:1', address: VAULT })
    const account = applyPolicies(mock, bunkerPolicies(ledger, { protect: () => protect, isFullSweep: () => true, ...(mode ? { mode } : {}), onWarning: (rule) => void warnings.push(rule) }), 'eip155:1')
    return { account, mock, ledger, warnings }
  }

  it("'enforce' without it fails closed: no address counts as sealed, so every send of a protected account is refused", async () => {
    const { account, mock, ledger } = await setup()
    const error = await account.transfer({ recipient: SEALED, amount: 5n }).catch((e: unknown) => e) as BunkerViolationError
    expect(error).toBeInstanceOf(BunkerViolationError)
    expect(error.rule).toBe('unsealed-destination')
    expect(error.message).toContain(SEALED)
    await expect(account.sendTransaction({ to: SEALED, value: 5n })).rejects.toMatchObject({ rule: 'unsealed-destination' })
    expect(mock.sent).toHaveLength(0)
    expect(ledger.entries()).toEqual([])
    // The rules before the destination keep their order.
    await expect(account.sign('hello')).rejects.toMatchObject({ rule: 'off-chain-signature' })
    await expect(account.sendTransaction({ value: 5n })).rejects.toMatchObject({ rule: 'unknown-destination' })
  })

  it("'warn' without it reports the send and lets it through; no dummy check is needed", async () => {
    const { account, mock, warnings, ledger } = await setup('warn')
    await account.transfer({ recipient: SEALED, amount: 5n })
    await account.sign('hello')
    expect(warnings).toEqual(['unsealed-destination', 'off-chain-signature'])
    expect(mock.sent).toHaveLength(1)
    expect(ledger.entries('eip155:1', VAULT).map((e) => e.reason)).toEqual(['transaction', 'message'])
  })

  it('an account that is not protected is not judged at all', async () => {
    const { account, mock, warnings } = await setup('enforce', false)
    await account.transfer({ recipient: STRANGER, amount: 5n })
    expect(mock.sent).toHaveLength(1)
    expect(warnings).toEqual([])
  })

  it('the judge and the gate take it as optional too', async () => {
    const send = { kind: 'send', chain: 'eip155:1', from: VAULT, destinations: [SEALED] } as const
    expect((await judgeBunker(send, { isFullSweep: () => true }))?.rule).toBe('unsealed-destination')
    expect((await judgeBunker(send, { isSealedDestination: () => true, isFullSweep: () => true }))).toBeUndefined()
    const gate = bunkerGate(await ExposureLedger.load(), { protect: () => true })
    await expect(gate.admit(send)).rejects.toMatchObject({ rule: 'unsealed-destination' })
  })
})

describe('what the README says about the ledger and the rules', () => {
  it('a record made before signing stays when the signature never happens', async () => {
    const ledger = await ExposureLedger.load()
    const mock = createMockAccount({ chain: 'eip155:1', address: VAULT })
    mock.sendTransaction = async () => { throw new Error('the node refused the transaction') }
    const account = applyPolicies(mock, bunkerPolicies(ledger, { protect: () => false }), 'eip155:1')
    await expect(account.sendTransaction({ to: STRANGER, value: 1n })).rejects.toThrow('the node refused')
    expect(ledger.entries('eip155:1', VAULT).map((e) => e.reason)).toEqual(['transaction']) // conservative: exposed, not retracted
  })

  it('a contract call of a protected account is refused under the destination rule, not as "not-a-sweep"', async () => {
    const ledger = await ExposureLedger.load()
    const account = applyPolicies(createMockAccount({ chain: 'eip155:1', address: VAULT }), bunkerPolicies(ledger, { protect: () => true, isSealedDestination: (_c, a) => a === SEALED, isFullSweep: () => true }), 'eip155:1')
    await expect(account.sendTransaction({ to: STRANGER, value: 0n, data: '0x12aa3caf' })).rejects.toMatchObject({ rule: 'unsealed-destination' })
    await expect(account.sendTransaction({ to: STRANGER, value: 0n, data: `0x095ea7b3${STRANGER.slice(2).padStart(64, '0')}${'f'.repeat(64)}` })).rejects.toMatchObject({ rule: 'not-a-sweep' }) // an approval
  })

  it('the policies never record a "dapp-session": that is the app\'s (or an adapter\'s) to record', async () => {
    const ledger = await ExposureLedger.load()
    const mock = createMockAccount({ chain: 'eip155:1', address: VAULT, signTypedData: true })
    const account = applyPolicies(mock, bunkerPolicies(ledger, { protect: () => false }), 'eip155:1') as typeof mock & { signTypedData(t: unknown): Promise<string> }
    await account.sign('hello')
    await account.signTypedData({ domain: { name: 'X', chainId: 1 }, types: { M: [{ name: 'v', type: 'uint256' }] }, message: { v: '1' }, primaryType: 'M' })
    await account.sendTransaction({ to: STRANGER, value: 1n })
    await account.transfer({ recipient: STRANGER, amount: 1n })
    expect(ledger.entries().map((e) => e.reason)).toEqual(['message', 'typed-data', 'transaction'])
    await ledger.record({ chain: 'ton:-239', address: `0:${'ab'.repeat(32)}`, reason: 'dapp-session', at: 1 }) // the app, when it answers a TON Connect request
    expect(ledger.entries().at(-1)?.reason).toBe('dapp-session')
  })
})

describe('the kit is a peer by its types only', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; peerDependencies: Record<string, string>; peerDependenciesMeta?: Record<string, { optional?: boolean }> }

  it('the peer is a range over kit 0.9 and later 0.x, never one exact version, and optional', () => {
    const range = pkg.peerDependencies['@anywalletkit/kit']!
    expect(range).toBe('>=0.9.0 <1.0.0')
    expect(range).not.toMatch(/^workspace:/) // `workspace:*` packs to the one version the release was built with
    expect(pkg.peerDependenciesMeta?.['@anywalletkit/kit']).toEqual({ optional: true })
    expect(pkg.dependencies ?? {}).toEqual({})
  })

  it('no module of the package imports the kit at run time', () => {
    const files = readdirSync(join(root, 'src')).filter((f) => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThanOrEqual(5)
    const kitImports = files.flatMap((file) => readFileSync(join(root, 'src', file), 'utf8').split('\n').filter((line) => /from\s+['"]@anywalletkit\/kit['"]/.test(line)).map((line) => `${file}: ${line.trim()}`))
    expect(kitImports.length).toBeGreaterThan(0)
    for (const line of kitImports) expect(line).toMatch(/: import type \{/)
  })
})
