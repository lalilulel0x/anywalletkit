# @anywalletkit/bunker

> **Experimental, not published.** Part of [RFC 0001](../../rfcs/0001-pqai-hash-signatures.md).

Bunker mode: keep the public keys of large accounts unseen until their funds are behind a post-quantum key.

An attacker who can turn a public key into a private key needs the public key first. On most chains an address is only a hash of it, so the key stays hidden until the account signs something. This package tracks that, and stops a protected account from giving it away.

- **`sealability(chain, address)`**: can this address hide its key at all? EVM, Tron, Bitcoin SegWit v0, Zcash transparent and TON can. Solana, NEAR and Taproot cannot.
- **`ExposureLedger`**: what this device has signed. The chain shows transactions; only the wallet knows about a login signature, which exposes the key while the nonce stays 0.
- **`scanExposure`**: address type, ledger and chain together, per account: `sealed`, `exposed`, `unsealable` or `unknown`.
- **`bunkerPolicies`**: policies for `@anywalletkit/kit`, composed over your own. A protected account can do one thing: sweep everything to a sealed address of the same wallet.
- **`nextSealedIndex`**: the address to sweep to.

```ts
import { ExposureLedger, bunkerPolicies, evmNonceProbe, nextSealedIndex, scanExposure } from '@anywalletkit/bunker'

const ledger = await ExposureLedger.load(storage)            // public data, plain storage is fine
const reports = await scanExposure(accounts, { ledger, probes: { eip155: evmNonceProbe(chains, rpc) } })

const wallet = new Wallet(signer, {
  policies: bunkerPolicies(ledger, {
    protect: (intent) => inBunker.has(intent.from),
    isSealedDestination: (chain, address) => mySealedAddresses.has(address),
    isFullSweep: (intent) => leavesNothingBehind(intent),
    inner: appPolicies,                                       // your lists, fee caps and confirm screen
  }),
})
```

| A protected account asks to… | Result |
|---|---|
| sign a message or typed data | refused (`off-chain-signature`) |
| approve, revoke, call a contract | refused (`not-a-sweep`) |
| send to an address that is not sealed and its own | refused (`unsealed-destination`) |
| send part of its balance | refused (`partial-spend`) |
| sweep everything to a sealed address | allowed; written to the ledger before the wallet signs |

Every confirmed write of every account, protected or not, is recorded. `mode: 'warn'` reports instead of refusing.

## Limits

- The sweep transaction itself shows the key while it waits in the mempool.
- Solana, NEAR and Taproot accounts cannot be sealed. They need a leanSPHINCS vault or the chain's own recovery keys (RFC 0001, sections 7 and 8).
- Only an EVM probe ships. Bitcoin, Zcash, Tron and TON probes are listed in `rfcs/0001/IMPLEMENTATION.md`.
- A scan asks an RPC about every address, which links them at that provider.
