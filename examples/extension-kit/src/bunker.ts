// The "Bunker mode in an extension" guide on docs.anywallet.tech renders the #region blocks of this file.
// Experimental, like @anywalletkit/bunker: the API may change in any release.

// #region imports
import { ExposureLedger, exposureKey, type BunkerRequest, type BunkerRule, type ExposureEntry } from '@anywalletkit/bunker'
import {
  ApprovalQueue, NetworksTable, PermissionStore, RequestRouter, chromeJsonStorage, createSignHandler, macJsonStorage,
  type EvmNetwork, type MacJsonStorage, type SignDeps, type StorageAreaLike, type StorageVersionLedger,
} from '@anywalletkit/extension-kit'
import { bunkerLedgerStorage, extensionBunker, type BunkerAccount, type BunkerSweep, type ExtensionBunker } from '@anywalletkit/extension-kit/bunker'
import type { Keyring } from '@anywalletkit/keyring'
// #endregion imports

/** The MAC key your wallet already derives for its signed stores (`deriveStorageMacKey`), `null` while locked. */
export type MacKey = () => Promise<Uint8Array | null>

// #region ledger
/**
 * After unlock, and again at every worker start: the journal of what this wallet signed.
 * It is kept like your settings and site grants: signed, with the version ledger against rollback.
 * `BunkerLedgerError` when what is stored cannot be trusted; it never loads as an empty journal.
 */
export async function openLedger(local: StorageAreaLike, key: MacKey, versions: StorageVersionLedger): Promise<ExposureLedger> {
  const store = macJsonStorage<ExposureEntry[]>(chromeJsonStorage(local, 'my-wallet.bunker-ledger'), { label: 'bunker-ledger', key, versions })
  return ExposureLedger.load(bunkerLedgerStorage(store))
}
// #endregion ledger

// #region safe
/** Which accounts are in the bunker: your wallet's own list, one entry per key, signed like the ledger. */
export function safeAccounts(store: MacJsonStorage<string[]>) {
  const read = async (): Promise<Set<string> | null> => {
    const found = await store.read()
    if (found.state === 'empty') return new Set()
    return found.state === 'ok' && Array.isArray(found.value) ? new Set(found.value) : null // null: the list cannot be trusted
  }
  const change = async (update: (list: Set<string>) => void): Promise<void> => {
    const list = await read()
    if (!list) throw new Error('The list of protected accounts cannot be read. Ask the user which accounts stay protected, then reset().')
    update(list)
    await store.write([...list])
  }
  return {
    /** The adapter's `protect`. A list that does not verify protects every account. */
    isProtected: async ({ chain, address }: BunkerAccount): Promise<boolean> => (await read())?.has(exposureKey(chain, address)) ?? true,
    /** From your own screen only: put an account in the bunker. */
    protect: (account: BunkerAccount) => change((list) => { list.add(exposureKey(account.chain, account.address)) }),
    /** From your own screen only: the way out. The account then signs, connects and sends like any other. */
    release: (account: BunkerAccount) => change((list) => { list.delete(exposureKey(account.chain, account.address)) }),
    /** From your own screen only: write the whole list again, after the stored one was refused. */
    reset: (accounts: BunkerAccount[]) => store.write(accounts.map((a) => exposureKey(a.chain, a.address))),
  }
}
export type SafeAccounts = ReturnType<typeof safeAccounts>
// #endregion safe

export interface BunkerParts {
  ledger: ExposureLedger
  safe: SafeAccounts
  /** Is this address one of the wallet's own, unused on-chain and absent from the ledger? */
  isSealedDestination(chain: string, address: string): Promise<boolean>
  /** Does this send leave nothing of its asset behind? Your balance read decides. */
  isFullSweep(sweep: BunkerSweep): Promise<boolean>
  /** Your own pages' origin: `chrome.runtime.getURL('').slice(0, -1)`. */
  ownOrigin: string
  /** Show a notice in your UI (`warn` mode only). */
  notify?(rule: BunkerRule, message: string, request: BunkerRequest): void
}

