import { describe, expect, it } from 'vitest'
import { createMockAccount } from '../src/mock-account.js'

// The mock account reports gas units on its quote only when asked (`gas`), as wallet-evm does: the call's own gasLimit,
// else that figure. Without it, `{ fee }` alone — an account that does not report its estimate.
describe('createMockAccount({ gas })', () => {
  it('answers { fee } by default, as before', async () => {
    expect(await createMockAccount({ fee: 7n }).quoteSendTransaction({ to: '0x1' })).toEqual({ fee: 7n })
  })

  it('answers { fee, gas }: the gasLimit when the call carries one, else the figure', async () => {
    const a = createMockAccount({ fee: 7n, gas: 600_000n })
    expect(await a.quoteSendTransaction({ to: '0x1' })).toEqual({ fee: 7n, gas: 600_000n })
    expect(await a.quoteSendTransaction({ to: '0x1', gasLimit: 880_000n })).toEqual({ fee: 7n, gas: 880_000n })
    expect(a.calls.filter((c) => c.method === 'quoteSendTransaction')).toHaveLength(2)
  })
})
