---
"@anywalletkit/extension-kit": minor
---

New entry, experimental: `@anywalletkit/extension-kit/bunker`, Bunker mode for an extension. `extensionBunker(ledger, options)` puts the rules and the write-ahead ledger of `@anywalletkit/bunker` at the two places an extension uses a key, and takes protected accounts out of what sites see:

- `bunker.keyring(keyring)`: every account the keyring opens, on every chain family, signs through `applyPolicies` with `bunkerPolicies`;
- `bunker.signerFor(signerFor)`: the signer of `createSignHandler` (`personal_sign`, typed data, `eth_sendTransaction`);
- `bunker.accounts(accounts)` and `bunker.permissions(store)`: a protected account is in no account list and no grant a site-facing reader gets (EVM, Solana, TON, Tron, Bitcoin, NEAR), and a connection that names one is refused; a connection that hands out the public key (TON Connect, Bitcoin) is recorded first;
- `bunker.check` / `bunker.admit` for a refusal before a sheet, `bunker.scan` (`scanExposure` over the wallet's networks and RPC, the caller names the EVM networks), `bunkerLedgerStorage` (the ledger in a `macJsonStorage` store: a value that does not verify is refused, never loaded as empty).

A protected account signs one thing, a full sweep to a sealed address of the same wallet (`enforce`), or the wallet is only told (`warn`). Who is protected is the wallet's own `protect` predicate, which is also the way out.

The main entry does not import the new one. `@anywalletkit/bunker` (its 0.1 line) and `@anywalletkit/kit` (`>=0.9.0 <1.0.0`) are optional peer dependencies, needed only for `@anywalletkit/extension-kit/bunker`; an extension on another kit patch installs as before.

`SignDeps.signerFor` gets a third argument, `{ origin, request }` (`SignContext`): who asked and the request the user approved. A signer written for two arguments is not affected.
