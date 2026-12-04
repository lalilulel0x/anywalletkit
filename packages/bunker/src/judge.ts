import type { WriteIntent } from '@anywalletkit/kit'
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
  /** A site asked: a connection, or any signature for a dApp. A protected account is not shown to sites. */
  | 'dapp-request'

/**
 * What a signature does, as the rules read it:
 * - `message`, `typed-data`: an off-chain signature;
 * - `send`: a transfer of value to `destinations` and nothing else;
 * - `other`: anything else that signs (an approval, a revoke, a contract call, a swap, a stake, a shape nobody read);
 * - `session`: a dApp connection. It shows the account to a site and, on some chains (TON Connect), hands out the
 *   public key.
 */
export type BunkerRequestKind = 'message' | 'typed-data' | 'send' | 'other' | 'session'

/**
 * One signature or connection, described without a kit `WriteIntent`: what {@link judgeBunker} needs and no more.
 * A wallet that does not sign through the kit's policies (a browser extension's request router) builds it from
 * its own request.
 */
export interface BunkerRequest {
  /** What the signature does; see {@link BunkerRequestKind}. */
  kind: BunkerRequestKind
  /** CAIP-2 chain id of the account. */
  chain: string
  /** The account that signs or connects. */
  from: string
  /** `send`: every address the transfer pays. */
  destinations?: readonly string[]
  /** `send`: part of the transfer could not be read, so `destinations` may be incomplete. */
  destinationUnknown?: boolean
  /** A site asked for it (a dApp request), not the wallet's own screens. Always so for a `session`. */
  dapp?: boolean
  /** `other`: a word for the refusal message (`approval`, `swap`, `contract call`). */
  what?: string
}

/** A rule a request breaks, with a sentence an app can show. */
export interface BunkerRefusal {
  rule: BunkerRule
  message: string
}

/** What {@link judgeBunker} asks the app. */
export interface BunkerJudgeOptions<R extends BunkerRequest = BunkerRequest> {
  /**
   * Is `address` a sealed address of this wallet: derived from the same seed, never used on-chain
   * and absent from the ledger? Use `nextSealedIndex` to pick one, or a vault address.
   *
   * Without it no address counts as sealed: every send of a protected account breaks
   * `unsealed-destination` (refused in `enforce`, reported in `warn`). An app that only warns can leave it out.
   */
  isSealedDestination?: (chain: string, address: string) => boolean | Promise<boolean>
  /**
   * Does this send move the whole balance of its asset? A partial send exposes the key and leaves
   * the rest behind it. Without this check every send is a `partial-spend`.
   */
  isFullSweep?: (request: R) => boolean | Promise<boolean>
}

/**
 * The Bunker rules for one request of a PROTECTED account: the rule it breaks, or `undefined` when it is
 * the one thing such an account may do — a full sweep to a sealed address of the same wallet, started in
 * the wallet itself. Whether the account is protected is the caller's question ({@link bunkerGate} asks it).
 *
 * Chain-neutral: it reads a {@link BunkerRequest}, so it needs no kit `WriteIntent`. `bunkerPolicies`
 * judges through it.
 */
export async function judgeBunker<R extends BunkerRequest>(request: R, options: BunkerJudgeOptions<R>): Promise<BunkerRefusal | undefined> {
  if (request.dapp === true || request.kind === 'session') {
    return { rule: 'dapp-request', message: 'This account is in Bunker mode. It is hidden from sites: nothing is connected, shown or signed for one.' }
  }
  if (request.kind === 'message' || request.kind === 'typed-data') {
    return { rule: 'off-chain-signature', message: 'This account is in Bunker mode. A message or typed-data signature would reveal its public key and move nothing to safety.' }
  }
  if (request.kind !== 'send') {
    return { rule: 'not-a-sweep', message: `This account is in Bunker mode. Its only allowed transaction is a full sweep to a sealed address; this one is '${request.what ?? request.kind}'.` }
  }
  const destinations = request.destinations ?? []
  if (request.destinationUnknown === true || destinations.length === 0) {
    return { rule: 'unknown-destination', message: 'This account is in Bunker mode and the destination of this transaction could not be read.' }
  }
  for (const destination of destinations) {
    // No check given: nothing can be called sealed, so the send is refused rather than let through.
    if (!options.isSealedDestination || !(await options.isSealedDestination(request.chain, destination))) {
      return { rule: 'unsealed-destination', message: `This account is in Bunker mode. ${destination} is not a sealed address of this wallet.` }
    }
  }
  if (!options.isFullSweep || !(await options.isFullSweep(request))) {
    return { rule: 'partial-spend', message: 'This account is in Bunker mode. Sending part of the balance reveals the key and leaves the rest behind it; sweep everything.' }
  }
  return undefined
}

