---
"@anywalletkit/protocol-swap2-kyberswap": minor
---

KyberSwap limit orders and RFQ makers, each behind its own setting: `kyberswapProvider({limitOrders: "include"})` and `{rfq: "include"}`. Both default to `"exclude"`. With both excluded, the request is 0.2.0's byte for byte (`excludeRFQSources=true`). `excludeRfqSources` is deprecated: `false` still means both `"include"`.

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
