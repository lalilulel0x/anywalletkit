---
'@anywalletkit/conformance': minor
---

Add `describePqSigner`: the suite every post-quantum `PqSigner` runs (RFC 0001). It checks the scheme a signer states, a stable public key handed out as a copy, signatures that verify under that key and fail for any flipped bit, the refusal of a signature without a context, that no secret can be read from the object, and `dispose()`. Known answers and the requests a signer must refuse are passed in.
