# @anywalletkit/extension-kit

[![npm](https://img.shields.io/npm/v/@anywalletkit/extension-kit?label=npm)](https://www.npmjs.com/package/@anywalletkit/extension-kit)

The security-relevant core of a non-custodial Chromium (MV3) wallet extension,
built on the Any Wallet Kit chain and protocol packages: an encrypted vault, the
unlocked-key session with auto-lock, the dApp request router with per-origin
permissions and an approval queue, signing-request classification, and the
review helpers for swaps and Earn plans. No UI, no `@types/chrome`, no network
code of its own: the chrome adapters take structural objects
(`StorageAreaLike`, `AlarmsLike`), so everything runs under Vitest with
in-memory adapters.

## Install

```sh
npm install @anywalletkit/extension-kit
# or: pnpm add @anywalletkit/extension-kit  ·  yarn add @anywalletkit/extension-kit
```

On npm: [@anywalletkit/extension-kit](https://www.npmjs.com/package/@anywalletkit/extension-kit), published from the [release workflow](https://github.com/ultratestbro/anywalletkit/blob/main/RELEASING.md) with provenance.

This package is for wallet developers who build their own extension. It is a
library, not an extension: the popup, approval windows, injected providers,
service-worker wiring, build and release pipeline are the wallet's. The Vaulty
browser extension is one product built on it.

```sh
pnpm add @anywalletkit/extension-kit @anywalletkit/core @anywalletkit/keyring
```

## What it provides

| Area | Exports | What |
| --- | --- | --- |
| Vault | `Vault`, `chromeLocalVaultStorage`, `memoryVaultStorage`, `VAULT_SCRYPT`, `VAULT_LIMITS`, `VAULT_MIN_PASSWORD_LENGTH` | every secret at rest in `chrome.storage.local`, two key layers (a KEK wraps a DEK, the DEK seals each secret); passkey (WebAuthn PRF) unlock as a second wrap of the same DEK |
| Session | `Session`, `chromeSessionStorage`, `chromeAlarms`, `SESSION_DEFAULT_AUTOLOCK_MS` | the DEK in `chrome.storage.session` with an expiry and an alarm; `getKey()` re-checks the expiry itself |
| Keyring adapters | `chromeKeyringStorage`, `vaultSecretStorage` | `@anywalletkit/keyring` metadata as plain JSON, secrets through the vault, one DEK use per call |
| Relay | `PageRequest` / `RelayRequest` shapes and guards, `isRelayMethod`, `pageRequestFrom`, `stampOrigin`, `checkSenderOrigin`, `RELAY_ERRORS` | page ⇄ content script ⇄ service worker messages; the content script takes only messages the page window itself posted (`pageRequestFrom(event, window)`: an iframe's `parent.postMessage` is not the site), and the origin is the browser's (`port.sender`), never the page's |
| Router | `RequestRouter`, `READ_METHODS`, `SIGNING_METHODS`, `GETLOGS_MAX_SPAN_UNCONNECTED`, `toRelayError` | what a dApp may call: per-site grants (an origin sees the accounts it was granted that are active right now; connecting another account adds it to that origin only; signatures only for a granted and active account), chain add / switch through the approval window, reads from the wallet's own RPCs (`eth_getLogs` bounded to 1000 blocks for unconnected origins), `eth_sign` never offered, everything else 4200 |
| Permissions | `PermissionStore`, `CHAIN_ACCOUNT_KEYS` | per-origin accounts (EVM, Solana, TON, Tron, Bitcoin, NEAR) and chain; `grant` adds accounts to one origin |
| Approvals | `ApprovalQueue`, `ReviewDeclined`, `QueueLimitError`, `APPROVALS_MAX_PENDING_PER_ORIGIN`, `APPROVALS_MAX_PENDING_PER_SITE`, `APPROVALS_MAX_PENDING_TOTAL` | one approval window at a time; at most 3 pending requests per origin, 5 per site (registrable domain), 20 in all, one pending `connect`; a per-site sheet rate with a doubling cooldown; `declineOrigin` / `declineSite`; `exempt` for the wallet's own pages; transport notes (`setVia`) for WalletConnect peers |
| Limits | `siteOf`, `MULTI_LABEL_SUFFIXES`, `TokenBucket` | a conservative registrable domain (eTLD+1, no full Public Suffix List: the last two labels, three under known multi-label and hosting suffixes) and a keyed token bucket, for per-site limits |
| Signing | `classifySignRequest`, `prepareTransaction`, `createSignHandler`, `messageText`, `revealHidden`, `gasLimitExcessive` | connected-address and chain checks, EIP-7702 delegations from sites refused, nonce / gas / fees from the wallet's RPC, a site's gas limit checked against the estimate (`gasCheck`), invisible / bidi characters escaped as `⟨U+XXXX⟩` (`hiddenChars`), a personal_sign of exactly 32 signed bytes marked `blindHash` for a danger screen: the hex form (`0x` + 64 hex) refused unless `allowBlindHash`, text whose UTF-8 is 32 bytes always shown, never refused (`blindHashForm: 'hex' \| 'text'`) |
| Networks | `NetworksTable`, `DEFAULT_NETWORKS`, `parseAddChainParams`, Solana / TON / Tron endpoints | EVM networks with public RPC failover lists; `wallet_addEthereumChain` only for catalog chains, https only, `eth_chainId` verified, site-supplied RPCs stamped `custom` |
| Review gate | `ReviewGate`, `evmCallMatcher`, `chainTxMatcher` | after one sheet reviewed a whole plan, exactly those operations pass once within a TTL |
| Swaps | `quoteRoutes`, `reviewSwapPlan`, `executionFloor`, `SwapsStore`, `SwapTracker`, `parseSwapId` | progressive quotes over swap2 providers, one review sheet per plan (a gasless order is shown and matched by its EIP-712 hash), pre-approvals bound to the reviewing account (`meta.account`), pending swaps resumed across worker restarts |
| Earn | `reviewEarnPlan`, `earnPlanMatchers` | one sheet for an Earn module's plan (approvals + call), bound to `meta.account` |
| TON Connect | `parseConnectRequest`, `parseSendTransaction`, `parseSignData`, `tonProofMessage`, `tonSignDataMessage` | the pure-data half of TON Connect v2 (the digests `ton_proof` and `signData` sign, to verify them); the account signs with `signTonProof` / `signTonConnectData` (wallet-ton) — `sign()` refuses 32-byte digests |
| Phishing | `PhishingDetector` | MetaMask `eth-phishing-detect` list format, shipped with the build (never fetched at runtime); a listed site is refused (`refusal` → `refuse` on `ApprovalQueue` and `RequestRouter`, 4100, no window); fuzzy lookalikes, brand-in-label, punycode warn |
| SIWE | `parseSiwe`, `siweProblems`, `describeSiwe`, `siweCrossSite` | EIP-4361 sign-in messages: domain vs. the asking site (`crossSite`), address, chain, expiry, nonce (warnings); bidi / zero-width characters refused |
| Address poisoning | `lookalikeOf`, `RecipientBook` | warns when a new recipient imitates one the user confirmed |
| WebAuthn | `verifyAssertion`, `approvalChallenge`, `derToRaw`, `rawToDer` | ES256 assertion check for "passkey on every signature"; the worker never trusts the page's word |
| Bunker mode (experimental, separate entry `@anywalletkit/extension-kit/bunker`) | `extensionBunker`, `bunkerLedgerStorage`, `evmExposureProbe` | the exposure journal, the exposure scan and protected accounts that sites cannot see; see [Bunker mode](#bunker-mode-experimental) |

## Security model (summary)

- **Keys at rest.** Envelope v2: scrypt N=2^17 r=8 p=1 (`@noble/hashes`) →
  AES-256-GCM wraps a random 32-byte DEK; the DEK seals each secret under AAD
  `forgewallet-vault/secret/<id>` (boxes cannot be swapped). The DEK box's AAD
  binds the exact KDF parameters, so an envelope whose salt or cost was edited
  on disk fails to open; `unlock` refuses sub-floor costs (`weak-kdf`), and
  costs or sizes above `VAULT_LIMITS` (scrypt N ≤ 2^20, r ≤ 16, p ≤ 4; PBKDF2
  ≤ 5 000 000 iterations; 1 000 secrets, 32 passkeys, 4 MiB) before any KDF
  runs (`unsupported-envelope`). Writes to the envelope are serialized (one
  `Vault` per storage area), so parallel imports keep every secret. v1
  envelopes (PBKDF2-SHA256, ≥ 600 000 iterations) still open and are re-sealed
  as v2. Passwords shorter than 8 characters are refused by the vault itself.
  Wrong password and tampering are the same failure (`wrong-password`).
  `create` never overwrites; reset is an explicit `destroy()`.
- **Passkeys.** A passkey wraps the same DEK under HKDF-SHA256(PRF output,
  salt = credential id); the password stays the recovery path.
- **Re-keying.** `changePassword` re-wraps the same DEK, and `removePasskey`
  does not take back a DEK the passkey already unwrapped. After a suspected
  compromise, `rotateVaultKey(password)` makes a fresh DEK, re-seals every
  secret, drops the passkeys (register them again) and writes one envelope;
  hand the returned DEK to `session.unlock`, which replaces the old one.
  `rotateVaultKey(oldPassword, newPassword)` is the password change with a
  fresh DEK. `setSecret` refuses a DEK that does not open the vault's secrets,
  and `unlock` / `unlockWithPasskey` refuse (`wrong-password`) a box that opens
  but holds another vault's key (a spliced dek or passkey box).
- **Unlocked state.** Only the DEK is kept, in `chrome.storage.session`
  (memory-only, trusted contexts), with an expiry enforced on every read and an
  alarm that locks; key buffers this package owns are zeroized after use.
  `unlock` / `lock` / `touch` / `getKey` run one at a time, so activity racing a
  lock never brings the key back. `setAutoLockMs` never pushes the deadline out
  (safe to call at every worker start); `touch` only for explicit user gestures.
- **Stored settings and grants.** `chrome.storage.local` is not authenticated.
  `macJsonStorage(store, { label, key })` adds an HMAC-SHA256 under a key derived
  from the DEK (`deriveStorageMacKey`); a plain, edited or foreign value reads as
  `null` (`read()` says why: `unsigned` / `invalid`). Without a key (locked) it
  reads the stored value unverified and writes it unsigned (or refuses, by
  option), so verify at unlock; after `rotateVaultKey`, `rekey` the stores.
  Rollback: share one `storageVersionLedger({ manifest, mark })` between the
  stores (`versions`) and every signed value carries a version inside its MAC; a
  signed manifest in the same area lists the latest of each, and `mark` (session
  storage) remembers the highest manifest epoch. An older signed value put back,
  or a deleted one, reads as `stale`; so does everything when the manifest is
  missing, edited, or — while the browser session lives — older than the mark.
  Not detectable: the whole area put back (or wiped) consistently when there is
  no mark, i.e. across a browser restart or an extension reload — a restored
  profile backup looks the same. `condemn(key)` after a refused manifest, then
  rewrite the stores; on key rotation `ledger.rekey` first, then each store.
- **Errors to pages.** `toRelayError(e, { log })` passes the wallet's own refusals
  (EIP-1193 codes) and a node's JSON-RPC error (code, revert data) with URLs
  removed; anything else is `-32603 Internal error` on the page and goes to `log`.
- **Origins.** The content script relays only what the page window itself
  posted (`pageRequestFrom`: `event.source` is the page, `event.origin` its
  origin), so an ad or embed in an iframe cannot speak as the site. The
  service worker answers a relay message only when the content script's
  stamped origin equals `port.sender.origin`. Permissions are
  keyed by that origin, never by a URL a page or a WalletConnect peer claims.
- **Requests.** Everything that reveals accounts or moves funds goes through
  the approval queue; blind signing (`eth_sign`) is not offered; typed data for
  another chain, deployments and site-originated EIP-7702 delegations are
  refused; read-only RPC goes to the wallet's own endpoints.
- **Network.** The kit makes no requests of its own beyond the RPC / provider
  calls the wallet wires in; the phishing list is data the wallet ships.

What stays the wallet's job: the extension-page CSP (`script-src 'self'`, no
remote images), a host allowlist for the worker's `fetch`, isolating third-party
network SDKs (WalletConnect, Omniston) in a sandbox page, the reproducible
release build and the store account.

## Bunker mode (experimental)

`@anywalletkit/extension-kit/bunker` brings [`@anywalletkit/bunker`](https://www.npmjs.com/package/@anywalletkit/bunker)
to an extension: a journal of every signature the wallet makes, a scan that says which keys are still
unseen, and protected accounts that sites cannot see and that sign one thing only, a full sweep to a
sealed address of the same wallet. Like the package it builds on, it is experimental: the API may change
in any release.

It is a separate entry. The main entry does not import it, and its two packages are optional peers:

```sh
npm install @anywalletkit/bunker @anywalletkit/kit
```

```ts
import { ExposureLedger, exposureKey } from '@anywalletkit/bunker'
import { bunkerLedgerStorage, extensionBunker } from '@anywalletkit/extension-kit/bunker'

// service worker, after unlock (the ledger's MAC needs the vault key)
const ledgerStore = macJsonStorage(chromeJsonStorage(chrome.storage.local, 'my-wallet.bunker-ledger'), { label: 'bunker-ledger', key, versions })
const ledger = await ExposureLedger.load(bunkerLedgerStorage(ledgerStore))
const bunker = extensionBunker(ledger, {
  protect: ({ chain, address }) => safe.has(exposureKey(chain, address)), // your own list of protected accounts
  isSealedDestination: (chain, address) => mySealedAddresses.has(address),
  isFullSweep: (sweep) => leavesNothingBehind(sweep),
  own: (origin) => origin === myOwnOrigin,                                // your Send page, if it calls the sign handler
})

const keyring = bunker.keyring(await Keyring.load({ storage, secrets, chains })) // keep this one, drop the raw one
const router = new RequestRouter({
  permissions: bunker.permissions(permissions),   // also what your Solana / TON / Tron / Bitcoin / NEAR providers read
  accounts: bunker.accounts(accounts),
  sign: createSignHandler({ approvals, rpc, signerFor: bunker.signerFor(signerFor) }),
  networks, approvals, rpc, emit,
})
const reports = await bunker.scan(scanAccounts, { networks, rpc, chains: ['eip155:1', 'eip155:8453'] })
```

**Where a key is used.** An extension uses a key in two places, and the adapter guards both:

| Place | Guard | What goes through it |
| --- | --- | --- |
| The account a keyring handle opens | `bunker.keyring(keyring)` (or `bunker.account(account)`) | every chain family and every method that signs: your Send, the swap engine, Earn modules, your own providers for Solana, TON Connect, Tron, Bitcoin, NEAR and WalletConnect. It is `applyPolicies` with `bunkerPolicies` from the kit, so a method the policies cannot read is refused, not signed |
| The `EvmSigner` of `createSignHandler` | `bunker.signerFor(signerFor)` | `personal_sign`, typed data and `eth_sendTransaction` from sites, the only signatures this kit calls a key for itself. `signerFor` now gets a third argument, `{ origin, request }` |

Each records the signature in the ledger **before** the key signs. When the record cannot be saved,
nothing is signed (`ledgerFailure: 'continue'` lets an account that is not protected go on and tells
`onLedgerError`). There is no single point below these two: the kit holds no key outside
`createSignHandler`, and the vault only sees "a secret was read", not what it is used for. The build
fails when the keyring, the signer or the permission store gains a public method the adapter does not
classify, and the tests fail with it.

**A protected account** (your `protect` predicate says so) in `enforce` mode, the default:

| It is asked to… | Result |
| --- | --- |
| connect to a site, or sign anything for one | `dapp-request`; the site is answered as if it had never been connected |
| sign a message or typed data (a permit, a gasless order) | `off-chain-signature` |
| approve, revoke | `not-a-sweep` |
| call a contract | `unsealed-destination` at the keyring account, `not-a-sweep` at the sign handler |
| send to an address that is not sealed and its own | `unsealed-destination` |
| run a swap or an Earn plan | each operation by its rule above; `bunker.check` refuses the plan before its sheet (`not-a-sweep`) |
| send part of its balance | `partial-spend` |
| sweep everything to a sealed address of the same wallet, from the wallet's own screen | signed, after the ledger is written |

The refusal is a `BunkerViolationError` with the rule. `bunker.check(request)` gives the same answer
before a sheet opens (`{ kind: 'other', what: 'swap', chain, from }` before `reviewSwapPlan`).
`mode: 'warn'` refuses and hides nothing: `onWarning` is told the rule, and the ledger is still written.

**Hidden from sites.** `bunker.accounts` keeps a protected account out of `eth_accounts`, the connect
sheet and the signing check. `bunker.permissions(store)` is the permission store as sites may see it:
`get`, `list`, `onChange` and what the writes return leave protected accounts out of every list (EVM,
Solana, TON, Tron, Bitcoin, NEAR); `grant`, `connect` and `connectChain` refuse one. Hand this view,
not the store, to the router and to your own providers. The stored grant is not rewritten, so an
account that becomes protected later stops being shown at once, and is shown again to the same sites
when it leaves the bunker; `bunker.hiddenGrants(store)` lists those grants for your own screen. A TON
Connect or Bitcoin connection hands the site the public key, so the view writes it to the ledger
(`dapp-session`) before the grant is stored: store the grant first, then answer the site.

**Storage.** The ledger holds no secret, but an entry removed, or an older list put back, would turn an
exposed key into a "sealed" one. Keep it where the kit keeps state a page must not edit: a
`macJsonStorage` store with your `storageVersionLedger`. `bunkerLedgerStorage` then loads only a value
that verifies and throws `BunkerLedgerError` (`no-key`, `unsigned`, `invalid`, `stale`, `malformed`)
for anything else; it never loads a refused ledger as an empty one. Starting a new journal is your own
write (`store.write([])`) after the user was told. Keep your list of protected accounts in such a
store too, and read a list that does not verify as "every account is protected".

**The way out.** Bunker mode keeps no state of its own that could lock funds. Who is protected is your
predicate: when your own screen takes an account off your list, the next request finds it unprotected
and it signs, connects and sends like any other; then sweep it. No site can do this: the request
router has no method that reaches the predicate. If the ledger's storage is broken for good, take the
account out of the bunker and set `ledgerFailure: 'continue'`.

**Limits.**

- The sign handler's guard reads no calldata: for it only a native send without data can be a sweep. A
  protected account sweeps tokens through its keyring account (`account.transfer`), where the kit
  reads who the transfer pays.
- A key that never passes the keyring (a hardware signer) is not seen: call `bunker.admit(request)`
  before it signs.
- `keyring.exportSecret` / `exportPrivateKey` hand out the secret itself. Nothing guards a key after that.
- Hidden means the wallet does not hand the account out. A site that learned the address elsewhere
  still knows it.
- Only an EVM probe ships with the scan; every network you name learns every address scanned.

`bunker.scan` reports carry `codes` beside the sentences (how a key was exposed, or `no-probe` /
`probe-failed` when nothing is known) and `firstExposedAt`. `isSealedDestination` is optional: a
wallet that runs `warn` only can leave it out; in `enforce` every send of a protected account is
then refused.

What you build: the screens (the scan result, "protect this account", "move to safety", the notice
when a request was refused), your list of protected accounts, and `isSealedDestination` /
`isFullSweep` over your own balance reads.

## Using the chrome adapters

```ts
import {
  Vault, Session, PermissionStore, NetworksTable, ApprovalQueue, RequestRouter,
  chromeLocalVaultStorage, chromeSessionStorage, chromeAlarms, chromeJsonStorage,
  chromeKeyringStorage, vaultSecretStorage, checkSenderOrigin, isRelayRequest, PORT_NAME,
} from '@anywalletkit/extension-kit'

// service worker
const vault = new Vault({ storage: chromeLocalVaultStorage(chrome.storage.local) })
const session = new Session({ storage: chromeSessionStorage(chrome.storage.session), alarms: chromeAlarms(chrome.alarms) })

// onboarding
const dek = await vault.create(password)          // refuses if a vault exists or the password is too short
await vault.setSecret(dek, 'main', utf8(seedPhrase))
await session.unlock(dek)                         // dek is zeroized here

// @anywalletkit/keyring on top of the vault
const keyringStorage = chromeKeyringStorage(chrome.storage.local)
const secrets = vaultSecretStorage(vault, session) // VaultError('locked') once the session expired

// the dApp side
const permissions = new PermissionStore(chromeJsonStorage(chrome.storage.local, 'my-wallet.permissions'))
const networks = new NetworksTable(chromeJsonStorage(chrome.storage.local, 'my-wallet.networks'))
const approvals = new ApprovalQueue(myApprovalWindow) // chrome.windows.create({ type: 'popup' }) behind ApprovalWindow
const router = new RequestRouter({ permissions, networks, approvals, accounts, rpc, emit, sign })

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return
  port.onMessage.addListener(async (msg) => {
    if (!isRelayRequest(msg)) return
    const origin = checkSenderOrigin(port.sender, msg.origin)
    if (!origin) return // forged origin: dropped, not answered
    const result = await router.handle(origin, msg.chain, msg.method, msg.params)
    // post a RelayResponse { kind: 'response', id: msg.id, … } back on the port
  })
})
```

`memoryVaultStorage`, `memorySessionStorage`, `memoryAlarms`,
`memoryJsonStorage` and `memoryApprovalWindow` are the in-memory twins for tests.
