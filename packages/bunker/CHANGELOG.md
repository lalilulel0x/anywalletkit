# @anywalletkit/bunker

## 0.1.0

### Minor Changes

- bea57bc: New package, experimental: Bunker mode. It tells which addresses can still hide their public key (`sealability`), keeps a device-local ledger of what the wallet signed (`ExposureLedger`), scans accounts (`scanExposure`, `evmNonceProbe`, which reads the pending nonce on every given EVM network), finds the next unused address of the same seed (`nextSealedIndex`), and composes over the kit's policies (`bunkerPolicies`): a protected account may only sweep everything to a sealed address of the same wallet (`enforce`), or the app is only told (`warn`). Every confirmed write is recorded before the kit signs. The ledger keeps one entry per key and reason; `ledgerFailure: 'continue'` keeps a storage failure from blocking a write the package does not guard. Proposed in #82 by lalilulel0x.
  
  The rules also work without a kit `WriteIntent`, for a wallet that does not sign through the kit's policies (a browser extension): `judgeBunker(request, options)` reads a small request (`message`, `typed-data`, `send` with its destinations, `other`, `session`) and names the rule it breaks; `bunkerGate(ledger, options)` adds the `protect` question, `enforce` / `warn` and the write-ahead record (`check`, `record`, `admit`). `bunkerPolicies` judges through them, and `bunkerRequestOf(intent)` gives the request for a kit write. One rule exists only there: a request a site asked for (`dapp: true`), and every `session`, is refused for a protected account with `dapp-request`. `BunkerViolationError` carries the `request`; `intent` is set when the refusal came from `bunkerPolicies`.
  
  `exposureKey` is one key for every spelling of an address: a TON account raw (`0:ab…`) or friendly (`UQ…`, `EQ…`), a Tron account in base58 or hex. `evmNonceProbe` with no network to ask answers "cannot tell", not "sealed".
  
  Scan reports carry codes beside the sentences: `codes: ExposureCode[]`, with `reasons[i]` the default text of `codes[i]`. The first code is the address type (`sealability(…).code`, a new `SealabilityCode`), then `imported-key`, then what the status rests on. An exposed key lists one code for each reason the ledger holds (`transaction`, `message`, `typed-data`, `dapp-session`, `on-chain`), the same on every scan: a transaction a scan found on the chain reads `on-chain` afterwards too, no longer "this wallet has signed with this key". `firstExposedAt` is the earliest of them. `unknown` says why: `no-probe` (no probe for the chain family), `probe-failed` (the probe could not tell), or the address type itself (`unknown-address-type`, `unknown-chain`; no probe is asked for those).
  
  `nextSealedIndex`: `isUsed` may answer `undefined` when it could not tell, and the search then stops with `SealedIndexError` (`code: 'cannot-tell'`, with the index and address); the index is never skipped and never taken, and only a plain `false` takes an address. The other two failures are the same class with `none-found` and `unsealable`.
  
  `isSealedDestination` is optional in `bunkerPolicies`, `judgeBunker` and `bunkerGate`. Without it no address counts as sealed: a protected account's send is an `unsealed-destination`, refused in `enforce` and reported in `warn`.
  
  `@anywalletkit/kit` is an optional peer with the range `>=0.9.0 <1.0.0`: the package uses its types only, for `bunkerPolicies`.
