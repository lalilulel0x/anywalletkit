import { describe, expect, it } from 'vitest'
import { parseTransaction, type EIP1193Provider, type Hex } from 'viem'
import { WalletManagerEvm } from '../src/index.js'

// quoteSendTransaction / quoteTransfer report the gas units their fee prices (`gas`): the transaction's own gasLimit,
// else the node's estimate without the send's headroom. The swap engine builds an `ownGasEstimate` call's explicit
// gas limit on it (2026-12-04: a KyberSwap swap sent with the estimate × 1.2 ran out of gas). The fee is unchanged.

const SEED = 'test test test test test test test test test test test junk'
const ROUTER = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5'
const TO = '0x000000000000000000000000000000000000bEEF'
const BLOCK = { number: '0x10', baseFeePerGas: '0x3b9aca00', gasLimit: '0x1c9c380', gasUsed: '0x0', timestamp: '0x1', hash: '0x' + '11'.repeat(32), parentHash: '0x' + '22'.repeat(32), transactions: [], miner: '0x' + '00'.repeat(20), difficulty: '0x1', extraData: '0x', logsBloom: '0x' + '00'.repeat(256), nonce: '0x0000000000000000', receiptsRoot: '0x' + '00'.repeat(32), sha3Uncles: '0x' + '00'.repeat(32), size: '0x0', stateRoot: '0x' + '00'.repeat(32), totalDifficulty: '0x0', transactionsRoot: '0x' + '00'.repeat(32), uncles: [], mixHash: '0x' + '00'.repeat(32) }

function node(estimate: bigint) {
  const sent: Hex[] = []
  let estimates = 0
  const h: Record<string, (p: unknown[]) => unknown> = {
    eth_chainId: () => '0x2105', eth_blockNumber: () => '0x10', eth_getBlockByNumber: () => BLOCK,
    eth_gasPrice: () => '0x3b9aca00', eth_maxPriorityFeePerGas: () => '0x1',
    eth_estimateGas: () => { estimates++; return `0x${estimate.toString(16)}` },
    eth_getTransactionCount: () => '0x0', eth_getBalance: () => '0xde0b6b3a7640000', eth_call: () => '0x',
    eth_getTransactionByHash: () => null,
    eth_sendRawTransaction: (p) => { sent.push(p[0] as Hex); return '0x' + 'ab'.repeat(32) },
  }
  const provider = { request: async ({ method, params }: { method: string; params?: unknown }) => { const f = h[method]; if (!f) throw new Error(`unmocked ${method}`); return f((params as unknown[]) ?? []) } } as unknown as EIP1193Provider
  return { sent, provider, estimates: () => estimates }
}

describe('quoteSendTransaction reports the gas units it prices', () => {
  it('the estimate when the transaction carries no gasLimit; fee = gas × fee cap, as before', async () => {
    const net = node(989_280n)
    const a = await new WalletManagerEvm(SEED, { provider: net.provider, chainId: 8453 }).getAccount(0)
    const q = await a.quoteSendTransaction({ to: ROUTER, data: '0xe21fd0e9', value: 0n })
    expect(q.gas).toBe(989_280n)
    expect(q.fee % q.gas).toBe(0n)
    expect(q.fee / q.gas).toBeGreaterThan(0n)
    expect(net.estimates()).toBe(1)
  })

  it('the gasLimit when the transaction carries one, without estimating', async () => {
    const net = node(989_280n)
    const a = await new WalletManagerEvm(SEED, { provider: net.provider, chainId: 8453 }).getAccount(0)
    const est = await a.quoteSendTransaction({ to: ROUTER, data: '0xe21fd0e9', value: 0n })
    const limited = await a.quoteSendTransaction({ to: ROUTER, data: '0xe21fd0e9', value: 0n, gasLimit: 2_634_618n })
    expect(limited.gas).toBe(2_634_618n)
    expect(limited.fee).toBe((est.fee / est.gas) * 2_634_618n)
    expect(net.estimates()).toBe(1)
  })

  it('quoteTransfer too; a send with that gasLimit signs exactly it (no headroom on a caller limit)', async () => {
    const net = node(21_000n)
    const a = await new WalletManagerEvm(SEED, { provider: net.provider, chainId: 8453 }).getAccount(0)
    expect((await a.quoteTransfer({ recipient: TO, amount: 1n })).gas).toBe(21_000n)
    await a.sendTransaction({ to: TO, value: 1n, gasLimit: 127_300n })
    expect(parseTransaction(net.sent[0]!).gas).toBe(127_300n)
  })
})
