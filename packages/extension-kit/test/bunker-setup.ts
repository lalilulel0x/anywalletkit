// Shared setup of the Bunker adapter tests (not a test file): an in-memory ledger and keyring over every chain
// family, and an adapter whose protected set the test changes the way a wallet's own screen would.
import { ExposureLedger, exposureKey, type BunkerRequest, type BunkerRule, type ExposureEntry, type LedgerStorage } from '@anywalletkit/bunker'
import { Keyring, type ChainKey, type KeyringChain, type KeyringState } from '@anywalletkit/keyring'
import { WalletManagerBtc } from '@anywalletkit/wallet-btc'
import { WalletManagerEvm } from '@anywalletkit/wallet-evm'
import { WalletManagerNear } from '@anywalletkit/wallet-near'
import { WalletManagerSolana } from '@anywalletkit/wallet-solana'
import { WalletManagerTon } from '@anywalletkit/wallet-ton'
import { WalletManagerTron } from '@anywalletkit/wallet-tron'
import { WalletManagerZcash } from '@anywalletkit/wallet-zcash'
import {
  ApprovalQueue, DEFAULT_NETWORKS, NetworksTable, PermissionStore, RequestRouter, createSignHandler, memoryApprovalWindow, memoryJsonStorage,
  type EvmNetwork, type EvmSigner, type PermissionsState, type SignContext,
} from '../src/index.js'
import { extensionBunker, type ExtensionBunker, type ExtensionBunkerOptions } from '../src/bunker/index.js'

export const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
/** Account 0 of ABANDON on EVM, and two addresses that are not its own. */
export const A = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'
export const B = '0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0'
export const SEALED = '0x2222222222222222222222222222222222222222'
export const SITE = 'https://dapp.example'
export const WALLET = 'chrome-extension://wallet'

export const ETH = DEFAULT_NETWORKS[0]!

export const flush = async (): Promise<void> => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)) }

/** Every chain family the keyring spans, offline (no RPC configured). */
export const CHAINS: Record<ChainKey, KeyringChain> = {
  evm: { Manager: WalletManagerEvm, config: {} },
  solana: { Manager: WalletManagerSolana, config: {} },
  ton: { Manager: WalletManagerTon, config: {} },
  tron: { Manager: WalletManagerTron, config: {} },
  btc: { Manager: WalletManagerBtc, config: {} },
  near: { Manager: WalletManagerNear, config: {} },
  zcash: { Manager: WalletManagerZcash, config: {} },
}

/** A keyring holding ABANDON, with plain in-memory storage; `reads` counts how often the secret was opened. */
export async function memoryKeyring(chains: Partial<Record<ChainKey, KeyringChain>> = CHAINS) {
  let state: KeyringState | null = null
  const secrets = new Map<string, string>()
  const counter = { reads: 0 }
  const keyring = await Keyring.load({
    storage: { load: async () => (state ? structuredClone(state) : null), save: async (s) => { state = structuredClone(s) } },
    secrets: { get: async (id) => { counter.reads++; return secrets.get(id) ?? null }, set: async (id, v) => { secrets.set(id, v) }, delete: async (id) => { secrets.delete(id) } },
    chains,
  })
  const { accounts } = await keyring.importMnemonic(ABANDON)
  counter.reads = 0
  return { keyring, account: accounts[0]!, counter }
}

/** Ledger storage that keeps every save; `fail` makes the next saves throw. */
export function memoryLedger(): LedgerStorage & { saved: ExposureEntry[][]; fail: boolean } {
  const storage = {
    saved: [] as ExposureEntry[][],
    fail: false,
    load: async () => storage.saved.at(-1) ?? null,
    save: async (entries: ExposureEntry[]) => { if (storage.fail) throw new Error('disk full'); storage.saved.push(entries) },
  }
  return storage
}

/**
 * The adapter with a protected set the test owns. `protect` / `release` stand for the wallet's own screen: they
 * change the set, nothing else. Destinations are sealed when listed in `sealed`; a send is a full sweep when
 * `sweep` says so.
 */
