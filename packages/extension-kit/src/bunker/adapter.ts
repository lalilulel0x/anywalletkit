/**
 * Bunker mode for a browser extension built on this kit. Experimental, like `@anywalletkit/bunker`:
 * the API may change in any release.
 *
 * An extension does not sign through the kit's `Wallet`, so `bunkerPolicies` alone never sees its
 * signatures. This adapter puts the same rules and the same write-ahead ledger at the two places an
 * extension uses a key, and takes protected accounts out of everything a site can reach:
 *
 * - the keyring account ({@link ExtensionBunker.keyring}): every account handle the keyring opens, on
 *   any chain family, signs through `applyPolicies` with `bunkerPolicies`. Whatever asks the keyring
 *   for a key — the wallet's Send, a swap engine, an Earn module, a provider the wallet wrote for
 *   Solana, TON, Tron, Bitcoin or NEAR — is journaled and judged there;
 * - the request router's signer ({@link ExtensionBunker.signerFor}): the `EvmSigner` that
 *   `createSignHandler` signs dApp requests with, the one place this kit itself calls a key;
 * - what sites see ({@link ExtensionBunker.accounts}, {@link ExtensionBunker.permissions}): a
 *   protected account is in no account list, no grant and no connection.
 *
 * Nothing here is reachable from a page: the request router has no method that changes Bunker mode,
 * and the `protect` predicate is the wallet's own state. See {@link ExtensionBunkerOptions.protect}
 * for the way out.
 */
import {
  bunkerGate, bunkerPolicies, bunkerRequestOf, scanExposure,
  type BunkerRequest, type BunkerRule, type ExposureLedger, type ExposureProbe, type ExposureReport, type ScanAccount,
} from '@anywalletkit/bunker'
import type { IWalletAccount } from '@anywalletkit/core'
import type { AccountHandle, ChainKey, Keyring } from '@anywalletkit/keyring'
import { applyPolicies, type Policies, type WriteIntent } from '@anywalletkit/kit'
import type { ChainAccountsKey, OriginPermission, PermissionStore } from '../permissions.js'
import type { EvmSigner, SignDeps } from '../signing.js'
import { evmExposureProbe, type EvmExposureProbeOptions } from './scan.js'

/** One account as the app's `protect` predicate sees it. */
export interface BunkerAccount {
  /**
   * CAIP-2 chain id. For an EVM account it is the network at hand when there is one and `eip155:1`
   * otherwise: one EVM key is the same account on every network, so compare accounts with
   * `exposureKey(chain, address)` from `@anywalletkit/bunker`, which is one per key.
   */
  chain: string
  /** The address as the caller spelled it. `exposureKey` reads every spelling of a TON or Tron address as one. */
  address: string
}

/** A send, as the app's `isFullSweep` check sees it. */
export interface BunkerSweep {
  chain: string
  from: string
  /** Every address the send pays; all of them passed `isSealedDestination`. */
  destinations: readonly string[]
  /** The token moved; absent for the native coin. */
  token?: string
  /** The amount in base units, when it could be read. */
  amount?: bigint
  /** The kit write, when the send goes through a keyring account: its `raw` argument, method and the rest. */
  intent?: WriteIntent
}

/** A request for {@link ExtensionBunker.check} / {@link ExtensionBunker.admit}: a `BunkerRequest`, plus what a send moves. */
export interface ExtensionBunkerRequest extends BunkerRequest {
  /** `send`: the token moved; absent for the native coin. */
  token?: string
  /** `send`: the amount in base units. */
  amount?: bigint
}

/** A list of a site's grant: the EVM `accounts`, or one of the other chains'. */
export type PermissionKey = 'accounts' | ChainAccountsKey

/** The chain id `protect` and the ledger get for each non-EVM list of a grant (mainnets). */
export const BUNKER_PERMISSION_CHAINS: Readonly<Record<ChainAccountsKey, string>> = Object.freeze({
  solanaAccounts: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  tonAccounts: 'ton:-239',
  tronAccounts: 'tron:0x2b6653dc',
  btcAccounts: 'bip122:000000000019d6689c085ae165831e93',
  nearAccounts: 'near:mainnet',
})

