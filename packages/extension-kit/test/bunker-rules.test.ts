// Bunker adapter: what a protected account may sign. One thing — a full sweep to a sealed address of the same
// wallet, started in the wallet. Everything else is refused with its rule and nothing is signed or recorded:
// at the keyring account (whoever asks), at the request router's signer, and before a sheet opens (check()).
import { describe, expect, it } from 'vitest'
import { BunkerViolationError } from '@anywalletkit/bunker'
import { createMockAccount } from '@anywalletkit/conformance'
import type { WriteIntent } from '@anywalletkit/kit'
import { ApprovalQueue, ReviewGate, memoryApprovalWindow, reviewEarnPlan, reviewSwapPlan, toRelayError, type EarnPlan } from '../src/index.js'
import type { BunkerSweep } from '../src/bunker/index.js'
import { A, B, ETH, SEALED, SITE, WALLET, bunkerFor, flush, routerHarness } from './bunker-setup.js'

const ROUTER = '0x1111111254EEB25477B68fb85Ed929f73A960582'
const TOKEN = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
const approveCalldata = `0x095ea7b3${ROUTER.slice(2).toLowerCase().padStart(64, '0')}${'f'.repeat(64)}`
const typed = { domain: { name: 'X', version: '1', chainId: 1 }, types: { M: [{ name: 'v', type: 'uint256' }] }, message: { v: '7' }, primaryType: 'M' }
const refusal = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a refusal') }, (e: unknown) => e as BunkerViolationError)