export async function bunkerFor(options: Partial<ExtensionBunkerOptions> & { sealed?: string[]; sweep?: boolean } = {}) {
  const storage = memoryLedger()
  const ledger = await ExposureLedger.load(storage)
  const safe = new Set<string>()
  const warnings: Array<{ rule: BunkerRule; request: BunkerRequest }> = []
  const ledgerErrors: unknown[] = []
  const sealed = new Set((options.sealed ?? [SEALED]).map((a) => a.toLowerCase()))
  const { sealed: _sealed, sweep, ...rest } = options
  const bunker = extensionBunker(ledger, {
    protect: ({ chain, address }) => safe.has(exposureKey(chain, address)),
    isSealedDestination: (_chain, address) => sealed.has(address.toLowerCase()),
    ...(sweep === undefined ? {} : { isFullSweep: () => sweep }),
    onWarning: (rule, _message, request) => void warnings.push({ rule, request }),
    onLedgerError: (error) => void ledgerErrors.push(error),
    own: (origin) => origin === WALLET,
    now: () => 42,
    ...rest,
  })
  return {
    bunker, ledger, storage, warnings, ledgerErrors,
    protect: (chain: string, address: string) => void safe.add(exposureKey(chain, address)),
    release: (chain: string, address: string) => void safe.delete(exposureKey(chain, address)),
  }
}

/**
 * A request router and sign handler over a signer that signs nothing real: it notes each call and what the ledger
 * held about `A` at that moment. `wired: false` leaves the site-facing guards out (the router gets the store and the
 * account list as they are), so a request for a protected account reaches the signer's own guard.
 */
export function routerHarness(bunker: ExtensionBunker, options: { accounts?: () => string[]; wired?: boolean } = {}) {
  const wired = options.wired ?? true
  const order: string[] = []
  const contexts: Array<SignContext | undefined> = []
  const inner = async (_address: string, _network: EvmNetwork, context?: SignContext) => {
    contexts.push(context)
    const note = (what: string) => { order.push(`${what}: ledger has ${bunker.ledger.entries('eip155:1', A).map((e) => e.reason).join('+') || 'nothing'}`) }
    const signer: EvmSigner = {
      signMessage: async () => { note('signMessage'); return '0xmessage' },
      signTypedData: async () => { note('signTypedData'); return '0xtyped' },
      signTransaction: async () => { note('signTransaction'); return '0xraw' },
    }
    return { signer, dispose: () => undefined }
  }
  const window = memoryApprovalWindow()
  let seq = 0
  const approvals = new ApprovalQueue(window, () => `r${++seq}`)
  const broadcast: string[] = []
  const events: Array<[string, string, unknown]> = []
  const rpc = async (_network: EvmNetwork, method: string, params: unknown[]): Promise<unknown> => {
    switch (method) {
      case 'eth_getTransactionCount': return '0x0'
      case 'eth_getBlockByNumber': return { baseFeePerGas: '0x3b9aca00' }
      case 'eth_maxPriorityFeePerGas': return '0x0'
      case 'eth_estimateGas': return '0x5208'
      case 'eth_sendRawTransaction': broadcast.push(params[0] as string); return `0x${'ab'.repeat(32)}`
      default: throw new Error(`unexpected rpc ${method}`)
    }
  }
  const store = new PermissionStore(memoryJsonStorage<PermissionsState>())
  const exposed = async () => (options.accounts ? options.accounts() : [A])
  const sign = createSignHandler({ approvals, rpc, signerFor: bunker.signerFor(inner) })
  const router = new RequestRouter({
    permissions: wired ? bunker.permissions(store) : store,
    networks: new NetworksTable(memoryJsonStorage<EvmNetwork[]>()),
    approvals, rpc,
    accounts: wired ? bunker.accounts(exposed) : exposed,
    emit: (origin, event, data) => { events.push([origin, event, data]) },
    sign,
  })
  /** Answer the sheet that is open (or about to open) with `value`. */
  const answer = async (value: unknown = null) => { await flush(); approvals.resolve(window.opened.at(-1)!.id, value) }
  return {
    router, store, window, approvals, broadcast, events, order, contexts, sign, answer,
    /** A request that needs no sheet. */
    ask: (method: string, params?: unknown, origin = SITE) => router.handle(origin, 'eip155', method, params),
    /** A request the user approves. */
    call: async (method: string, params: unknown, origin = SITE) => { const p = router.handle(origin, 'eip155', method, params); p.catch(() => undefined); await answer(); return p },
    /** The wallet's own page asks the sign handler directly, as its Send screen does. */
    own: async (method: string, params: unknown[]) => { const p = sign({ origin: WALLET, network: ETH, method, params, accounts: [A] }); p.catch(() => undefined); await answer(); return p },
  }
}
