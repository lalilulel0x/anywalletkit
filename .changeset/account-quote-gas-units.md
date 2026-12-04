---
"@anywalletkit/core": minor
"@anywalletkit/wallet-evm": minor
"@anywalletkit/conformance": minor
---

An account's fee quote can report the gas units it prices. `IWalletAccountReadOnly.quoteSendTransaction` answers `{ fee, gas? }`: `gas`, where the chain counts gas, is the transaction's own gas limit, else the network's estimate of it without headroom. wallet-evm reports it from `quoteSendTransaction` and `quoteTransfer` (new exported type `EvmFeeQuote`); the fee is unchanged. Other chain packages leave it out. `createMockAccount({ gas })` (conformance) makes the mock's quotes report it: the call's own `gasLimit`, else that figure; without the option the mock answers `{ fee }` as before.

The swap engine (protocol-swap2-core) builds an `ownGasEstimate` call's gas limit on it. Nothing to change for callers that read `fee`; an account implementation of your own can add `gas` to get the explicit limit for such swaps, and keeps the earlier behaviour without it.
