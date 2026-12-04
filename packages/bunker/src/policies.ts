import type { Policies, WriteIntent } from '@anywalletkit/kit'
import type { ExposureLedger, ExposureReason } from './ledger.js'

/** Why Bunker mode refused a write. */
export type BunkerRule =
  /** A message or typed-data signature: it exposes the key and moves nothing to safety. */
  | 'off-chain-signature'
  /** An approval, a revoke or another transaction that is not a sweep. */
  | 'not-a-sweep'
  /** The destination could not be read. */
  | 'unknown-destination'
  /** A destination that is not a sealed address of this wallet. */
  | 'unsealed-destination'
  /** A send that leaves funds behind on a key the send itself exposes. */
  | 'partial-spend'

/** Thrown from the `confirm` hook in `enforce` mode; the kit signs nothing. */
export class BunkerViolationError extends Error {
  readonly rule: BunkerRule
  readonly intent: WriteIntent
  constructor(rule: BunkerRule, message: string, intent: WriteIntent) {
    super(message)
    this.name = 'BunkerViolationError'
    this.rule = rule
    this.intent = intent
  }
}

/** Options for {@link bunkerPolicies}. */
export interface BunkerOptions {
  /** Is the writing account in the bunker? The app decides who is (by balance, by user choice). */
  protect: (intent: WriteIntent) => boolean | Promise<boolean>
  /**
   * Is `address` a sealed address of this wallet: derived from the same seed, never used on-chain
   * and absent from the ledger? Use `nextSealedIndex` to pick one, or a vault address.
   */
  isSealedDestination: (chain: string, address: string) => boolean | Promise<boolean>
  /**
   * Does this send move the whole balance of its asset? A partial send exposes the key and leaves
   * the rest behind it. Without this check, `enforce` mode refuses every send of a protected account.
   */
  isFullSweep?: (intent: WriteIntent) => boolean | Promise<boolean>
  /** `enforce` (default) refuses. `warn` calls {@link BunkerOptions.onWarning} and lets `inner.confirm` decide. */
  mode?: 'enforce' | 'warn'
  /** `warn` mode: told what `enforce` would have refused, before `inner.confirm` runs. */
  onWarning?: (rule: BunkerRule, message: string, intent: WriteIntent) => void | Promise<void>
  /**
   * When the ledger cannot be saved for a write this package does not guard (an account that is not protected, or
   * `warn` mode): `refuse` (default) signs nothing; `continue` tells {@link BunkerOptions.onLedgerError} and lets the
   * write go on. The exposure then stays known in memory until the app restarts, and the chain scan finds a
   * transaction later; an off-chain signature is lost to the ledger. A protected account in `enforce` mode is always
   * refused.
   */
  ledgerFailure?: 'refuse' | 'continue'
  /** `ledgerFailure: 'continue'`: told what the storage threw, before the write goes on. */
  onLedgerError?: (error: unknown, intent: WriteIntent) => void | Promise<void>
  /** The app's own policies. Their lists and fee caps apply unchanged; their `confirm` runs after the bunker rules. */
  inner?: Policies
  /** Clock, for tests. */
  now?: () => number
}

function reasonOf(intent: WriteIntent): ExposureReason {
  if (intent.kind === 'message') return 'message'
  if (intent.kind === 'typedData' || (intent.method === 'signTypedData' || intent.method === 'signPermit')) return 'typed-data'
  return 'transaction'
}

async function judge(intent: WriteIntent, options: BunkerOptions): Promise<[BunkerRule, string] | undefined> {
  if (intent.message || intent.kind === 'message' || intent.kind === 'typedData' || intent.blindHash || reasonOf(intent) === 'typed-data') {
    return ['off-chain-signature', 'This account is in Bunker mode. A message or typed-data signature would reveal its public key and move nothing to safety.']
  }
  if (intent.kind !== 'send') {
    return ['not-a-sweep', `This account is in Bunker mode. Its only allowed transaction is a full sweep to a sealed address; this one is '${intent.kind}'.`]
  }
  if (intent.destinationUnknown || intent.destinations.length === 0) {
    return ['unknown-destination', 'This account is in Bunker mode and the destination of this transaction could not be read.']
  }
  for (const destination of intent.destinations) {
    if (!(await options.isSealedDestination(intent.chain, destination))) {
      return ['unsealed-destination', `This account is in Bunker mode. ${destination} is not a sealed address of this wallet.`]
    }
  }
  if (!options.isFullSweep || !(await options.isFullSweep(intent))) {
    return ['partial-spend', 'This account is in Bunker mode. Sending part of the balance reveals the key and leaves the rest behind it; sweep everything.']
  }
  return undefined
}

/**
 * Policies that keep protected accounts sealed, composed over the app's own.
 *
 * For an account in the bunker, the only write allowed is a full sweep to a sealed address of the
 * same wallet. Everything else would reveal the public key: message and typed-data signatures,
 * approvals, partial sends, sends to anyone else.
 *
 * For every account, protected or not, each confirmed write is recorded in the ledger before the
 * kit signs it. That is how an address with nonce 0 is still known to be exposed after a login
 * signature.
 *
 * It uses the `confirm` hook, which the kit calls for every write, so it needs no change in the kit.
 */
export function bunkerPolicies(ledger: ExposureLedger, options: BunkerOptions): Policies {
  const inner = options.inner ?? {}
  const mode = options.mode ?? 'enforce'
  if (inner.confirm !== undefined && inner.confirm !== null && typeof inner.confirm !== 'function') {
    throw new TypeError('inner.confirm must be a function.')
  }
  return {
    ...inner,
    async confirm(intent: WriteIntent): Promise<boolean> {
      const guarded = await options.protect(intent)
      if (guarded) {
        const refused = await judge(intent, options)
        if (refused) {
          if (mode === 'enforce') throw new BunkerViolationError(refused[0], refused[1], intent)
          await options.onWarning?.(refused[0], refused[1], intent)
        }
      }
      if (typeof inner.confirm === 'function' && !(await inner.confirm(intent))) return false
      // Write-ahead: from here the kit signs. Record first, so a crash cannot leave a signed
      // transaction behind a key the ledger still calls sealed.
      try {
        await ledger.record({ chain: intent.chain, address: intent.from, reason: reasonOf(intent), at: (options.now ?? Date.now)() })
      } catch (error) {
        if ((guarded && mode === 'enforce') || (options.ledgerFailure ?? 'refuse') === 'refuse') throw error
        await options.onLedgerError?.(error, intent)
      }
      return true
    },
  }
}
