/** The exposure scan over the extension's own networks table and RPC transport. */
import { evmNonceProbe, type ExposureProbe } from '@anywalletkit/bunker'
import type { EvmNetwork, NetworksTable } from '../networks.js'

/** Where the EVM probe reads from: the wallet's networks and its RPC call, the ones the request router uses. */
export interface EvmExposureProbeOptions {
  /** The wallet's networks ({@link NetworksTable}). */
  networks: Pick<NetworksTable, 'get'>
  /** The wallet's RPC transport (`RouterDeps.rpc`): reads go to its own endpoints. */
  rpc: (network: EvmNetwork, method: string, params: unknown[]) => Promise<unknown>
  /**
   * The EVM networks to ask, as CAIP-2 ids. One key is one address on all of them, and a transaction on
   * any exposes it everywhere, so name every network the user may have used: the answer is only as good
   * as this list. Every network named is told about every address scanned.
   */
  chains: readonly string[]
}

/**
 * `evmNonceProbe` on the extension's networks: the pending nonce of the address on each of `chains`.
 * A network that is not in the table, or does not answer, makes the answer "cannot tell" (never
 * "sealed"), unless another network already shows a transaction.
 */
export function evmExposureProbe(options: EvmExposureProbeOptions): ExposureProbe {
  if (options.chains.length === 0) throw new TypeError('Choose at least one EVM network to scan.')
  return evmNonceProbe(options.chains, async (chain, method, params) => {
    const network = await options.networks.get(chain)
    if (!network) throw new Error(`${chain} is not in the networks table.`)
    return options.rpc(network, method, params)
  })
}
