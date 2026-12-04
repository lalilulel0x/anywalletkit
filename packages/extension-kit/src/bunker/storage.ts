/**
 * Where an extension keeps the exposure ledger.
 *
 * The ledger holds no secret (addresses and reasons), but it must not be editable: an entry removed, or
 * an older list put back, turns an exposed key into a "sealed" one. `chrome.storage.local` is not
 * authenticated, so keep the ledger the way the kit keeps settings and site grants: in a
 * {@link macJsonStorage} store, with the wallet's {@link storageVersionLedger} for rollback. This
 * adapter then reads through `read()` and refuses everything that is not a verified value: a value
 * that fails here throws, it never loads as an empty ledger.
 */
import type { ExposureEntry, ExposureReason, LedgerStorage } from '@anywalletkit/bunker'
import type { MacJsonStorage, MacState } from '../mac-storage.js'
import type { JsonStorage } from '../storage.js'

/** Why the stored ledger was not loaded. */
export type BunkerLedgerState = Exclude<MacState, 'ok' | 'empty'> | 'malformed'

/**
 * The stored ledger cannot be trusted, so nothing was loaded:
 * - `no-key`: the wallet is locked. Load the ledger after unlock.
 * - `unsigned`: written without a MAC (before the store was wrapped, or while locked).
 * - `invalid`: edited, or signed under another key.
 * - `stale`: an older list was put back, or the list was deleted.
 * - `malformed`: not a list of ledger entries.
 *
 * What the journal knew about off-chain signatures is lost in the last four cases: tell the user, treat
 * every account as exposed until it is scanned, and start a new ledger with `store.write([])` (the
 * wallet's own action, never a site's).
 */
export class BunkerLedgerError extends Error {
  readonly state: BunkerLedgerState
  constructor(state: BunkerLedgerState, message: string) {
    super(message)
    this.name = 'BunkerLedgerError'
    this.state = state
  }
}

const REASONS: Record<ExposureReason, true> = { transaction: true, message: true, 'typed-data': true, 'dapp-session': true, 'on-chain': true }

function entries(value: unknown): ExposureEntry[] {
  const ok = Array.isArray(value) && value.every((e: unknown) => {
    const x = e as Partial<ExposureEntry> | null
    return typeof x === 'object' && x !== null && typeof x.chain === 'string' && typeof x.address === 'string' &&
      typeof x.reason === 'string' && Object.hasOwn(REASONS, x.reason) && typeof x.at === 'number' && Number.isFinite(x.at)
  })
  if (!ok) throw new BunkerLedgerError('malformed', 'The stored exposure ledger is not a list of ledger entries.')
  return (value as ExposureEntry[]).map((e) => ({ chain: e.chain, address: e.address, reason: e.reason, at: e.at }))
}

const isMacStore = <T>(store: JsonStorage<T> | MacJsonStorage<T>): store is MacJsonStorage<T> =>
  typeof (store as Partial<MacJsonStorage<T>>).read === 'function' && typeof (store as Partial<MacJsonStorage<T>>).write === 'function'

const REFUSED: Record<Exclude<BunkerLedgerState, 'malformed'>, string> = {
  'no-key': 'The wallet is locked: the exposure ledger cannot be verified. Load it after unlock.',
  unsigned: 'The stored exposure ledger carries no integrity check.',
  invalid: 'The stored exposure ledger was edited or belongs to another vault key.',
  stale: 'The stored exposure ledger is not the latest one this wallet wrote.',
}

/**
 * `ExposureLedger.load(bunkerLedgerStorage(store))`.
 *
 * With a {@link macJsonStorage} store (the one to use): only a value whose MAC — and version, with a
 * {@link storageVersionLedger} — verifies is loaded; anything else throws {@link BunkerLedgerError}.
 * Saves are always signed: without a key (a locked wallet) a save throws, so the signature it was for
 * is refused or reported by the `ledgerFailure` rule instead of being written where it will not verify.
 *
 * A plain {@link JsonStorage} works too (tests, a wallet without MAC stores), without those guarantees.
 */
export function bunkerLedgerStorage(store: JsonStorage<ExposureEntry[]> | MacJsonStorage<ExposureEntry[]>): LedgerStorage {
  if (!isMacStore(store)) {
    return {
      async load() { const value = await store.get(); return value === null ? null : entries(value) },
      async save(list) { await store.set(list) },
    }
  }
  return {
    async load() {
      const found = await store.read()
      if (found.state === 'empty') return null
      if (found.state !== 'ok') throw new BunkerLedgerError(found.state, REFUSED[found.state])
      return entries(found.value)
    },
    async save(list) { await store.write(list) },
  }
}