/** The lists whose connection hands the site the account's public key, not only its address. */
export const BUNKER_SESSIONS_EXPOSING_KEY: readonly PermissionKey[] = Object.freeze(['tonAccounts', 'btcAccounts'] as const)

const EVM_CHAIN = 'eip155:1'
const CHAIN_LISTS = Object.keys(BUNKER_PERMISSION_CHAINS) as ChainAccountsKey[]
const LISTS: readonly PermissionKey[] = ['accounts', ...CHAIN_LISTS]

/** Options for {@link extensionBunker}. */
export interface ExtensionBunkerOptions {
  /**
   * Is this account in the bunker? The wallet decides (the user's choice, a balance threshold) and
   * keeps that choice itself; keep it in a `macJsonStorage` store and read a value that does not
   * verify as "every account is protected".
   *
   * This predicate is also the way out. Bunker mode never holds a state of its own that could lock
   * funds: when the wallet's own screen takes an account out of the set, the next call here answers
   * `false` and the account signs, connects and sends like any other. No site can do that: the
   * request router has no method that reaches the predicate.
   *
   * An error thrown here refuses the request at hand, in both modes.
   */
  protect: (account: BunkerAccount) => boolean | Promise<boolean>
  /**
   * Is `address` a sealed address of this wallet: derived from the same seed, never used on-chain and
   * absent from the ledger? Use `nextSealedIndex` from `@anywalletkit/bunker` to pick one. Without it
   * no address counts as sealed: every send of a protected account is an `unsealed-destination`
   * (refused in `enforce`, reported in `warn`), so a wallet that only warns can leave it out.
   */
  isSealedDestination?: (chain: string, address: string) => boolean | Promise<boolean>
  /**
   * Does this send move the whole balance of its asset? Without this check `enforce` refuses every
   * send of a protected account.
   */
  isFullSweep?: (sweep: BunkerSweep) => boolean | Promise<boolean>
  /**
   * `enforce` (default): a protected account is hidden from sites and signs one thing, a full sweep to
   * a sealed address. `warn`: nothing is refused or hidden; {@link ExtensionBunkerOptions.onWarning} is
   * told what `enforce` would have refused. The ledger is written in both.
   */
  mode?: 'enforce' | 'warn'
  /** `warn` mode: the rule `enforce` would have refused with. `intent` is the kit write when the request came through a keyring account. */
  onWarning?: (rule: BunkerRule, message: string, request: BunkerRequest, intent?: WriteIntent) => void | Promise<void>
  /**
   * When the ledger cannot be saved for a request the rules do not guard (an account that is not
   * protected, or `warn` mode): `refuse` (default) signs nothing; `continue` tells
   * {@link ExtensionBunkerOptions.onLedgerError} and goes on. A protected account in `enforce` mode is
   * always refused: take it out of the bunker first if the storage is broken for good.
   */
  ledgerFailure?: 'refuse' | 'continue'
  /** `ledgerFailure: 'continue'`: told what the storage threw. */
  onLedgerError?: (error: unknown, request: BunkerRequest) => void | Promise<void>
  /**
   * Origins that are the wallet's own pages (its Send screen calling the sign handler), the same ones
   * the approval queue's `exempt` names. Every other origin is a site, and so is a request whose
   * origin is not known.
   */
  own?: (origin: string) => boolean
  /** The chain ids for the non-EVM lists of a grant, when they are not the mainnets ({@link BUNKER_PERMISSION_CHAINS}). */
  chains?: Partial<Record<ChainAccountsKey, string>>
  /**
   * The lists whose connection hands out the public key: connecting an account of one is recorded in
   * the ledger as `dapp-session` before the grant is stored. Default {@link BUNKER_SESSIONS_EXPOSING_KEY}:
   * TON Connect answers with the public key and the wallet's StateInit, a Bitcoin connection with the
   * public key of each address.
   */
  sessionExposesKey?: readonly PermissionKey[]
  /** Clock, for tests. */
  now?: () => number
}

/** A stored grant that names a protected account ({@link ExtensionBunker.hiddenGrants}). */
export interface HiddenGrant {
  origin: string
  key: PermissionKey
  /** The protected accounts in that list. */
  accounts: string[]
}

