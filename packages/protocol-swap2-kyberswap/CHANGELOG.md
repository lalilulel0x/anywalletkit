# @anywalletkit/protocol-swap2-kyberswap

## 0.3.1

### Patch Changes

- 27f804e: Fix: KyberSwap swaps ran out of gas on routes through oracle-priced pools (Ethereum, 2026-12-04, 19 WETH → USDC: two of three execution quotes reverted, sent with the wallet's estimate × 1.2). The execution quote now carries the `gas` of KyberSwap's `/route/build` answer as `txRequest.venueGas` (a decimal string from 21 000 to 10 000 000; a malformed figure is left out, never refused), and the build passes it to the engine. With protocol-swap2-core's explicit limit for `ownGasEstimate` calls, the swap goes out with `max(the account's estimate, that figure) × 1.3 + 100 000`. KyberSwap's figure is a floor, never a ceiling. The route's `gasEstimate` takes the build's figure when the route stated none. `kyberPins` declares `ownGasEstimate`, so a remote stub sends the same way. `preflightDeposit` and the check that the transaction is the quoted swap are unchanged: they compare target, calldata and value.
  
  Fix: `kyberVerifyQuote` (the app's check of a quote behind `remoteProvider`, in `kyberPins`) skipped the slippage floor when the request named no slippage, so a backend's minimum of one unit with matching calldata passed. It now holds the minimum to the provider's default, `KYBER_DEFAULT_SLIPPAGE_BPS` (50 bps, exported), and refuses a slippage that is not an integer from 0 to 9 999.
- Updated dependencies [27f804e]
- Updated dependencies [27f804e]
  - @anywalletkit/core@0.10.0
  - @anywalletkit/protocol-swap2-core@0.19.0
  - @anywalletkit/protocol-swap2-wrap@0.5.1
  - @anywalletkit/swap2-assets@0.3.0

## 0.3.0

### Minor Changes

- 659e71d: KyberSwap limit orders and RFQ makers, each behind its own setting: `kyberswapProvider({limitOrders: "include"})` and `{rfq: "include"}`. Both default to `"exclude"`. With both excluded, the request is 0.2.0's byte for byte (`excludeRFQSources=true`). `excludeRfqSources` is deprecated: `false` still means both `"include"`.
  
  KyberSwap's `excludeRFQSources` leaves out RFQ makers and limit orders together. Limit orders without RFQ therefore exclude the chain's RFQ sources by name (`KYBER_RFQ_SOURCES`, read from KyberSwap's source list 2026-11-30). The execution quote asks `/routes` with the same filters as the dry quote.
  
  A route through either kind (`kyberSourceKind`):
  - carries `providerData.offchain` (`"rfq"`, `"limit-order"` or both);
  - lives at most 10 s with an RFQ maker (`KYBER_RFQ_TTL_MS`) and 30 s with a limit order (`KYBER_LIMIT_ORDER_TTL_MS`), within `quoteTtlMs`;
  - shows the build's own `amountOut` when that is lower than the route's. A build under the quote's minimum is refused (`price_check_failed`).
  
  A swap whose maker quote or limit order no longer fills reverts in the pre-signing simulation. It is refused as `quote_expired`, nothing sent. The calldata check, pins, simulations, `exactAllowanceOnly` and the gas and price gates are unchanged: every RFQ and limit-order build measured passed them as they are.
  
  Measured 2026-11-30 (README, "RFQ and limit orders") on 20 pairs on Ethereum, Base, Arbitrum and BNB Smart Chain, in bps of output against today's route:
  
  | Swap | Limit orders only | Both | Off-chain hops |
  |---|---|---|---|
  | Ethereum DRV → USDC, $23.8k | +15.1 (+46 and +59 earlier that day) | +15.1 | limit order |
  | Base USDC → VIRTUAL, $19.9k | +0.9 | +7.3 | Bebop, pmm-8/19/21 |
  | BNB Smart Chain CAKE → USDT, $30.8k | +0.1 | +1.4 | pmm-19 |
  | 17 other pairs (majors, $1k–$500k) | −0.4 … +0.8 | −1.0 … +0.6 | timing noise |
  
  Calldata built at the quote and simulated later:
  
  | Route | 0 s | 10 s | 30 s | 60 s |
  |---|---|---|---|---|
  | With a limit order | 2/2 | 2/2 | 2/2 | 2/2 (one followed further ran to 91 s and reverted from 121 s) |
  | With an RFQ maker | 5/7 | 5/7 | 4/7 | 4/7 |
  
  Recommended for an app with an approval between the quote and the signature: `limitOrders: "include"` with `rfq: "exclude"`.
  
  For a client without partner access, KyberSwap refuses a route of RFQ sources alone (`40011`). RFQ makers appear only as hops inside mixed routes, and not every minute.

## 0.2.0

### Minor Changes

- dce6a13: Every quote, dry or for execution, carries `gasEstimate` = KyberSwap's `routeSummary.gas` from `GET /routes` (asked with `gasInclude=true`), `gasEstimateSource: "venue"` (`kyberGasEstimate(routeGas)` is the rule): a dry quote no longer leaves the router to assume a gas limit. Execution is unchanged (the account's own estimate, no gas limit on the transaction), and so are the checks. Measured 2026-11-28 on 16 recorded live routes over nine chains, each built call simulated: gas used ÷ `routeSummary.gas` 0.58–1.85 (median 0.73); prop-AMM routes can run over (README). The provider declares `exactAllowanceOnly` (protocol-swap2-core) on the generic-build routers (Ethereum, Base, BNB Smart Chain, Arbitrum, Optimism, Polygon, Avalanche, Linea; a chain it does not list counts as generic): their owner key manages the `swapGeneric` executor whitelist and could spend an allowance left there, so the engine holds KyberSwap routes on those chains to an exact allowance, revoked when unspent, whatever `allowanceReuse` / `revokeUnspentApproval` the app set. `kyberExactAllowanceOnly(chain)` is exported and in `kyberPins` for a remote stub.

### Patch Changes

- 96e754d: README: `QuoteParams.blockNumber` is not supported by this provider (its price comes from an API, or is not a pool price compared across venues at one block); its quotes name no block. No code change.
- Updated dependencies [94fdfb0]
- Updated dependencies [96e754d]
- Updated dependencies [dce6a13]
- Updated dependencies [dce6a13]
- Updated dependencies [dae04d2]
  - @anywalletkit/protocol-swap2-core@0.18.0
  - @anywalletkit/protocol-swap2-wrap@0.5.0

## 0.1.0

### Minor Changes

- 3fd2ca4: New package: KyberSwap Aggregator as a same-chain swap2 provider on 18 EVM chains (Ethereum, Base, BNB Smart Chain, Arbitrum, Optimism, Polygon, Avalanche, Linea, Sonic, Berachain, Unichain, HyperEVM, Plasma, Monad, MegaETH, Robinhood Chain, Arc, Elysium), settled through MetaAggregationRouterV2. Built from KyberSwap's Aggregator API and router contracts, no KyberSwap SDK. No integrator fee. Keyless (public API) or with an API-gateway key (`apiKey`, `https://api.kyberswap.com/swap`, kept on a server; with a key only `X-Api-Key` is sent).
  
  - **Nothing in the build is trusted.** KyberSwap's `/route/build` encodes whatever route summary it receives, so `checkKyberTransaction` decodes the calldata strictly (re-encoded byte for byte) and refuses unless: the target is the pinned router and the call is `swap()` (`swapGeneric`, `swapSimpleMode` and router V3 refused by name); the executor is the pinned AggregationExecutorProxy; the input token and amount, output token and receiver are the request's; the minimum is at least the quote's and the caller's floor; there are no fee receivers, no permit and no flag but `0x200`. The same check runs on the device for a quote from a backend (`remoteProvider({name: 'kyberswap', baseUrl, ...kyberPins})`).
  - **Simulated before the user pays anything:** a native input with a balance override; a token input's approval and swap as one `eth_simulateV1` block before any approval (or the plain call when the allowance is already there), so a route that reverts never asks for an approval. Without an RPC answering, the swap is refused.
  - `providerData.priceImpactBps` from KyberSwap's own USD valuation of the route (routes losing 25–68% come back with code 0 and no impact field), so the router can warn even when the app prices neither token.
  - The API slippage is lowered just enough that KyberSwap's minimum (one unit under the usual formula) never falls below core's slippage floor.
  - Classified refusals: 429 `rate_limited`, 5xx `upstream_unavailable`, a revert in the simulation `simulation_failed` / `price_check_failed`.
  - `describeKyberActivity`, `KyberswapSwap2Protocol` standalone, `kyberPins`, `KYBER_CHAINS`.
  - Checked live, read-only (`scripts/verify-live.mjs`, keyless or with `KYBERSWAP_API_KEY`): router and executor code and build on all 18 chains, and an executable quote each way on 17 (Robinhood Chain has no corridor in the catalog). Funded on Base (2026-11-24): a native and a token sale, allowance back at 0.
  - Used with KyberSwap's written consent (2026-11-26).
