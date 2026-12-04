import type { ExposureLedger, ExposureReason } from './ledger.js'
import { sealability, type SealabilityCode } from './sealability.js'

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

/**
 * One fact of a report, as a code an app can translate and style:
 * - a {@link SealabilityCode}: what the address type allows. Always first.
 * - `imported-key`: no seed stands behind the key, so a seed-ownership proof cannot recover it.
 * - an {@link ExposureReason}, one for each way the ledger knows the key was exposed: `transaction`,
 *   `message` and `typed-data` (this wallet signed one), `dapp-session` (a dApp connection handed out
 *   the public key), `on-chain` (a scan found a transaction of the key on the chain, signed by this
 *   wallet or by another copy of the key).
 * - `no-probe`: `unknown` because no probe was given for this chain family, so the chain was not asked.
 * - `probe-failed`: `unknown` because the probe was asked and could not tell (an RPC error, a network
 *   that did not answer).
 */
export type ExposureCode = SealabilityCode | 'imported-key' | ExposureReason | 'no-probe' | 'probe-failed'

/** The default sentence of each code that is not a {@link SealabilityCode} (those come from `sealability`). */
const SENTENCES: Record<Exclude<ExposureCode, SealabilityCode>, string> = {
  'imported-key': 'Imported private key: no seed stands behind it, so a seed-ownership proof cannot recover it.',
  transaction: 'This wallet signed a transaction with this key.',
  message: 'This wallet signed a message with this key.',
  'typed-data': 'This wallet signed typed data with this key.',
  'dapp-session': 'A dApp connection handed out this public key.',
  'on-chain': 'The chain shows a transaction signed by this key.',
  'no-probe': 'No probe was given for this chain, so the chain was not asked; treat this key as exposed.',
  'probe-failed': 'The chain could not be asked; treat this key as exposed.',
}

/** The state of one account. */
export interface ExposureReport extends ScanAccount {
  /**
   * `sealed`: the public key has not been shown, as far as the chain and this device know.
   * `exposed`: it has. `unsealable`: it cannot be hidden on this chain. `unknown`: no answer;
   * treat as exposed.
   */
  status: 'sealed' | 'exposed' | 'unsealable' | 'unknown'
  /**
   * Why, as codes: the address type first, then `imported-key` when it applies, then what the
   * status rests on — one code per recorded exposure (oldest first) when `exposed`; `no-probe` or
   * `probe-failed` when `unknown` for a sealable address. An address type this table does not know
   * is `unknown` by its first code alone (`unknown-address-type`, `unknown-chain`).
   */
  codes: ExposureCode[]
  /** Sentences an app can show: `reasons[i]` is the default English text of `codes[i]`. */
  reasons: string[]
  /**
   * `exposed`: when this ledger first learned of it, Unix milliseconds. For `on-chain` that is when a
   * scan found the transaction, not when it was sent. Absent when the key is not known to be exposed.
   */
  firstExposedAt?: number
}

/**
 * The exposure of every account: what the address type allows, what this device signed (the
 * ledger), and what the chain shows (the probes). A key the chain shows as used is recorded in the
 * ledger, so the answer survives an RPC outage. An exposed key's report lists every way the ledger
 * knows it was exposed, the same on every later scan.
 *
 * Probes query an RPC for every address, which links the addresses at that provider. Use the
 * user's own RPC where privacy matters.
 */
export async function scanExposure(accounts: readonly ScanAccount[], options: { ledger: ExposureLedger; probes?: Record<string, ExposureProbe>; now?: () => number }): Promise<ExposureReport[]> {
  const reports: ExposureReport[] = []
  for (const account of accounts) {
    const info = sealability(account.chain, account.address)
    const codes: ExposureCode[] = [info.code]
    const reasons = [info.why]
    const say = (code: Exclude<ExposureCode, SealabilityCode>) => { codes.push(code); reasons.push(SENTENCES[code]) }
    if (!account.seedRooted) say('imported-key')
    let status: ExposureReport['status']
    if (info.sealability === 'unsealable') status = 'unsealable'
    else if (options.ledger.isExposed(account.chain, account.address)) status = 'exposed'
    else if (info.sealability === 'unknown') status = 'unknown' // the first code says why: this table does not know the address type
    else {
      const probe = options.probes?.[account.chain.split(':')[0] ?? '']
      const seen = probe ? await probe(account).catch(() => undefined) : undefined
      if (seen === true) {
        status = 'exposed'
        await options.ledger.record({ chain: account.chain, address: account.address, reason: 'on-chain', at: (options.now ?? Date.now)() })
      } else if (seen === false) status = 'sealed'
      else {
        status = 'unknown'
        say(probe ? 'probe-failed' : 'no-probe')
      }
    }
    let firstExposedAt: number | undefined
    if (status === 'exposed') {
      // What the ledger holds for the key, one entry per reason: a find on the chain reads "on-chain" on this
      // scan and on every later one, never "this wallet signed".
      for (const entry of options.ledger.entries(account.chain, account.address)) {
        say(entry.reason)
        if (firstExposedAt === undefined || entry.at < firstExposedAt) firstExposedAt = entry.at
      }
    }
    reports.push({ ...account, status, codes, reasons, ...(firstExposedAt !== undefined ? { firstExposedAt } : {}) })
  }
  return reports
}