/** What {@link extensionBunker} returns: the guards an extension wires in, once each. */
export interface ExtensionBunker {
  /** The ledger every guard writes to. */
  readonly ledger: ExposureLedger
  readonly mode: 'enforce' | 'warn'
  /** The app's `protect` answer for one account. */
  isProtected(chain: string, address: string): Promise<boolean>
  /**
   * `bunkerPolicies` with this adapter's options, composed over `inner` (the wallet's own lists, fee
   * caps and `confirm`), for `applyPolicies` from `@anywalletkit/kit`.
   */
  policies(inner?: Policies): Policies
  /** One account behind the policies: every method that signs is journaled and judged before the key is used. */
  account<A extends IWalletAccount>(account: A, inner?: Policies): A
  /**
   * The keyring with every account handle it opens (`getAccount`, `withAccount`) behind
   * {@link ExtensionBunker.account}. Wrap the keyring once, at load, and hand only the wrapped one to
   * the rest of the worker: a router written later cannot get a key that skips the journal.
   * `exportSecret` / `exportPrivateKey` still hand out the secret itself; that is the user's backup,
   * and nothing can guard a key once it is exported.
   */
  keyring(keyring: Keyring, inner?: Policies): Keyring
  /**
   * `SignDeps.signerFor` for `createSignHandler`: each of the signer's methods is journaled and judged
   * right before it signs. A request from a site for a protected account is a `dapp-request`, refused
   * before the key is opened; one from the wallet's own origin ({@link ExtensionBunkerOptions.own}) is
   * judged by what it signs, and the only transaction read as a sweep is a plain native send (no calldata).
   */
  signerFor(inner: SignDeps['signerFor']): SignDeps['signerFor']
  /**
   * `RouterDeps.accounts` without the protected ones (`enforce`): `eth_accounts`, the connect sheet and
   * the signing check never see them. `chain` is what `protect` is asked with (default `eip155:1`).
   */
  accounts(inner: () => Promise<string[]>, chain?: string): () => Promise<string[]>
  /**
   * The permission store as sites may see it. Hand this view, never the store itself, to the request
   * router and to every provider of the wallet's own (Solana, TON Connect, Tron, Bitcoin, NEAR,
   * WalletConnect sessions):
   * - reads (`get`, `list`, `onChange`, and what the writes return) leave protected accounts out of
   *   every list; an origin whose grant holds nothing else reads as not connected. The stored grant is
   *   not changed, so an account taken out of the bunker is seen again by the sites it was connected to;
   * - a connection that names a protected account (`grant`, `connect`, `connectChain`,
   *   `setAccountsEverywhere`) is refused with `BunkerViolationError` (`dapp-request`), nothing stored;
   * - a connection that hands out the public key ({@link ExtensionBunkerOptions.sessionExposesKey}) is
   *   written to the ledger first, so store the grant before answering the site.
   *
   * In `warn` mode nothing is hidden or refused; a connection of a protected account tells `onWarning`.
   */
  permissions(store: PermissionStore): PermissionStore
  /** The stored grants that name a protected account, read from the store itself: for the wallet's own screen, and to tell those pages `accountsChanged`. */
  hiddenGrants(store: PermissionStore): Promise<HiddenGrant[]>
  /**
   * The rules for one request, without the ledger: throws `BunkerViolationError` (`enforce`) or tells
   * `onWarning` (`warn`). For a refusal before a sheet opens — a swap or Earn plan
   * (`{ kind: 'other', what: 'swap', … }`), a Send form, a connection of a chain whose session shows
   * only the address (`{ kind: 'session', … }`). The key's own guard still judges what gets signed.
   */
  check(request: ExtensionBunkerRequest): Promise<void>
  /**
   * {@link ExtensionBunker.check}, then the ledger: for a key use or a public-key hand-out that passes
   * neither a keyring account nor a grant (a TON Connect reply built before the grant is stored, a
   * hardware signer).
   */
  admit(request: ExtensionBunkerRequest): Promise<void>
  /**
   * `scanExposure` over the wallet's networks and RPC: the address type, this ledger, and for EVM the
   * pending nonce on each of `chains`. `probes` adds other namespaces' probes. Each report carries
   * `codes` to translate and style from, the default sentences, and `firstExposedAt` when the ledger
   * knows it; an account of a family without a probe is `unknown` with the code `no-probe`.
   */
  scan(accounts: readonly ScanAccount[], options: EvmExposureProbeOptions & { probes?: Record<string, ExposureProbe> }): Promise<ExposureReport[]>
}