// #region bunker
/** One adapter for the worker. Keep the keyring it returns; give the raw one to nothing else. */
export function createBunker(keyring: Keyring, parts: BunkerParts) {
  const bunker = extensionBunker(parts.ledger, {
    protect: parts.safe.isProtected,
    isSealedDestination: parts.isSealedDestination,
    isFullSweep: parts.isFullSweep,
    own: (origin) => origin === parts.ownOrigin,
    ...(parts.notify ? { onWarning: parts.notify } : {}),
  })
  // Every account this keyring opens is journaled and judged before its key signs, on every chain.
  return { bunker, keyring: bunker.keyring(keyring) }
}
// #endregion bunker

export interface GuardedRouterParts {
  permissions: PermissionStore
  networks: NetworksTable
  approvals: ApprovalQueue
  /** The EVM addresses your wallet exposes right now (the active account; none while locked). */
  accounts(): Promise<string[]>
  rpc(network: EvmNetwork, method: string, params: unknown[]): Promise<unknown>
  emit(origin: string, event: string, data: unknown): void
  signerFor: SignDeps['signerFor']
}

// #region router
/** The request router with the three site-facing guards in place. */
export function createGuardedRouter(bunker: ExtensionBunker, parts: GuardedRouterParts) {
  // What sites may see of the grants. Your Solana, TON Connect, Tron, Bitcoin and NEAR providers read this view too.
  const permissions = bunker.permissions(parts.permissions)
  const router = new RequestRouter({
    permissions,
    networks: parts.networks,
    approvals: parts.approvals,
    rpc: parts.rpc,
    emit: parts.emit,
    accounts: bunker.accounts(parts.accounts), // a protected account is never the exposed one
    sign: createSignHandler({ approvals: parts.approvals, rpc: parts.rpc, signerFor: bunker.signerFor(parts.signerFor) }),
  })
  return { router, permissions }
}
// #endregion router

// #region ton-connect
/**
 * A TON Connect `connect` in your own provider code. The reply hands the site the public key, so store
 * the grant first: the view refuses a protected account, and writes the hand-out to the ledger.
 */
export async function connectTon(permissions: PermissionStore, origin: string, address: string, reply: () => Promise<void>): Promise<void> {
  await permissions.connectChain(origin, 'tonAccounts', [address], 'eip155:1') // BunkerViolationError('dapp-request') for a protected account
  await reply()
}
// #endregion ton-connect

// #region protect
/** Your own screen puts an account in the bunker, then tells the pages that were connected to it. */
export async function protectAccount(bunker: ExtensionBunker, safe: SafeAccounts, store: PermissionStore, account: BunkerAccount, emit: (origin: string, event: string, data: unknown) => void): Promise<void> {
  await safe.protect(account)
  const view = bunker.permissions(store)
  for (const grant of await bunker.hiddenGrants(store)) {
    if (grant.key === 'accounts') emit(grant.origin, 'accountsChanged', (await view.get(grant.origin))?.accounts ?? [])
  }
}
// #endregion protect

// #region sweep
/** "Move to safety": the one thing a protected account signs. `keyring` is the guarded one. */
export async function sweep(bunker: ExtensionBunker, keyring: Keyring, accountId: string, to: string, amount: bigint) {
  const from = keyring.getAccountMeta(accountId).addresses.evm!
  // The same rules, before any sheet: a clear message for your Send screen instead of a late refusal.
  await bunker.check({ kind: 'send', chain: 'eip155:1', from, destinations: [to], amount })
  return keyring.withAccount(accountId, 'evm', (account) => account.transfer({ recipient: to, amount }))
}
// #endregion sweep

// #region scan
/** The exposure of every EVM account, on the networks you name. Every network named learns every address. */
export function scanAccounts(bunker: ExtensionBunker, keyring: Keyring, networks: NetworksTable, rpc: GuardedRouterParts['rpc']) {
  const seedRooted = new Map(keyring.listSources().map((source) => [source.id, source.type === 'mnemonic']))
  const accounts = keyring.listAccounts({ includeHidden: true }).flatMap((account) =>
    account.addresses.evm ? [{ chain: 'eip155:1', address: account.addresses.evm, seedRooted: seedRooted.get(account.sourceId) === true }] : [])
  return bunker.scan(accounts, { networks, rpc, chains: ['eip155:1', 'eip155:8453', 'eip155:42161', 'eip155:10'] })
}
// #endregion scan