/**
 * EVM probe: the key is exposed when its nonce is above zero on ANY of `chains`. One key is the
 * same address on every EVM network, so a transaction on an L2 exposes the mainnet account too.
 * The nonce is read at `pending`: a transaction waiting in the mempool has already shown the key.
 * `request` is a JSON-RPC call on the given network; the networks are asked together. A network
 * that fails makes the answer `undefined`, unless another network already shows a transaction. So
 * does an empty `chains`: nothing was asked.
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
    // No network asked is no answer: an empty `chains` must not read as "nothing signed anywhere".
    return answers.length === 0 || answers.includes(undefined) ? undefined : false
  }
}

/**
 * Why {@link nextSealedIndex} found no address:
 * - `cannot-tell`: `isUsed` could not say whether an address has been used. The search stops there:
 *   the index is neither skipped nor taken.
 * - `none-found`: every index tried is used or in the ledger.
 * - `unsealable`: addresses of this chain or path cannot hide their key, so none can be sealed.
 */
export type SealedIndexErrorCode = 'cannot-tell' | 'none-found' | 'unsealable'

/** Thrown by {@link nextSealedIndex}. `index` and `address` say where the search stopped (`cannot-tell`, `unsealable`). */
export class SealedIndexError extends Error {
  readonly code: SealedIndexErrorCode
  readonly index: number | undefined
  readonly address: string | undefined
  constructor(code: SealedIndexErrorCode, message: string, at: { index?: number; address?: string } = {}) {
    super(message)
    this.name = 'SealedIndexError'
    this.code = code
    this.index = at.index
    this.address = at.address
  }
}

/**
 * The first index, from `from`, whose address is sealed: unused on the chain (`isUsed`) and absent
 * from the ledger. The place a protected account sweeps to.
 *
 * `isUsed` answers `true`, `false`, or `undefined` when it could not tell (the RPC is down). An
 * address is taken only on a plain `false`: on `undefined` the search stops with
 * {@link SealedIndexError} `cannot-tell`, because skipping the index would leave a gap and taking it
 * could sweep to an address the chain already knows. An error `isUsed` throws is passed on as it is.
 *
 * @throws {@link SealedIndexError} `cannot-tell`, `none-found` or `unsealable`.
 */
export async function nextSealedIndex(options: {
  chain: string
  addressAt: (index: number) => string | Promise<string>
  /** Has the chain ever seen this address (a nonce, a spent or unspent output, any history)? `undefined`: could not tell. */
  isUsed: (address: string) => boolean | undefined | Promise<boolean | undefined>
  ledger: ExposureLedger
  from?: number
  /** How many indexes to try before giving up. Default 100. */
  limit?: number
}): Promise<{ index: number; address: string }> {
  const from = options.from ?? 0
  const limit = options.limit ?? 100
  for (let index = from; index < from + limit; index++) {
    const address = await options.addressAt(index)
    if (sealability(options.chain, address).sealability !== 'sealable') throw new SealedIndexError('unsealable', `Addresses of ${options.chain} at this path cannot be sealed.`, { index, address })
    if (options.ledger.isExposed(options.chain, address)) continue
    const used: unknown = await options.isUsed(address)
    if (used === false) return { index, address }
    if (used !== true) throw new SealedIndexError('cannot-tell', `Could not tell whether ${address} (index ${index}) has been used on ${options.chain}; no address was picked.`, { index, address })
  }
  throw new SealedIndexError('none-found', `No sealed address in indexes ${from}..${from + limit - 1}.`)
}
