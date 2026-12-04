/**
 * The testnet lock (RFC 0001, section 5.3 and open question Q2).
 *
 * Two things are not settled, and either one can move every key:
 *
 *   1. how a leanSPHINCS key is derived from the BIP-39 seed (ERC-8499 is a Draft and defines no
 *      leanSPHINCS key type yet; this package uses a draft key type of its own), and
 *   2. this package's audit.
 *
 * Until both are, nothing here acts for a mainnet. Every place that ties a key to a chain goes
 * through {@link assertPqTestnet}: both signers, the binding commitment, and (when they exist) the
 * account and vault address builders of Steps 2 and 3. A chain that is not on the list below is
 * refused, so a new or unknown network is locked by default.
 *
 * What is not behind the lock: the scheme functions (`leanSphincsKeygen`, `leanSphincsSign`,
 * `leanSphincsVerify`) and the derivation. They take no chain; they are the scheme itself, for tests
 * and for other implementations to check against. And for a transaction hash, which does not show
 * its chain, the lock rests on the chain the caller states.
 *
 * The list is the SDK's own table of default testnets (`DEFAULT_TESTNETS` in
 * `@anywalletkit/networks`); a test keeps the two equal.
 */
import { SignerError } from '@anywalletkit/core'

/**
 * `true` while the leanSPHINCS key type is a draft and the package is unaudited. It becomes `false`
 * in the release that takes the key type a published proposal defines, pins its vectors in
 * `conformance`, and follows an independent audit. Not an option: there is no way to pass it in.
 */
export const PQ_TESTNET_ONLY = true as boolean

/** CAIP-2 ids of the networks this package acts for while {@link PQ_TESTNET_ONLY} holds. */
export const PQ_TESTNET_CHAINS: readonly string[] = Object.freeze([
  'eip155:11155111', // Sepolia
  'eip155:84532', // Base Sepolia
  'eip155:421614', // Arbitrum Sepolia
  'eip155:11155420', // OP Sepolia
  'eip155:80002', // Polygon Amoy
  'eip155:97', // BSC testnet
  'eip155:10143', // Monad testnet
  'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', // Solana devnet
  'bip122:00000000da84f2bafbbc53dee25a72ae', // Bitcoin testnet4
  'ton:-3', // TON testnet
  'tron:nile', // Tron Nile
  'near:testnet',
  'zcash:testnet',
])

/** True when this package may act for `chain` today. */
export function isPqChainAllowed(chain: string): boolean {
  return !PQ_TESTNET_ONLY || PQ_TESTNET_CHAINS.includes(chain)
}

/**
 * Throws unless this package may act for `chain`. `what` names the refused action in the message.
 *
 * @throws {@link SignerError} for a missing chain, and for any chain that is not a listed testnet
 * while {@link PQ_TESTNET_ONLY} holds.
 */
export function assertPqTestnet(chain: string | undefined, what: string): asserts chain is string {
  if (typeof chain !== 'string' || chain === '') throw new SignerError(`${what} needs the CAIP-2 id of the chain it is for.`)
  if (!isPqChainAllowed(chain)) {
    throw new SignerError(
      `${what} is locked to testnets: '${chain}' is not one of this package's testnets. The leanSPHINCS key type is a draft and the package is unaudited (RFC 0001, Q2); mainnet opens in the release that settles both.`,
    )
  }
}
