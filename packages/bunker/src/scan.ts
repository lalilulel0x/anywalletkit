import type { ExposureLedger } from './ledger.js'
import { sealability } from './sealability.js'

/** One account to check. */
export interface ScanAccount {
  /** CAIP-2 chain id. */
  chain: string
  address: string
  /**
   * Was the key derived from a mnemonic? An imported private key has no seed behind it, so a
   * seed-ownership proof can never rescue it (RFC 0001, section 9).
   */
  seedRooted: boolean
}

/**
 * Asks the chain whether the key has signed anything visible: `true` yes, `false` no, `undefined`
 * could not tell (no RPC, an error). One probe per chain family; EVM ships below.
 */
export type ExposureProbe = (account: ScanAccount) => Promise<boolean | undefined>

/** The state of one account. */
export interface ExposureReport extends ScanAccount {
  /**
   * `sealed`: the public key has not been shown, as far as the chain and this device know.
   * `exposed`: it has. `unsealable`: it cannot be hidden on this chain. `unknown`: no answer;
   * treat as exposed.
   */
  status: 'sealed' | 'exposed' | 'unsealable' | 'unknown'
  /** Sentences an app can show. */
  reasons: string[]
}

/**
 * The exposure of every account: what the address type allows, what this device signed (the
 * ledger), and what the chain shows (the probes). A key the chain shows as used is recorded in the
 * ledger, so the answer survives an RPC outage.
 *
 * Probes query an RPC for every address, which links the addresses at that provider. Use the
 * user's own RPC where privacy matters.
 */
export async function scanExposure(accounts: readonly ScanAccount[], options: { ledger: ExposureLedger; probes?: Record<string, ExposureProbe>; now?: () => number }): Promise<ExposureReport[]> {
  const reports: ExposureReport[] = []
  for (const account of accounts) {
    const info = sealability(account.chain, account.address)
    const reasons = [info.why]
    if (!account.seedRooted) reasons.push('Imported private key: no seed stands behind it, so a seed-ownership proof cannot recover it.')
    let status: ExposureReport['status']
    if (info.sealability === 'unsealable') status = 'unsealable'
    else if (options.ledger.isExposed(account.chain, account.address)) {
      status = 'exposed'
      reasons.push('This wallet has signed with this key.')
    } else {
      const ns = account.chain.split(':')[0] ?? ''
      const seen = info.sealability === 'sealable' ? await options.probes?.[ns]?.(account).catch(() => undefined) : undefined
      if (seen === true) {
        status = 'exposed'
        reasons.push('The chain shows a transaction signed by this key.')
        await options.ledger.record({ chain: account.chain, address: account.address, reason: 'on-chain', at: (options.now ?? Date.now)() })
      } else if (seen === false) status = 'sealed'
      else {
        status = 'unknown'
        reasons.push('The chain could not be asked; treat this key as exposed.')
      }
    }
    reports.push({ ...account, status, reasons })
  }
  return reports
}

/**
 * EVM probe: the key is exposed when its nonce is above zero on ANY of `chains`. One key is the
 * same address on every EVM network, so a transaction on an L2 exposes the mainnet account too.
 * The nonce is read at `pending`: a transaction waiting in the mempool has already shown the key.
 * `request` is a JSON-RPC call on the given network; the networks are asked together. A network
 * that fails makes the answer `undefined`, unless another network already shows a transaction.
 */
export function evmNonceProbe(chains: readonly string[], request: (chain: string, method: string, params: unknown[]) => Promise<unknown>): ExposureProbe {
  return async (account) => {
    const answers = await Promise.all(chains.map(async (chain) => {
      try {
        const nonce = await request(chain, 'eth_getTransactionCount', [account.address, 'pending'])
        return typeof nonce === 'string' && /^0x[0-9a-f]+$/i.test(nonce) ? BigInt(nonce) > 0n : undefined
      } catch {
        return undefined
      }
    }))
    if (answers.includes(true)) return true
    return answers.includes(undefined) ? undefined : false
  }
}

/**
 * The first index, from `from`, whose address is sealed: unused on the chain (`isUsed`) and absent
 * from the ledger. The place a protected account sweeps to.
 */
export async function nextSealedIndex(options: {
  chain: string
  addressAt: (index: number) => string | Promise<string>
  /** Has the chain ever seen this address (a nonce, a spent or unspent output, any history)? */
  isUsed: (address: string) => boolean | Promise<boolean>
  ledger: ExposureLedger
  from?: number
  /** How many indexes to try before giving up. Default 100. */
  limit?: number
}): Promise<{ index: number; address: string }> {
  const from = options.from ?? 0
  const limit = options.limit ?? 100
  for (let index = from; index < from + limit; index++) {
    const address = await options.addressAt(index)
    if (sealability(options.chain, address).sealability !== 'sealable') throw new Error(`Addresses of ${options.chain} at this path cannot be sealed.`)
    if (!options.ledger.isExposed(options.chain, address) && !(await options.isUsed(address))) return { index, address }
  }
  throw new Error(`No sealed address in indexes ${from}..${from + limit - 1}.`)
}
