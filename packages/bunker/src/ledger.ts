import { exposureKey } from './sealability.js'

/** How a public key became known. */
export type ExposureReason =
  /** A transaction signed by the key (the signature reveals it once broadcast). */
  | 'transaction'
  /** A plain message signature: a login, a vote. The nonce stays 0 but the key is out. */
  | 'message'
  /** Typed data: a permit, an order. */
  | 'typed-data'
  /** A dApp connection that hands out the public key (TON Connect). */
  | 'dapp-session'
  /** The chain shows an outgoing transaction or a spent output. */
  | 'on-chain'

/** One exposure event. Public data: an address and a reason, never a secret. */
export interface ExposureEntry {
  /** CAIP-2 chain id the event happened on. */
  chain: string
  address: string
  reason: ExposureReason
  /** Unix time in milliseconds. */
  at: number
}

/** Where the ledger is kept. Plain storage is fine: it holds no secrets. */
export interface LedgerStorage {
  load(): Promise<ExposureEntry[] | null>
  save(entries: ExposureEntry[]): Promise<void>
}

/**
 * What this device knows about exposed keys. The chain shows transactions; only the wallet knows
 * about off-chain signatures, so an address with nonce 0 can still be exposed. Every signature that
 * goes through `bunkerPolicies` is written here BEFORE the wallet signs: a crash between signing
 * and broadcast leaves the key marked exposed, never the other way round.
 */
export class ExposureLedger {
  private readonly list: ExposureEntry[]
  private readonly keys = new Set<string>()
  private readonly storage: LedgerStorage | undefined
  /** Saves run one after another, so a slow save cannot overwrite a newer one. */
  private saving: Promise<void> = Promise.resolve()
  /** The last save failed: the next `record` saves again even when it adds nothing. */
  private unsaved = false

  private constructor(entries: ExposureEntry[], storage: LedgerStorage | undefined) {
    this.list = entries
    this.storage = storage
    for (const e of entries) this.keys.add(exposureKey(e.chain, e.address))
  }

  /** Read the ledger from `storage`, or start an in-memory one. */
  static async load(storage?: LedgerStorage): Promise<ExposureLedger> {
    return new ExposureLedger([...((await storage?.load()) ?? [])], storage)
  }

  /**
   * Record an event and persist it. Resolves only once it is stored; rejects when the storage does, with the event
   * still known in memory.
   *
   * One entry is kept per key and reason, the earliest: exposure is permanent, and a busy account would otherwise
   * grow the ledger with every transaction it sends.
   */
  async record(entry: ExposureEntry): Promise<void> {
    const key = exposureKey(entry.chain, entry.address)
    const known = this.list.some((e) => e.reason === entry.reason && exposureKey(e.chain, e.address) === key)
    if (known && !this.unsaved) return
    if (!known) {
      this.list.push({ ...entry })
      this.keys.add(key)
    }
    const storage = this.storage
    if (!storage) return
    const run = this.saving.then(() => storage.save(this.list.map((e) => ({ ...e }))))
    this.saving = run.then(() => { this.unsaved = false }, () => { this.unsaved = true })
    await run
  }

  /** Has the key behind `address` been exposed, as far as this ledger knows? */
  isExposed(chain: string, address: string): boolean {
    return this.keys.has(exposureKey(chain, address))
  }

  /** The events of one key, oldest first (one per reason); all events when no account is given. */
  entries(chain?: string, address?: string): ExposureEntry[] {
    if (chain === undefined || address === undefined) return this.list.map((e) => ({ ...e }))
    const key = exposureKey(chain, address)
    return this.list.filter((e) => exposureKey(e.chain, e.address) === key).map((e) => ({ ...e }))
  }
}