/** Every public method of the permission store: the view below must answer for each, so one added later fails the build until it is classified. */
type StoreView = { [K in keyof PermissionStore]: PermissionStore[K] }

/** Does this method hand out a signing account: by returning one (or a handle to one), or by passing one to a callback? */
type HandsOutAccount<F> = F extends (...args: infer P) => infer R
  ? Awaited<R> extends IWalletAccount | { account: IWalletAccount }
    ? true
    : true extends { [I in keyof P]: P[I] extends (...args: infer Q) => unknown ? (IWalletAccount extends Q[number] ? true : false) : false }[number] ? true : false
  : false

/**
 * The public keyring methods that hand out a signing account (`getAccount`, `withAccount`), worked out
 * from the keyring's own types. {@link ExtensionBunker.keyring} guards exactly these: a method added to
 * the keyring later that hands out a key fails the build here until it is guarded too.
 */
export type KeyringAccountSource = { [K in keyof Keyring]: HandsOutAccount<Keyring[K]> extends true ? K : never }[keyof Keyring]

/** No write, no listing and no descriptor reaches the object behind a view. */
const SEALED_TRAPS = { set: () => false, defineProperty: () => false, deleteProperty: () => false, setPrototypeOf: () => false } as const

/**
 * Bunker mode for an extension: `ledger` from `ExposureLedger.load(bunkerLedgerStorage(store))`, the
 * rest as for `bunkerPolicies`. Create it in the service worker after unlock (the ledger's MAC needs
 * the vault key), and again at every worker start; keep one instance, since each holds the ledger in
 * memory.
 */
