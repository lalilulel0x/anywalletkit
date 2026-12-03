---
"@anywalletkit/protocol-swap2-relay": patch
---

Quotes come from Relay's `POST /quote/v3` (`/quote/v2` is deprecated since 2026-11-25, rate-limited from 2027-01-09 and retired on 2027-02-23). The order is still asked for (`includeProtocolData`) and verified exactly as before; only the answer's envelope is read differently: each step's transaction is the step's `data` (no `items`), the request id is the answer's own `requestId`, and Relay's fee is `fees.swap` + `fees.execution` + `fees.platform` in `fees.currency` (what v2 called `fees.relayer`; a USD cost is negative in v3). The app-fee (`fees.app`) and gas top-up (`details.currencyGasTopup`) refusals read the same fields. `/quote/v3` answers only with an API key: pass `apiKey` (server) or a `baseUrl` proxy that adds it; a 401 without a key now says so.
