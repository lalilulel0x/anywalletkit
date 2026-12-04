import type { IWalletAccount, IWalletAccountReadOnly, Receipt, TransferOptions, TransferResult } from '@anywalletkit/core'

export interface MockCall { method: string; args: unknown[] }

export interface MockAccountOptions {
  chain?: string
  address?: string
  balance?: bigint
  tokenBalances?: Record<string, bigint>
  fee?: bigint
  /**
   * Gas units `quoteSendTransaction` reports with its fee (`{ fee, gas }`, as wallet-evm does): the call's own
   * `gasLimit` when it carries one, else this figure (the "estimate"). Unset: it answers `{ fee }` only, an account
   * that does not report its estimate.
   */
  gas?: bigint
  /** Receipt returned for any hash; default a successful one. */
  receipt?: Receipt | undefined
  /** Also expose swap2's `sendSerializedTransaction` hook (Solana aggregator legs), recorded in `sent` with its expectation. */
  serialized?: boolean
  /**
   * Also expose `signTypedData` (EVM), recorded in `calls` as `signTypedData` with the typed data it was given; it
   * answers {@link MOCK_TYPED_DATA_SIGNATURE}. Permit2 signature-transfer swaps need it.
   */
  signTypedData?: boolean
}

/** What a mock account's `signTypedData` answers: 65 bytes, the length of an EOA signature. */
export const MOCK_TYPED_DATA_SIGNATURE = `0x${'5a'.repeat(65)}`

/**
 * An account that records every call. Protocol module unit tests use it to
 * prove that `quote*` never sends and that writes go through `sendTransaction`.
 */
export function createMockAccount(opts: MockAccountOptions = {}): IWalletAccount & { calls: MockCall[]; sent: unknown[] } {
  const calls: MockCall[] = []
  const sent: unknown[] = []
  const rec = <T>(method: string, args: unknown[], value: T): T => { calls.push({ method, args }); return value }
  const address = opts.address ?? '0x000000000000000000000000000000000000dEaD'
  const fee = opts.fee ?? 21_000n
  let n = 0
  const nextHash = () => `0x${(++n).toString(16).padStart(64, '0')}`

  const readOnly: IWalletAccountReadOnly = {
    chain: opts.chain ?? 'eip155:1',
    getAddress: async () => rec('getAddress', [], address),
    getBalance: async () => rec('getBalance', [], opts.balance ?? 0n),
    getTokenBalance: async (token) => rec('getTokenBalance', [token], opts.tokenBalances?.[token] ?? 0n),
    quoteSendTransaction: async (tx) => {
      if (opts.gas === undefined) return rec('quoteSendTransaction', [tx], { fee })
      const limit = (tx as { gasLimit?: unknown } | null)?.gasLimit
      return rec('quoteSendTransaction', [tx], { fee, gas: typeof limit === 'bigint' ? limit : opts.gas })
    },
    quoteTransfer: async (o: TransferOptions) => rec('quoteTransfer', [o], { fee }),
    getTransactionReceipt: async (hash) => rec('getTransactionReceipt', [hash], 'receipt' in opts ? opts.receipt : { hash, status: 1 as const }),
    verify: async (m, s) => rec('verify', [m, s], true),
  }
  const account: IWalletAccount & { calls: MockCall[]; sent: unknown[] } = {
    ...readOnly,
    calls, sent,
    needsNetwork: false,
    sign: async (m) => rec('sign', [m], '0xsig'),
    signTransaction: async (tx) => rec('signTransaction', [tx], '0xsigned'),
    sendTransaction: async (tx): Promise<TransferResult> => { sent.push(tx); return rec('sendTransaction', [tx], { hash: nextHash(), fee }) },
    transfer: async (o): Promise<TransferResult> => { sent.push(o); return rec('transfer', [o], { hash: nextHash(), fee }) },
    toReadOnlyAccount: () => readOnly,
    dispose: () => { rec('dispose', [], undefined) },
  }
  if (opts.signTypedData) {
    Object.assign(account, {
      signTypedData: async (typed: unknown): Promise<string> => rec('signTypedData', [typed], MOCK_TYPED_DATA_SIGNATURE),
    })
  }
  if (opts.serialized) {
    Object.assign(account, {
      sendSerializedTransaction: async (serializedTx: string, expect: unknown, options?: unknown): Promise<TransferResult> => { sent.push({ serializedTx, expect }); return rec('sendSerializedTransaction', options === undefined ? [serializedTx, expect] : [serializedTx, expect, options], { hash: nextHash(), fee }) },
    })
  }
  return account
}