describe('a protected account at its keyring account', () => {
  const setup = async (options: { sweep?: boolean; isFullSweep?: (sweep: BunkerSweep) => boolean } = {}) => {
    const made = await bunkerFor(options)
    made.protect('eip155:1', A)
    const mock = createMockAccount({ chain: 'eip155:1', address: A, signTypedData: true })
    const order: string[] = []
    for (const method of ['sendTransaction', 'transfer'] as const) {
      const original = mock[method] as (...args: unknown[]) => Promise<unknown>
      ;(mock as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => { order.push(`${method}: ledger has ${made.storage.saved.length}`); return original(...args) }
    }
    return { ...made, mock, order, account: made.bunker.account(mock) as typeof mock & { signTypedData(t: unknown): Promise<string> } }
  }
  const untouched = (h: Awaited<ReturnType<typeof setup>>) => {
    expect(h.mock.calls.filter((c) => ['sign', 'signTypedData', 'signTransaction', 'sendTransaction', 'transfer'].includes(c.method))).toEqual([])
    expect(h.ledger.entries()).toEqual([])
  }

  it('a message signature: off-chain-signature', async () => {
    const h = await setup()
    const error = await refusal(h.account.sign('Sign in to example.org'))
    expect(error).toBeInstanceOf(BunkerViolationError)
    expect(error.rule).toBe('off-chain-signature')
    untouched(h)
  })

  it('typed data (a permit, a gasless order): off-chain-signature', async () => {
    const h = await setup()
    expect((await refusal(h.account.signTypedData(typed))).rule).toBe('off-chain-signature')
    untouched(h)
  })

  it('an approval: not-a-sweep', async () => {
    const h = await setup({ sweep: true })
    expect((await refusal(h.account.sendTransaction({ to: TOKEN, value: 0n, data: approveCalldata }))).rule).toBe('not-a-sweep')
    untouched(h)
  })

  it('a contract call, and a send to anyone else: unsealed-destination', async () => {
    const h = await setup({ sweep: true })
    expect((await refusal(h.account.sendTransaction({ to: ROUTER, value: 5n, data: '0x12aa3caf' }))).rule).toBe('unsealed-destination')
    expect((await refusal(h.account.transfer({ recipient: B, amount: 5n }))).rule).toBe('unsealed-destination')
    untouched(h)
  })

  it('a transaction whose destination cannot be read: unknown-destination', async () => {
    const h = await setup({ sweep: true })
    expect((await refusal(h.account.sendTransaction({ value: 5n }))).rule).toBe('unknown-destination')
    untouched(h)
  })

  it('a partial send, and any send when the wallet gave no sweep check: partial-spend', async () => {
    const partial = await setup({ sweep: false })
    expect((await refusal(partial.account.transfer({ recipient: SEALED, amount: 5n }))).rule).toBe('partial-spend')
    untouched(partial)
    const unchecked = await setup()
    expect((await refusal(unchecked.account.transfer({ recipient: SEALED, amount: 5n }))).rule).toBe('partial-spend')
    untouched(unchecked)
  })

  it('every operation of a swap or an Earn plan is refused: the approval, the call, the signed order', async () => {
    const h = await setup({ sweep: true })
    const rules = [
      (await refusal(h.account.sendTransaction({ to: TOKEN, value: 0n, data: approveCalldata }))).rule,
      (await refusal(h.account.sendTransaction({ to: ROUTER, value: 0n, data: '0x12aa3caf' }))).rule,
      (await refusal(h.account.signTypedData(typed))).rule,
    ]
    expect(rules).toEqual(['not-a-sweep', 'unsealed-destination', 'off-chain-signature'])
    untouched(h)
  })

  it('a full sweep to a sealed address goes through, written to the ledger before the account signs', async () => {
    const sweeps: BunkerSweep[] = []
    const h = await setup({ isFullSweep: (sweep) => { sweeps.push(sweep); return sweep.amount === 5n } })
    await h.account.transfer({ recipient: SEALED, amount: 5n })
    await h.account.transfer({ token: TOKEN, recipient: SEALED, amount: 5n })
    expect(h.order).toEqual(['transfer: ledger has 1', 'transfer: ledger has 1'])
    expect(h.storage.saved.at(-1)).toEqual([{ chain: 'eip155:1', address: A, reason: 'transaction', at: 42 }])
    expect(sweeps).toMatchObject([
      { chain: 'eip155:1', from: A, destinations: [SEALED], amount: 5n },
      { chain: 'eip155:1', from: A, destinations: [SEALED], amount: 5n, token: TOKEN },
    ])
    expect((sweeps[0]!.intent as WriteIntent).method).toBe('transfer')
    expect('token' in sweeps[0]!).toBe(false)
    expect((await refusal(h.account.transfer({ recipient: SEALED, amount: 4n }))).rule).toBe('partial-spend')
  })

  it("the wallet's own policies still apply, after the bunker rules", async () => {
    const made = await bunkerFor({ sweep: true })
    made.protect('eip155:1', A)
    const mock = createMockAccount({ chain: 'eip155:1', address: A })
    const asked: string[] = []
    const account = made.bunker.account(mock, { confirm: (intent) => { asked.push(intent.method); return false } })
    expect((await refusal(account.sign('hello'))).rule).toBe('off-chain-signature')
    expect(asked).toEqual([]) // refused before the wallet's confirm sheet
    await expect(account.transfer({ recipient: SEALED, amount: 5n })).rejects.toThrow(/not confirmed/)
    expect(asked).toEqual(['transfer'])
    expect(made.ledger.entries()).toEqual([]) // declined: nothing signed, nothing recorded
  })
})

describe("a protected account at the request router's signer", () => {
  const setup = async (options: { sweep?: boolean; isFullSweep?: (sweep: BunkerSweep) => boolean } = {}) => {
    const made = await bunkerFor(options)
    made.protect('eip155:1', A)
    // The site-facing guards are left out on purpose: the request must reach the signer's own guard.
    const h = routerHarness(made.bunker, { wired: false })
    await h.store.grant(SITE, [A], 'eip155:1')
    return { ...made, ...h }
  }

  it('whatever a site asks for is a dapp-request: nothing signed, nothing recorded, no detail on the page', async () => {
    const h = await setup({ sweep: true })
    for (const [method, params] of [
      ['personal_sign', ['0x68656c6c6f', A]],
      ['eth_signTypedData_v4', [A, JSON.stringify(typed)]],
      ['eth_sendTransaction', [{ from: A, to: SEALED, value: '0x5' }]], // even a full sweep to a sealed address
    ] as const) {
      const error = await refusal(h.call(method, params))
      expect(error, method).toBeInstanceOf(BunkerViolationError)
      expect(error.rule, method).toBe('dapp-request')
      expect(error.request, method).toMatchObject({ chain: 'eip155:1', from: A, dapp: true })
      expect(toRelayError(error), method).toEqual({ code: -32603, message: 'Internal error' })
    }
    expect(h.contexts).toEqual([]) // refused before the key was opened
    expect(h.order).toEqual([])
    expect(h.broadcast).toEqual([])
    expect(h.ledger.entries()).toEqual([])
  })

  it('a request whose origin the signer is not told is a site\'s', async () => {
    const h = await setup({ sweep: true })
    let opened = 0
    const inner = async () => { opened++; return { signer: { signMessage: async () => '0x', signTypedData: async () => '0x', signTransaction: async () => '0x' }, dispose: () => undefined } }
    expect((await refusal(h.bunker.signerFor(inner)(A, ETH))).rule).toBe('dapp-request')
    expect(opened).toBe(0)
    // In `warn` mode the key is opened, and each method still says a site asked.
    const warned = await bunkerFor({ mode: 'warn' })
    warned.protect('eip155:1', A)
    const { signer } = await warned.bunker.signerFor(inner)(A, ETH)
    await signer.signMessage('hello')
    expect(warned.warnings.map((w) => [w.rule, w.request.dapp])).toEqual([['dapp-request', true]])
  })

  it("the wallet's own page: a message, a contract call, a send to a stranger and a partial send are refused by their rules", async () => {
    const h = await setup({ sweep: false })
    expect((await refusal(h.own('personal_sign', ['0x68656c6c6f', A]))).rule).toBe('off-chain-signature')
    expect((await refusal(h.own('eth_signTypedData_v4', [A, JSON.stringify(typed)]))).rule).toBe('off-chain-signature')
    const call = await refusal(h.own('eth_sendTransaction', [{ from: A, to: TOKEN, data: approveCalldata }]))
    expect(call.rule).toBe('not-a-sweep')
    expect(call.message).toContain("'contract call'")
    // A token transfer is calldata too: this signer reads no calldata, so it is not a sweep here.
    expect((await refusal(h.own('eth_sendTransaction', [{ from: A, to: TOKEN, data: `0xa9059cbb${SEALED.slice(2).padStart(64, '0')}${'5'.padStart(64, '0')}` }]))).rule).toBe('not-a-sweep')
    expect((await refusal(h.own('eth_sendTransaction', [{ from: A, to: B, value: '0x5' }]))).rule).toBe('unsealed-destination')
    expect((await refusal(h.own('eth_sendTransaction', [{ from: A, to: SEALED, value: '0x5' }]))).rule).toBe('partial-spend')
    expect(h.order).toEqual([])
    expect(h.ledger.entries()).toEqual([])
  })

  it("the wallet's own page: a full native sweep to a sealed address is signed and broadcast, recorded first", async () => {
    const sweeps: BunkerSweep[] = []
    const h = await setup({ isFullSweep: (sweep) => { sweeps.push(sweep); return true } })
    expect(await h.own('eth_sendTransaction', [{ from: A, to: SEALED, value: '0x5' }])).toBe(`0x${'ab'.repeat(32)}`)
    expect(h.order).toEqual(['signTransaction: ledger has transaction'])
    expect(h.broadcast).toEqual(['0xraw'])
    expect(sweeps).toEqual([{ chain: 'eip155:1', from: A, destinations: [SEALED], amount: 5n }])
    expect(h.contexts[0]).toMatchObject({ origin: WALLET })
  })
})

describe('before a sheet opens: check()', () => {
  it('a swap and an Earn plan of a protected account are refused before their sheet', async () => {
    const { bunker, protect, ledger } = await bunkerFor({ sweep: true })
    protect('eip155:1', A)
    const window = memoryApprovalWindow()
    const approvals = new ApprovalQueue(window)
    const gate = new ReviewGate()
    const review = reviewSwapPlan(approvals, gate, { origin: WALLET, account: A, providerLabel: 'Uniswap', fromSymbol: 'USDC', fromDecimals: 6, toSymbol: 'ETH', toDecimals: 18, fromChainName: 'Ethereum', toChainName: 'Ethereum', own: [A] })
    const reviewExecution = async (plan: Parameters<typeof review>[0]) => {
      await bunker.check({ kind: 'other', what: 'swap', chain: plan.fromChain, from: A })
      return review(plan)
    }
    const swap = await refusal(reviewExecution({ fromChain: 'eip155:1' } as Parameters<typeof review>[0]))
    expect(swap.rule).toBe('not-a-sweep')
    expect(swap.message).toContain("'swap'")

    const plan: EarnPlan = { approvals: [], tx: { to: ROUTER, value: '0' } }
    const earn = async () => {
      await bunker.check({ kind: 'other', what: 'earn', chain: ETH.caip2, from: A })
      await reviewEarnPlan(approvals, gate, { origin: WALLET, account: A, module: 'Aave v3', action: 'Supply', network: ETH, facts: [] }, plan)
    }
    expect((await refusal(earn())).rule).toBe('not-a-sweep')
    await flush()
    expect(window.opened).toEqual([])
    expect(gate.pending).toBe(0)
    expect(ledger.entries()).toEqual([]) // check() is the rules alone
  })

  it('a connection, a dApp request, and a send form', async () => {
    const { bunker, protect } = await bunkerFor({ isFullSweep: (sweep) => sweep.amount === 9n && sweep.token === undefined })
    protect('eip155:1', A)
    expect((await refusal(bunker.check({ kind: 'session', chain: 'eip155:1', from: A }))).rule).toBe('dapp-request')
    expect((await refusal(bunker.check({ kind: 'send', chain: 'eip155:1', from: A, destinations: [SEALED], amount: 9n, dapp: true }))).rule).toBe('dapp-request')
    expect((await refusal(bunker.check({ kind: 'send', chain: 'eip155:1', from: A, destinations: [SEALED], amount: 8n }))).rule).toBe('partial-spend')
    expect((await refusal(bunker.check({ kind: 'send', chain: 'eip155:1', from: A, destinations: [SEALED], amount: 9n, token: TOKEN }))).rule).toBe('partial-spend')
    await expect(bunker.check({ kind: 'send', chain: 'eip155:1', from: A, destinations: [SEALED], amount: 9n })).resolves.toBeUndefined()
    // The key is one on every EVM network: protected on Ethereum is protected on Base.
    expect((await refusal(bunker.check({ kind: 'message', chain: 'eip155:8453', from: A.toLowerCase() }))).rule).toBe('off-chain-signature')
    expect(await bunker.isProtected('eip155:10', A)).toBe(true)
  })
})

describe('an account that is not protected', () => {
  it('signs, connects and sends as before; each signature is recorded', async () => {
    const { bunker, ledger } = await bunkerFor()
    const mock = createMockAccount({ chain: 'eip155:1', address: A, signTypedData: true })
    const account = bunker.account(mock) as typeof mock & { signTypedData(t: unknown): Promise<string> }
    await account.sign('hello')
    await account.signTypedData(typed)
    await account.sendTransaction({ to: ROUTER, value: 1n, data: '0x12aa3caf' })
    expect(ledger.entries('eip155:1', A).map((e) => e.reason)).toEqual(['message', 'typed-data', 'transaction'])
    await expect(bunker.check({ kind: 'session', chain: 'eip155:1', from: A })).resolves.toBeUndefined()
    expect(await bunker.isProtected('eip155:1', A)).toBe(false)

    const h = routerHarness(bunker)
    await h.store.grant(SITE, [A], 'eip155:1')
    expect(await h.call('personal_sign', ['0x68656c6c6f', A])).toBe('0xmessage')
    expect(await h.call('eth_sendTransaction', [{ from: A, to: ROUTER, data: '0x12aa3caf' }])).toBe(`0x${'ab'.repeat(32)}`)
  })
})
