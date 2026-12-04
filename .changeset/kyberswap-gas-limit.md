---
"@anywalletkit/protocol-swap2-kyberswap": patch
---

Fix: KyberSwap swaps ran out of gas on routes through oracle-priced pools (Ethereum, 2026-12-04, 19 WETH → USDC: two of three execution quotes reverted, sent with the wallet's estimate × 1.2). The execution quote now carries the `gas` of KyberSwap's `/route/build` answer as `txRequest.venueGas` (a decimal string from 21 000 to 10 000 000; a malformed figure is left out, never refused), and the build passes it to the engine. With protocol-swap2-core's explicit limit for `ownGasEstimate` calls, the swap goes out with `max(the account's estimate, that figure) × 1.3 + 100 000`. KyberSwap's figure is a floor, never a ceiling. The route's `gasEstimate` takes the build's figure when the route stated none. `kyberPins` declares `ownGasEstimate`, so a remote stub sends the same way. `preflightDeposit` and the check that the transaction is the quoted swap are unchanged: they compare target, calldata and value.

Fix: `kyberVerifyQuote` (the app's check of a quote behind `remoteProvider`, in `kyberPins`) skipped the slippage floor when the request named no slippage, so a backend's minimum of one unit with matching calldata passed. It now holds the minimum to the provider's default, `KYBER_DEFAULT_SLIPPAGE_BPS` (50 bps, exported), and refuses a slippage that is not an integer from 0 to 9 999.