export function extensionBunker(ledger: ExposureLedger, options: ExtensionBunkerOptions): ExtensionBunker {
  const mode = options.mode ?? 'enforce'
  const sweepCheck = options.isFullSweep
  const chains: Record<ChainAccountsKey, string> = { ...BUNKER_PERMISSION_CHAINS, ...options.chains }
  const exposing = new Set<PermissionKey>(options.sessionExposesKey ?? BUNKER_SESSIONS_EXPOSING_KEY)
  const own = (origin: string): boolean => { try { return options.own?.(origin) === true } catch { return false } }
  const now = options.now ? { now: options.now } : {}
  const ledgerFailure = options.ledgerFailure ? { ledgerFailure: options.ledgerFailure } : {}
  const sealedCheck = options.isSealedDestination ? { isSealedDestination: options.isSealedDestination } : {}

  const gate = bunkerGate<ExtensionBunkerRequest>(ledger, {
    protect: (request) => options.protect({ chain: request.chain, address: request.from }),
    ...sealedCheck,
    ...(sweepCheck ? { isFullSweep: (r) => sweepCheck({ chain: r.chain, from: r.from, destinations: r.destinations ?? [], ...(r.token !== undefined ? { token: r.token } : {}), ...(r.amount !== undefined ? { amount: r.amount } : {}) }) } : {}),
    mode,
    ...(options.onWarning ? { onWarning: options.onWarning } : {}),
    ...ledgerFailure,
    ...(options.onLedgerError ? { onLedgerError: options.onLedgerError } : {}),
    ...now,
  })

  const policies = (inner?: Policies): Policies => bunkerPolicies(ledger, {
    protect: (intent) => options.protect({ chain: intent.chain, address: intent.from }),
    ...sealedCheck,
    ...(sweepCheck ? { isFullSweep: (intent) => sweepCheck({ chain: intent.chain, from: intent.from, destinations: intent.destinations, ...(intent.token !== undefined ? { token: intent.token } : {}), ...(intent.amount !== undefined ? { amount: intent.amount } : {}), intent }) } : {}),
    mode,
    onWarning: (rule, message, intent) => options.onWarning?.(rule, message, bunkerRequestOf(intent), intent),
    ...ledgerFailure,
    onLedgerError: (error, intent) => options.onLedgerError?.(error, bunkerRequestOf(intent)),
    ...(inner ? { inner } : {}),
    ...now,
  })

  const account = <A extends IWalletAccount>(target: A, inner?: Policies): A => applyPolicies(target, policies(inner))

  const keyring = (target: Keyring, inner?: Policies): Keyring => {
    const guarded: Pick<Keyring, KeyringAccountSource> = {
      async getAccount<A extends IWalletAccount = IWalletAccount>(accountId: string, chain: ChainKey): Promise<AccountHandle<A>> {
        const handle = await target.getAccount<A>(accountId, chain)
        return { account: account(handle.account, inner), dispose: () => handle.dispose() }
      },
      withAccount<T, A extends IWalletAccount = IWalletAccount>(accountId: string, chain: ChainKey, fn: (account: A) => Promise<T>): Promise<T> {
        return target.withAccount<T, A>(accountId, chain, (opened) => fn(account(opened, inner)))
      },
    }
    return new Proxy(target, {
      get(keyringItself, prop) {
        if (typeof prop === 'string' && Object.hasOwn(guarded, prop)) return guarded[prop as KeyringAccountSource]
        const value: unknown = Reflect.get(keyringItself, prop, keyringItself)
        return typeof value === 'function' && prop !== 'constructor' ? (value as (...args: unknown[]) => unknown).bind(keyringItself) : value
      },
      ...SEALED_TRAPS,
    })
  }

  const signerFor = (inner: SignDeps['signerFor']): SignDeps['signerFor'] => async (address, network, context) => {
    // No context: nothing says the wallet itself asked, so a site did.
    const dapp = context === undefined || !own(context.origin)
    const from = { chain: network.caip2, from: address, ...(dapp ? { dapp: true } : {}) }
    // A site gets nothing from a protected account, whatever it asks: refused before the key is opened.
    if (dapp && mode === 'enforce') await gate.check({ ...from, kind: 'other', what: context?.request.kind ?? 'signature' })
    const handle = await inner(address, network, context)
    const signer: EvmSigner = {
      async signMessage(message) {
        await gate.admit({ ...from, kind: 'message' })
        return handle.signer.signMessage(message)
      },
      async signTypedData(typed) {
        await gate.admit({ ...from, kind: 'typed-data' })
        return handle.signer.signTypedData(typed)
      },
      async signTransaction(tx) {
        // Only a native send without calldata is read as a transfer here. Any call, a token transfer
        // included, is `other`: a protected account sweeps tokens through its keyring account, where the
        // kit reads who the calldata pays.
        const plain = tx.data === '0x' || tx.data === ''
        await gate.admit(plain ? { ...from, kind: 'send', destinations: [tx.to], amount: tx.value } : { ...from, kind: 'other', what: 'contract call' })
        return handle.signer.signTransaction(tx)
      },
    }
    return { signer, dispose: () => handle.dispose() }
  }

  const hidden = async (chain: string, address: string): Promise<boolean> => mode === 'enforce' && (await options.protect({ chain, address })) === true
  const chainOf = (key: PermissionKey, evm: string): string => (key === 'accounts' ? evm : chains[key])

  const accounts = (inner: () => Promise<string[]>, chain = EVM_CHAIN) => async (): Promise<string[]> => {
    const shown: string[] = []
    for (const address of await inner()) if (!(await hidden(chain, address))) shown.push(address)
    return shown
  }

  /** The grant without protected accounts; `null` when nothing of it is left to see. */
  const visible = async (permission: OriginPermission | null): Promise<OriginPermission | null> => {
    if (!permission || mode !== 'enforce') return permission
    const keep = async (key: PermissionKey, list: readonly string[]): Promise<string[]> => {
      const kept: string[] = []
      for (const address of list) if (!(await hidden(chainOf(key, permission.chain), address))) kept.push(address)
      return kept
    }
    const shown: OriginPermission = { ...permission, accounts: await keep('accounts', permission.accounts) }
    let any = shown.accounts.length > 0
    for (const key of CHAIN_LISTS) {
      const list = permission[key]
      if (list === undefined) continue
      const kept = await keep(key, list)
      if (kept.length > 0) { shown[key] = kept; any = true } else delete shown[key]
    }
    return any ? shown : null
  }

  /** A site connects `list`: the rules for every account first, then the ledger where the session hands out the key. */
  const connecting = async (key: PermissionKey, chain: string, list: readonly string[]): Promise<void> => {
    const requests = list.map((address): ExtensionBunkerRequest => ({ kind: 'session', chain, from: address, dapp: true }))
    const guarded: boolean[] = []
    for (const request of requests) guarded.push(await gate.check(request))
    if (!exposing.has(key)) return
    for (const [i, request] of requests.entries()) await gate.record(request, guarded[i] === true)
  }

  /** What a write returns: the grant as a site may see it, with empty lists when a race left nothing visible. */
  const written = async (permission: OriginPermission): Promise<OriginPermission> =>
    (await visible(permission)) ?? { origin: permission.origin, accounts: [], chain: permission.chain, connectedAt: permission.connectedAt }

  const permissions = (store: PermissionStore): PermissionStore => {
    const view: StoreView = {
      get: async (origin) => visible(await store.get(origin)),
      list: async () => {
        const shown: OriginPermission[] = []
        for (const permission of await store.list()) {
          const seen = await visible(permission)
          if (seen) shown.push(seen)
        }
        return shown
      },
      connect: async (origin, list, chain) => {
        await connecting('accounts', chain, list)
        return written(await store.connect(origin, list, chain))
      },
      grant: async (origin, list, chain) => {
        await connecting('accounts', chain, list)
        return written(await store.grant(origin, list, chain))
      },
      connectChain: async (origin, key, list, defaultChain) => {
        await connecting(key, chains[key], list)
        return written(await store.connectChain(origin, key, list, defaultChain))
      },
      setAccountsEverywhere: async (list) => {
        await connecting('accounts', EVM_CHAIN, list)
        const changed = await store.setAccountsEverywhere(list)
        const shown: OriginPermission[] = []
        for (const permission of changed) {
          const seen = await visible(permission)
          if (seen) shown.push(seen)
        }
        return shown
      },
      setChain: async (origin, chain) => visible(await store.setChain(origin, chain)),
      disconnectChain: (origin, key) => store.disconnectChain(origin, key),
      disconnect: (origin) => store.disconnect(origin),
      // A listener is told what a site may see, in the order the store changed: reading the grant takes a different
      // number of steps for each one, so the changes are told one after another, never as each read finishes.
      // When `protect` fails the listener is told nothing: silence, not the stored grant.
      onChange: (listener) => {
        let told: Promise<void> = Promise.resolve()
        return store.onChange((origin, permission) => {
          told = told.then(() => visible(permission)).then((seen) => { listener(origin, seen) }).catch(() => undefined)
        })
      },
    }
    return new Proxy(store, {
      get(target, prop) {
        if (typeof prop === 'string' && Object.hasOwn(view, prop)) return view[prop as keyof StoreView]
        if (prop === 'constructor') return target.constructor
        // Anything else of the store would answer from the stored grants, protected accounts included.
        if (typeof Reflect.get(target, prop, target) !== 'function') return undefined
        return () => { throw new TypeError(`PermissionStore.${String(prop)} is not available through the Bunker view.`) }
      },
      ownKeys: () => [],
      getOwnPropertyDescriptor: () => undefined,
      ...SEALED_TRAPS,
    })
  }

  const hiddenGrants = async (store: PermissionStore): Promise<HiddenGrant[]> => {
    const found: HiddenGrant[] = []
    for (const permission of await store.list()) {
      for (const key of LISTS) {
        const inBunker: string[] = []
        for (const address of permission[key] ?? []) {
          if ((await options.protect({ chain: chainOf(key, permission.chain), address })) === true) inBunker.push(address)
        }
        if (inBunker.length > 0) found.push({ origin: permission.origin, key, accounts: inBunker })
      }
    }
    return found
  }

  return {
    ledger,
    mode,
    isProtected: async (chain, address) => (await options.protect({ chain, address })) === true,
    policies,
    account,
    keyring,
    signerFor,
    accounts,
    permissions,
    hiddenGrants,
    check: async (request) => { await gate.check(request) },
    admit: (request) => gate.admit(request),
    scan: (list, scanOptions) => scanExposure(list, { ledger, probes: { ...scanOptions.probes, eip155: evmExposureProbe(scanOptions) }, ...now }),
  }
}
