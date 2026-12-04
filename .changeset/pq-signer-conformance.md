---
'@anywalletkit/conformance': minor
---

Add `describePqSigner`: the suite every post-quantum `PqSigner` runs (RFC 0001). It checks:

- the scheme, version and signature limit a signer states;
- a public key that is the same before and after every signature, handed out as a copy;
- signatures that verify under that key and fail for any flipped bit, the third as well as the first, each a new array;
- that the caller's message and options are left as they were;
- that the signer signs the bytes a `Uint8Array` holds, whatever the array's own methods answer, and refuses anything that is not a `Uint8Array`;
- the refusal of a signature without a context;
- that 16 bytes in a row of a secret cannot be read from the object, from what it returns (with the buffers behind it) or from the errors it throws, as bytes, hex, base64, decimal lists, one-character-per-byte strings or large integers;
- that `dispose()` ends the signer for good, and that a call in flight gives a right signature or a refusal.

Known answers and the requests a signer must refuse are passed in. The doc comment lists what the suite cannot see.
