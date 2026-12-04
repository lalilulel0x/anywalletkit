---
"@anywalletkit/bunker": minor
---

New package, experimental: Bunker mode. It tells which addresses can still hide their public key (`sealability`), keeps a device-local ledger of what the wallet signed (`ExposureLedger`), scans accounts (`scanExposure`, `evmNonceProbe`, which reads the pending nonce on every given EVM network), finds the next unused address of the same seed (`nextSealedIndex`), and composes over the kit's policies (`bunkerPolicies`): a protected account may only sweep everything to a sealed address of the same wallet (`enforce`), or the app is only told (`warn`). Every confirmed write is recorded before the kit signs. The ledger keeps one entry per key and reason; `ledgerFailure: 'continue'` keeps a storage failure from blocking a write the package does not guard. Proposed in #82 by lalilulel0x.