/** How a request of this kind exposes the key, for the ledger. */
export function exposureReasonOf(kind: BunkerRequestKind): ExposureReason {
  if (kind === 'message') return 'message'
  if (kind === 'typed-data') return 'typed-data'
  return kind === 'session' ? 'dapp-session' : 'transaction'
}

/** Thrown in `enforce` mode before anything is signed (from the `confirm` hook, or from {@link BunkerGate.check}). */
export class BunkerViolationError extends Error {
  readonly rule: BunkerRule
  /** What was refused, in the form the rules read. */
  readonly request: BunkerRequest
  /** The kit write that was refused, when the refusal came from `bunkerPolicies`. */
  readonly intent: WriteIntent | undefined
  constructor(rule: BunkerRule, message: string, request: BunkerRequest, intent?: WriteIntent) {
    super(message)
    this.name = 'BunkerViolationError'
    this.rule = rule
    this.request = request
    this.intent = intent
  }
}

/** Options for {@link bunkerGate}. */
export interface BunkerGateOptions<R extends BunkerRequest = BunkerRequest> extends BunkerJudgeOptions<R> {
  /** Is the account behind this request in the bunker? The app decides who is (by balance, by user choice). */
  protect: (request: R) => boolean | Promise<boolean>
  /** `enforce` (default) refuses. `warn` calls {@link BunkerGateOptions.onWarning} and lets the request go on. */
  mode?: 'enforce' | 'warn'
  /** `warn` mode: told what `enforce` would have refused. */
  onWarning?: (rule: BunkerRule, message: string, request: R) => void | Promise<void>
  /**
   * When the ledger cannot be saved for a request the rules do not guard (an account that is not protected, or
   * `warn` mode): `refuse` (default) signs nothing; `continue` tells {@link BunkerGateOptions.onLedgerError} and
   * lets it go on. A protected account in `enforce` mode is always refused.
   */
  ledgerFailure?: 'refuse' | 'continue'
  /** `ledgerFailure: 'continue'`: told what the storage threw, before the request goes on. */
  onLedgerError?: (error: unknown, request: R) => void | Promise<void>
  /** Clock, for tests. */
  now?: () => number
}

/** The two steps every signature takes past Bunker mode: the rules, then the ledger. */
export interface BunkerGate<R extends BunkerRequest = BunkerRequest> {
  /** Is the account protected, and which rule would `enforce` refuse the request with? Decides only: nothing is thrown for a rule, nothing recorded. */
  judge(request: R): Promise<{ guarded: boolean; refusal: BunkerRefusal | undefined }>
  /** The rules: throws {@link BunkerViolationError} (`enforce`) or tells `onWarning` (`warn`). Resolves to whether the account is protected. */
  check(request: R): Promise<boolean>
  /**
   * Write-ahead: record the exposure, with the `ledgerFailure` rules. Call it after {@link BunkerGate.check} and right
   * before the key signs. `reason` defaults to {@link exposureReasonOf} of the request's kind.
   */
  record(request: R, guarded: boolean, reason?: ExposureReason): Promise<void>
  /** {@link BunkerGate.check}, then {@link BunkerGate.record}: everything to do right before a key signs. */
  admit(request: R): Promise<void>
}

/**
 * The Bunker rules and the write-ahead ledger for wallets that do not sign through the kit's policies.
 * Build a {@link BunkerRequest} where the key is about to be used and `await gate.admit(request)` first:
 * a protected account passes only with a full sweep to a sealed address, and every request that passes
 * is in the ledger before the signature exists.
 */
export function bunkerGate<R extends BunkerRequest = BunkerRequest>(ledger: ExposureLedger, options: BunkerGateOptions<R>): BunkerGate<R> {
  const mode = options.mode ?? 'enforce'
  const judge: BunkerGate<R>['judge'] = async (request) => {
    const guarded = await options.protect(request)
    return { guarded, refusal: guarded ? await judgeBunker(request, options) : undefined }
  }
  const check: BunkerGate<R>['check'] = async (request) => {
    const { guarded, refusal } = await judge(request)
    if (refusal) {
      if (mode === 'enforce') throw new BunkerViolationError(refusal.rule, refusal.message, request)
      await options.onWarning?.(refusal.rule, refusal.message, request)
    }
    return guarded
  }
  const record: BunkerGate<R>['record'] = async (request, guarded, reason = exposureReasonOf(request.kind)) => {
    // Record first, so a crash cannot leave a signature behind a key the ledger still calls sealed.
    try {
      await ledger.record({ chain: request.chain, address: request.from, reason, at: (options.now ?? Date.now)() })
    } catch (error) {
      if ((guarded && mode === 'enforce') || (options.ledgerFailure ?? 'refuse') === 'refuse') throw error
      await options.onLedgerError?.(error, request)
    }
  }
  return { judge, check, record, admit: async (request) => record(request, await check(request)) }
}
