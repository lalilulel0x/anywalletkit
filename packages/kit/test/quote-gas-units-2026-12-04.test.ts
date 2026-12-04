import { describe, expect, it } from 'vitest'
import { createMockAccount } from '@anywalletkit/conformance'
import { applyPolicies } from '../src/index.js'

// 2026-12-04: the swap engine sends an `ownGasEstimate` call with an explicit gas limit built on the gas units the
// account's quoteSendTransaction reports (`gas`). Behind the kit's policies that read passes through untouched, and a
// `maxFee` cap prices the write as it is sent: with that gas limit, not the bare estimate.

const ROUTER = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5'
const ESTIMATE = 1_000_000n

/** An EVM account whose quote prices the transaction's own gasLimit, else its estimate, at 1 wei per gas. */
function account() {
  const a = createMockAccount({ chain: 'eip155:1', address: '0x4444444444444444444444444444444444444444', gas: ESTIMATE })
  return Object.assign(a, {
    quoteSendTransaction: async (tx: unknown) => {
      const limit = (tx as { gasLimit?: bigint }).gasLimit
      const gas = limit ?? ESTIMATE
      return { fee: gas, gas }
    },
  })
}

describe('quoteSendTransaction behind the policies', () => {
  it('reports the gas units as the account does', async () => {
    const wrapped = applyPolicies(account(), { maxFee: { 'eip155:1': 10n ** 18n } })
    expect(await wrapped.quoteSendTransaction({ to: ROUTER, data: '0xe21fd0e9' })).toEqual({ fee: ESTIMATE, gas: ESTIMATE })
    expect(await wrapped.quoteSendTransaction({ to: ROUTER, data: '0xe21fd0e9', gasLimit: 1_400_000n })).toEqual({ fee: 1_400_000n, gas: 1_400_000n })
  })

  it('a maxFee cap prices the gas limit the write carries', async () => {
    const wrapped = applyPolicies(account(), { maxFee: { 'eip155:1': 1_200_000n } })
    await expect(wrapped.sendTransaction({ to: ROUTER, data: '0xe21fd0e9', value: 0n })).resolves.toMatchObject({ hash: expect.any(String) })
    await expect(wrapped.sendTransaction({ to: ROUTER, data: '0xe21fd0e9', value: 0n, gasLimit: 1_400_000n } as never)).rejects.toMatchObject({ policy: 'maxFee' })
  })
})
