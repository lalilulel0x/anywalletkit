---
'@anywalletkit/core': minor
---

Add `PqSigner`, `externalPqSigner`, `PqAlgorithm` and `pqAssumption`: the interface for post-quantum keys (RFC 0001). It is separate from `Signer`, so no chain package is handed a key it does not understand. Nothing existing changes.
