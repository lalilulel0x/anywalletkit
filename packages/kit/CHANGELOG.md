# @anywalletkit/kit

## 0.9.3

### Patch Changes

- Updated dependencies [27f804e]
  - @anywalletkit/core@0.10.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.9.2

### Patch Changes

- f7ea5b2: Zcash shielded (`zs1…`), unified (`u1…`) and TEX (`tex1…`) recipients are known destinations again, on mainnet and testnet. The policy guard only accepted base58 (transparent `t1…` / `t3…`), so almost every transfer to a shielded or unified address came out `destinationUnknown`, and an allowlist refused it even when it listed that address. A recipient now counts as known when it is base58 or a Zcash bech32 / bech32m address with a valid checksum. A padded (space, U+FEFF), mixed-case, broken-checksum or other-chain address is still unknown.

## 0.9.1

### Patch Changes

- Updated dependencies [0d51c25]
- Updated dependencies [fb01615]
  - @anywalletkit/core@0.9.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.9.0

### Minor Changes

- 1c09fbc: `applyPolicies`: an EVM `sign` of a string whose UTF-8 encoding — what an EIP-191 signer signs — is exactly 32 bytes
  is no longer a plain message. Like a 32-byte `Uint8Array` or a `0x` + 64-hex string it is a blind hash signature (CoW
  Protocol's `ethsign` orders and other verifiers of eth_sign-wrapped digests accept those 32 bytes as an order or a
  transfer, and a site can grind an order until its digest is valid UTF-8): `kind: 'typedData'`, `message: false`,
  `blindHash: true`, unknown destinations. New `WriteIntent.blindHashForm` (`'bytes' | 'hex' | 'text'`, type
  `EvmSignBlindHashForm`) says which form came, so `confirm` can make it a danger screen and word it ("This looks like a
  hidden hash. Signing it may authorize a transfer or an order.", Reject / Sign anyway); a `confirm` that already turns
  `blindHash` into one covers it. The length is counted in UTF-8 bytes, not characters: 16 two-byte letters, 8 emoji
  or a BOM plus 29 characters are 32 bytes; 32 characters with one `é` are 33. The guarded account is handed the
  caller's string as it is, so for the `0x` + 64-hex form wallet-evm signs the 66 bytes of its text, as before.
  
  - **Breaking:** for such text `kind` is `'typedData'`, no longer `'message'`. Without a `confirm` hook an allowlist now
    refuses it (`PolicyViolationError`, `allowlist`) and so does a blocklist (`blocklist`); with one, `confirm` gets
    it, under an allowlist too — the hex and bytes forms stay refused under an allowlist before `confirm`. Only a
    function is a `confirm` hook: `confirm: null`, `false`, `0` or `''` count as none here as everywhere else (the
    lists refuse), and any other value that is not a function refuses every write with a `TypeError` before any rule
    (it was called, and threw, after them).
  - **Breaking:** whether a `sign` is an EVM one follows the account's namespace, not the spelling of the chain it was
    asked for. An EVM account asked for by namespace (`getAccount('eip155')`), registered under another key
    (`registerWallet('evm', …)`), or wrapped with `applyPolicies(account, policies, 'eip155')` now gets all three
    forms flagged — the hex and bytes forms too, which passed there as plain messages. For those two forms that
    means: `confirm` gets `kind: 'typedData'` with `blindHash: true` instead of `kind: 'message'`; an allowlist
    refuses them, with or without `confirm` (`allowlist`); a blocklist refuses them when there is no `confirm`
    (`blocklist`).
  - **Breaking:** the rules of the account's own namespace apply however it was asked for. An EVM account whose chain
    was not known yet (wallet-evm without `chainId`, offline or before its first `eth_chainId`) asked for under a key
    that is no chain id of its family — a registration key (`getAccount('evm')`, `getManager('evm')`),
    `applyPolicies(account, policies, 'ethereum')`, another family's id — matched no rule at all: a blind hash `sign`
    in every form and typed data without `domain.chainId` were signed with an `eip155` allowlist or blocklist in
    place. They are judged by the `eip155` rules now. Under such a key an exact-id rule (`'eip155:1'`) needs the
    account's chain as under a namespace (learned from the RPC, or `PolicyViolationError('chain')` offline).
  - **Breaking:** a write of an account asked for under a key that is neither a chain id of its family nor its
    namespace is read on the account's own chain, not on the key — for every chain family, whether the chain was
    known or not. `confirm` gets `chain` as the account's id (`eip155:1`, `solana:5eykt…`, `ton:-239`,
    `zcash:mainnet`; `eip155:unknown` for an off-chain signature of an EVM account that has not learned its chain)
    instead of the key (`evm`, `sol`, `tonkey`, `zec`), and the write is read by its chain's rules,
    not the generic ones. EVM (`registerWallet('evm', …, { chainId: 1 })` + `getAccount('evm')`): an ERC-20
    `transfer` in a transaction's calldata makes its recipient a destination next to the token, so an
    `eip155: [TOKEN]` allowlist now refuses a transfer to a recipient not on it and a blocklist on the recipient
    refuses it; `approve({ token, amount: 0 })` on an ERC-20 is `kind: 'revoke'` (asked through `getTokenInfo` when
    the token is not in the catalog), and a revoke skips the allowlist. TON under such a key: a jetton transfer carries `attachedValue` and
    `forwardTonAmount` and the jetton is a destination (a blocklist on it refuses). Zcash under such a key: a
    recipient that is not plain base58 (padded with a space or U+FEFF) is `destinationUnknown`, so a blocklist without
    `confirm` refuses it. Tron and NEAR token transfers through a contract (a TRC-20 `transfer`, a NEP-141
    `ft_transfer`) were `destinationUnknown` with no destination under such a key (an allowlist refused them, so did a
    blocklist without `confirm`): the token contract and its recipient are their destinations now, judged like any
    other. Solana transactions are read by Solana's rules. An account asked for by its namespace
    (`getAccount('ton')`) is read on that namespace as before.
  - **Breaking:** a blind hash needs the account's chain like typed data when an exact-id rule of the family
    (`'eip155:1'`) could be the account's own: an account that reports `eip155:unknown` asks its RPC for the chain id
    first, and an offline one is refused with `PolicyViolationError('chain')`; before, it was signed without any rule.
  - **Breaking:** an EVM `sign` of anything but a string or a `Uint8Array` (an array of numbers, another typed array
    even one whose species is `Uint8Array`, an `ArrayBuffer`, an array-like, `{ raw }`) is refused with
    `PolicyViolationError('method')` before any rule or `confirm` — wallet-evm read some of them as 32 raw bytes
    while the policies saw a plain message. A `Uint8Array` from another realm, a subclass or a Node `Buffer` still
    works.
  - **Breaking:** an EVM `sign` of a string with a lone surrogate (a UTF-16 unit U+D800–U+DFFF that is not half of a
    pair) is refused with `PolicyViolationError('method')` before any rule or `confirm`. The `TextEncoder` polyfill of
    the Hermes setup (fastestsmallesttextencoderdecoder 1.0.22) encodes some of them differently from the spec — it
    swallows the unit after a lone high surrogate, and drops the last byte of a trailing one when exactly
    2 × length + 6 bytes come before it and its buffer has not grown — so 33 counted bytes could be signed as 32; on
    every well-formed string it, the spec and the kit agree.
  - **Breaking:** the two refusals above (`method`) apply to every EVM account behind the policies, also with no rule
    configured: every account a `Wallet` created with `policies` hands out (`policies: {}` included), every account a
    protocol module is given, and an account of a `Wallet` without policies asked for by an exact chain id other than
    the one it reports (one that reports `eip155:unknown` too). An account of a `Wallet` without policies asked for by
    namespace, by a registration key or by the chain id it reports is the chain package's own, unchanged.
  - **Breaking:** an EVM `sign` of a `Uint8Array` hands the account a plain `Uint8Array` of the kit's realm, copied
    from the argument's own elements: a Node `Buffer` arrives as a `Uint8Array`, a `Uint8Array` from another realm or
    a subclass as one of this realm. Before, the copy kept its class. An EVM account of your own that calls `Buffer`
    methods on the message must wrap it first (`Buffer.from(message)`); wallet-evm is not affected.
  
  Upgrade notes: https://docs.anywallet.tech/getting-started/upgrading/.

## 0.8.2

### Patch Changes

- 1a5b714: `applyPolicies`: an EVM `sign` of exactly 32 bytes (a 32-byte `Uint8Array`, or a `0x` + 64-hex string) is no longer
  a plain message. It is a blind hash signature — CoW Protocol's `ethsign` order scheme and other verifiers of
  eth_sign-wrapped digests turn it into an order or a transfer — so its intent is `kind: 'typedData'`,
  `message: false`, `blindHash: true`, with unknown destinations: an allowlist refuses it, and so does a blocklist
  without a `confirm` hook; `confirm` sees it with the new `blindHash` flag. Plain text messages are unchanged.
- Updated dependencies [6d6e801]
  - @anywalletkit/swap2-assets@0.3.0

## 0.8.1

### Patch Changes

- Updated dependencies [10e06dc]
  - @anywalletkit/swap2-assets@0.2.3

## 0.8.0

### Minor Changes

- 65c5db7: NEAR write intents now say when a transaction changes the account itself. `WriteIntent.accountChanges` (new type `NearAccountChange`) lists `add-key` (plus `full-access-key` when the key can do anything), `delete-key`, `deploy-contract`, `stake`, `create-account`, `delete-account`, `delegate` and `global-contract`, read off the actions of `sendTransaction`, `signTransaction` and `signBuilt`, in object and base64 borsh form. Before, such a transaction to the own account reached `confirm` looking like a transfer to self. With a key, code, stake, account-creation or global-contract change, `destinationUnknown` is now true: an allowlist refuses the write even when it names the own account, and a blocklist refuses it without a `confirm` hook. `delete-account` and `delegate` stay judged by the beneficiary and receivers they name. Confirm screens should show `accountChanges` prominently when it is present; plain transfers and token calls are unchanged.
- 1653687: Typed data signed for another network than the account's is now judged by that network's policies too. With `allowCrossChainTypedData: true`, an EIP-712 message whose `domain.chainId` is another chain (a Polygon Permit signed from an Ethereum account) used to be checked only against the account chain's allow/block lists and fee rules, so a spender blocklisted under `eip155:137` got signed. Now the domain chain's rules apply as well, a `domain.chainId` that is present but not a chain id is refused with `PolicyViolationError('chain')`, and `confirm` receives the new optional `WriteIntent.domainChain` (CAIP-2) so your confirmation UI can show which network the signature is valid on. `chain` is still the account's network. Nothing to change unless your `confirm` hook should display or check `domainChain`.

### Patch Changes

- 204217e: The kit and the wallets now read the same amount from a raw send. For `sendTransaction` / `signTransaction` on EVM, Bitcoin, Zcash, Solana, Tron and TON, the amount `confirm` sees comes from `value` (the field the wallet signs). An `amount` field next to `value` that says something else makes the amount unknown (`intent.amount` is undefined), and an `amount` alone is no longer shown as what the transaction pays. `transfer` still reads `amount`. On the wallet side, a value given as a string is signed only when it is at most 300 characters long and has no whitespace, because the policies read no longer string. Longer or padded strings now throw `UnsafeTransactionError` (`wallet-evm` for `value` and the `transfer` amount; `wallet-btc` / `wallet-zcash` with `code: 'malformed-spend'`). Apps that pass bigints, integers or plain decimal / `0x` strings need no change; trim strings before passing them.
- 2b4fff3: NEAR intents now include the account changes made by the actions inside a `SignedDelegate`. Before, a delegate carrying `AddKey(FullAccess)` showed only `accountChanges: ['delegate']` in object form (`sendTransaction` / `signBuilt`) and passed an allowlist that names the own account. Now it reports `['delegate', 'add-key', 'full-access-key']` with `destinationUnknown: true`, the same as a top-level `AddKey`. The base64 borsh reader also no longer stops at a delegate or global-contract action. It reads the delegate's receiver and actions, and any actions after it, so both forms report the same destinations and changes. One visible effect: a borsh transaction that relays a delegate whose only actions are transfers or token calls is now judged by its receivers (`destinationUnknown: false`), as the object form already was. Nothing to change in apps; a confirm screen that lists `accountChanges` now also shows changes made inside a delegated action.
- 91fe18a: A transaction is now one plain object everywhere it is signed. `wallet-evm` (`sendTransaction`, `signTransaction`, quotes and simulation), `wallet-btc` and `wallet-zcash` throw `UnsafeTransactionError` (BTC/Zcash: `code: 'malformed-spend'`) for a list or a class instance instead of reading its fields. In the kit's policies, a list that also carries named fields (`Object.assign([call], { to, value })`) has no known destination on any EVM chain (`destinationUnknown: true`, never a revoke or approval), and on Bitcoin, Zcash and other one-recipient chains any list does: an allowlist refuses it, a blocklist refuses it without a `confirm` hook. Plain lists of EVM calls for batching accounts and TON message lists are read as before. Nothing to change in apps that pass `{ to, value, data }` objects; an EVM list sent to a plain wallet-evm account (for example the approvals module with `batch: true`) now throws instead of being signed as a transaction other than the listed calls.
- 861ee3e: `wallet.history()` shows pending and failed journal intents only when the query asks about them. On the first page, intents with no matching row were added whatever `chains`, `addresses` or `since` said, and an expired pending intent of another account was marked failed by an unrelated query. An intent is now shown (and expired) only when it is at or after `since` and was signed by one of the queried accounts, or has a leg on a chain one of them is on (the destination of a cross-chain swap). EVM addresses match case-insensitively. Nothing to change in your app.
- Updated dependencies [0919427]
  - @anywalletkit/core@0.8.0
  - @anywalletkit/swap2-assets@0.2.2

## 0.7.2

### Patch Changes

- cbd7caa: The policies' snapshot reads a class prototype as it was at snapshot time (re-audit 2026-10-30, #4). A prototype with methods was kept live, so a field added to it during `confirm` (a `data` the policy never saw) or a replaced method reached the signer. The copy still has the prototype, so `instanceof` and methods work (TON `Cell` / `Address` checked), but it answers only with its own keys and the methods captured at snapshot time, and writes from a method land on the copy.

## 0.7.1

### Patch Changes

- a6dfa4c: `Wallet.getManager(chain)` guards the accounts it hands out for the chain it was asked for (scan 2026-10-30, F11). One guarded manager was cached per manager, so with a namespace registration `getManager('eip155:137')` after `getManager('eip155:1')` returned the chain-1 wrapper: a write meant for Polygon ran on Ethereum instead of being refused as a chain mismatch. There is now one guarded manager per requested chain; the same chain still returns the same object.
- 0c1e794: The policies' snapshot of a write reads what it inherits once, too (scan 2026-10-30, F15). The copy kept the caller's prototype, so a field the write inherited — `Object.create({ to })`, or an inherited getter — was still live: a prototype edited during `confirm`, or a getter answering differently on the signer's read, changed the signed transaction after it was judged. Now every inherited data value and accessor answer becomes an own value of the copy (methods stay on the prototype, so TON `Cell` / `Address`, `Buffer` and other class instances work as before), and a prototype that has no methods is not kept at all.
- 6c035e4: A Permit2 grant is read only through the schema that gets signed (scan 2026-10-30, F4). The policies took `details` whenever the message had one, so a `PermitTransferFrom` that signs `permitted` (a large amount) could show an undeclared `details` decoy (a tiny amount of another token) to `confirm`. Now the grant field is the one Permit2 uses for the primary type (`details: PermitDetails` / `PermitDetails[]` for allowance permits, `permitted: TokenPermissions` / `TokenPermissions[]` for transfer permits), its struct must declare `token` and `amount` with Permit2's types, and `spender`, `sigDeadline` / `deadline` and `expiration` count only when declared. Any other schema is the worst case: `unlimited`, no token or amount, and an undeclared spender is an unknown destination. `describeTypedData` in wallet-evm reads Permit2 the same way and flags an unreadable schema `approve-unlimited`. Canonical Permit2 payloads (Uniswap, 1inch, witness and batch forms) read exactly as before.
- c5118f8: `increaseApproval(address,uint256)` (0xd73dd623, the older StandardToken name of `increaseAllowance`) names its spender to the policies (scan 2026-10-30, F5). The spender was not a destination, so a blocklisted or non-allowlisted spender passed. A one-call `approve`, `increaseAllowance` or `increaseApproval` in `sendTransaction` / `signTransaction` is now an `approval` intent (`to` = spender, `token`, `amount`, `unlimited`); for the two increase calls `amount` is the increase, not the new total.
- 4de8649: The allow/block lists no longer fold the case of case-sensitive addresses (scan 2026-10-30, F7). Every namespace without its own rule was lowercased, so a Solana recipient whose spelling differs from an allowlisted key only in letter case — a different public key — passed the allowlist. Now EVM, NEAR, Aptos and Starknet addresses are lowercased, Tron and TON keep their canonical forms, a Bitcoin / Zcash bech32 address (one case, either one) is lowercased, and everything else — Solana, Bitcoin and Zcash base58, unknown namespaces — is compared exactly.

## 0.7.0

### Minor Changes

- 834c24d: A protocol module can no longer reach the private key. On a `Wallet` without `policies`, `getProtocol` handed the module the raw account, and `account.signer.key()` — private in TypeScript only — returned the 32-byte key, a copy of which outlived `dispose()`. Three layers now close it:
  
  - `kit`: a module always gets the restricted account. Without policies it is a wrapper with no rules: no limits, but the signer, internal helpers and the account's settings stay out of reach, as they did with `policies: {}`.
  - `core`: `LocalSigner` reads its key through a function of the module, not a method: nothing outside `@anywalletkit/core` can call it.
  - every chain account keeps its signer in a private field (`#signer`). The new `signerKind` field (`'seed' | 'key' | 'external'`) says what holds the key.
  
  **Breaking:** chain accounts (`WalletAccountEvm`, `WalletAccountSolana`, `WalletAccountTon`, `WalletAccountTron`, `WalletAccountBtc`, `WalletAccountNear`, `WalletAccountZcash`) no longer have a `signer` property, the app's own accounts included. Read `account.signerKind` instead of `account.signer.kind`; keep a reference to the `Signer` you injected if you need it.
  
  **Breaking:** a protocol module registered on a wallet without policies gets the policy wrapper instead of the raw account: it is a different object from `wallet.getAccount(chain)`, and writes through it are refused when they sign on another network than the module's chain.
  
  **Breaking:** `LocalSigner` has no `key()` method at runtime any more (it was private in TypeScript).
- a6994e3: Policies read typed data that moves value by itself. EIP-3009 `TransferWithAuthorization` / `ReceiveWithAuthorization` is a `send` to `to` (token = the verifying contract, amount = `value`); an ERC-2771 `ForwardRequest` and a `MetaTransaction` are judged by the call they make, read like a transaction (the contract and whom standard token calldata pays); a 1inch LOP `Order` (the Omniston EVM order) by its settlement contract and a `receiver` other than the maker. Any other typed data stays `kind: 'typedData'` but now has `destinationUnknown: true` and `message: false`. A new `WriteIntent.verifyingContract` carries the domain's verifying contract, and a blocklist refuses it. Before, all of these were `message: true` with no destinations, so the allow/block lists never looked at them: a TransferWithAuthorization to an address the allowlist refused came back signed.
  
  **Breaking:** under an allowlist, typed data the policies cannot read is refused, and so is any under a blocklist with no `confirm` hook (with `confirm`, the hook sees `destinationUnknown: true`). EIP-3009, ForwardRequest, MetaTransaction and LOP Order signatures need their destinations on the allowlist. Typed data whose verifying contract is blocklisted is refused, Permit / Permit2 included. `WriteIntent.message` is now `false` for every `signTypedData`.

### Patch Changes

- Updated dependencies [834c24d]
  - @anywalletkit/core@0.7.0
  - @anywalletkit/swap2-assets@0.2.2

## 0.6.0

### Minor Changes

- 4df03a5: Behind the policy wrapper, a method whose name starts with `sign`, `send`, `approve`, `revoke` or `transfer` but is not one of `GUARDED_WRITES` is now refused with `PolicyViolationError` (`policy: 'method'`), with or without a fee cap. Before, it was confirmed and called: the rules judged an intent read off its first argument, which for a chain package's internal helper (BTC `signPlan` pays its second argument) is not what gets signed. `PolicyViolationError.policy` gains the value `'method'`. NEAR's `transferActions`, which signs nothing, is listed in `UNGUARDED_WRITES`.
- 1b249be: TON jetton `transfer()` is judged on everything that receives TON, not only `recipient`: the jetton master (`token`, it names the contract that receives `attachedValue`) and a `responseDestination` other than the wallet itself are destinations, and a forward or custom payload cell makes the write `destinationUnknown`. Under a TON allowlist the jetton master must now be listed. `WriteIntent` gains `attachedValue` and `forwardTonAmount` for confirm screens.

### Patch Changes

- ef0aae1: EVM transaction `data` must be bytes or `0x`-prefixed hex of whole bytes; anything else (`'1x…'`, no prefix, `0X`, an odd length, non-hex) is refused with `UnsafeTransactionError` before simulation, description and signing, and every `accessList` storage key must be 32 bytes of `0x`-hex. viem's `hexToBytes` drops any two leading characters and pads odd lengths, so such data was signed as different calldata than the policies and `describeTransaction` read. New export `canonicalData`. In the kit, non-canonical calldata makes the write `destinationUnknown`.
- 60c1999: EIP-712: `signTypedData` refuses a uintN / intN field (nested structs and arrays included) that is not a bigint, a safe integer, or a decimal / `0x`-hex string; viem would have passed `' 115…'`, `'0X…'` or `'0b…'` through `BigInt()` and signed the maximum. `describeTypedData` reads amounts the way the signer does and shows a present but unreadable permit amount as unlimited, never as 0; `PermitBatchWitnessTransferFrom` is recognised as Permit2. A transaction `chainId` string must be decimal or `0x`-hex within 2^53 in wallet-evm (`chainIdNumber`), and the kit refuses a present but unreadable `chainId` (`PolicyViolationError`, `policy: 'chain'`) instead of treating it as absent.
- e6d0d39: `approve({ amount: 0 })` is a revoke only on an ERC-20. wallet-evm's `approve` refuses a token that reports ERC-721 through ERC-165 (`0x80ac58cd`) or has no `decimals()` (`UnsafeTransactionError`), since on an NFT approve(spender, n) approves token #n. The kit classifies `approve({ amount: 0 })` as `kind: 'revoke'` only when the token is in the swap2-assets catalog or the account's `getTokenInfo` reads it as `erc20`; otherwise it is an approval of the spender and the allowlist and blocklist apply.
- b8a91d6: Solana: `decodeStakeInstruction` no longer guesses an `AuthorizeChecked`, `AuthorizeCheckedWithSeed` or `InitializeChecked` layout when the account that decides it (the Clock or Rent sysvar slot) is unresolved, e.g. loaded from an address lookup table: the new authority (or staker / withdrawer) is left undefined, so the stake guard refuses (`sets-authority`) instead of reading the wallet's own slot as the new authority; the kit marks such an instruction `destinationUnknown`. Zcash: `decodeAddress` refuses an address carrying whitespace or an invisible character (U+FEFF, NBSP…) instead of trimming it, and the kit compares Zcash addresses exactly (base58 is case-sensitive) and marks a recipient that is not plain base58 `destinationUnknown`.
- 9684dab: Availability: a token's `name()` / `symbol()` answer is read only as far as a 128-character string needs (the offset and length words, then 4 bytes per character, cut back to a UTF-8 boundary), and trailing NULs are cut by a linear walk; a megabyte of NULs before one other byte no longer freezes `getTokenInfo`. EIP-712 primary-type inference uses a set, and typed data declaring more than 256 types or 4096 fields is refused before it is walked, in wallet-evm (`inferPrimaryType`, `typedDataHash`; new exports `assertTypedDataSize`, `MAX_TYPED_DATA_TYPES`, `MAX_TYPED_DATA_FIELDS`) and in the kit's `resolvePrimaryType`.
- 9419c27: The TON body reader no longer guesses at layouts it does not model: a BoC with more than one root, or with a cell that stores its hashes (`with_hashes`) or has a level mask, is `destinationUnknown`, and so is a non-string `body` without the methods of a real `Cell` (`toBoc`, `hash`, `refs`). A with_hashes BoC let a dApp hide a jetton transfer behind a zero hash area that this reader took for an empty comment.
- 9df17da: TON addresses are paid only in a strict form: raw `wc:hex` (64 hex digits) or a friendly address with a valid checksum. wallet-ton refuses anything else with `UnsafeTransactionError` code `address`; @ton/core alone also accepted `'+0:…'`, `' 0:…'`, `'0.0:…'` and `'0:…:x'` as `0:…`. In the kit, a TON destination in any other spelling makes the write `destinationUnknown`, so a blocklist cannot be dodged with one.
- cff44a8: NEAR: a base64 borsh transaction is signed only when it re-encodes to the exact bytes given (`UnsafeTransactionError` code `non-canonical`). Borsh strings decode strictly (invalid UTF-8 throws, a leading U+FEFF is kept instead of dropped), an Option tag other than 0/1 and an unknown global-contract mode byte are refused, and every method name a transaction carries must be ASCII letters, digits and `_` (code `invalid-method`; access-key method lists and delegated actions included), every account id it names valid (code `invalid-account`). In the kit, a NEAR function call whose method name is not plain ASCII makes the write `destinationUnknown`. A BOM in front of `ft_transfer` read as an unknown method to the policies and was signed as a clean `ft_transfer` to the attacker.
- 7900e03: NEAR object transactions are validated before they are built or signed, `signBuilt` included (`UnsafeTransactionError` code `malformed-action` / `invalid-method`): every action object has exactly one known key, a function call's `methodName` is a string of the method grammar, `args` are bytes, a string or a plain object (not an array or a class instance), and `gas` / `deposit` are bigints. The borsh encoder refuses the same shapes. In the kit, an action object with more than one key, a non-string `methodName`, and `ft_transfer` / `nft_transfer` / `storage_deposit` args that are not one plain JSON object make the write `destinationUnknown`. New exports `assertWellFormed`, `isPlainObject`.
- dc2cf8d: Tron contract calls are judged by the calldata the node signs: the first 4 bytes of keccak256 of the `functionSelector` text, then one word per parameter as wallet-tron encodes it. Recipients and spenders are decoded from those words with the EVM table, so a signature text that collides with `transfer(address,uint256)` (e.g. `join_tg_invmru_haha_fd06787(address,bool)`) is read as the transfer it is. A call whose parameters do not match the signature, or would not encode one strict word each, is `destinationUnknown`. `@noble/hashes` is now a dependency of the kit.
- a72efa7: Tron `signRaw` runs what `prepare()` runs for the wallet's own builds. With a provider, the reference block must be a block of the configured network (`/wallet/getnowblock` + `/wallet/getblockbynum`, code `ref-block-mismatch`), also for node builds and prebuilt `sendTransaction` input; offline, a non-mainnet account refuses to sign unless the new config `allowOfflineTestnetSigning` is set (code `offline-network`). Under a fee cap, the bytes are priced (fee_limit + bandwidth, memo and activation fees) and refused above the cap, a contract call without `fee_limit` is refused, and so is any transaction without a provider to price it. `raw_data.data` above 512 bytes is refused (code `memo`). For contract types without a schema, a JSON copy that names a payment field (`to_address`, `amount`, `contract_address`…) is `raw-mismatch`. In the kit, the `signRaw` intent's `to`, `amount` and `token` are read off `raw_data_hex` (TransferContract, TRC-10, TRC-20 calls), never the JSON copy.

## 0.5.1

### Patch Changes

- eb14cb5: npm metadata: every package has a description and the `anywalletkit` keyword. The LI.FI, NEAR Intents, Omniston and THORChain packages had an empty description, so npm showed the README badge markdown in its place, and 24 packages were missing from a `keywords:anywalletkit` search. `pnpm pack:check` now refuses a package without either.
- Updated dependencies [eb14cb5]
  - @anywalletkit/core@0.6.1
  - @anywalletkit/swap2-assets@0.2.2

## 0.5.0

### Minor Changes

- d82e140: Approval intents report what a signature really grants. Permit2 `PermitBatch` / `PermitBatchTransferFrom` list every token in the new `intent.approvals` (and are `unlimited` when any entry is); amounts are read with the signer's BigInt() rules, so `' 0x…'`, `'0X…'` and `'0b…'` spellings count; an amount the policies cannot read is reported as unlimited. Unlimited is now one SDK-wide threshold, type(uint128).max and above: core exports `UNLIMITED_ALLOWANCE` and `isUnlimitedAllowance`.
- d82e140: The policies now see who a write really pays, not only the contract it calls. Recipients and spenders inside standard token calls are destinations: ERC-20 / 721 / 1155 transfers, approve, increaseAllowance, setApprovalForAll, Permit2 approve, an on-chain EIP-2612 permit, ERC-677 transferAndCall; TRC-20 calls (by `parameters` and inside `raw_data_hex`); NEAR `ft_transfer(_call)`, `nft_transfer(_call)`, `storage_deposit` for another account and `deleteAccount` (object and base64 borsh); TON jetton / NFT transfers and burns (destination and excess receiver, from a Cell or `bodyBoc`); SPL transfers, whose recipient is the token account's owner. An allowlist must hold the contract and the recipient. The intent of a single token transfer names its token and amount. wallet-solana gains `getTokenAccountOwner(address)`, which the policies use to read SPL recipients only when a list or `confirm` applies; an owner they cannot read makes the write `destinationUnknown`.
- d82e140: `policies.maxFee` now reaches Tron's `signRaw` (second argument), an account's `revokeDelegation` (its only argument) and swap2's `sendSerializedTransaction` hook (third argument) as `{ maxFee }`, and the hook / approvals types say so. Under a fee cap, a write that pays a fee but cannot take one (NEAR `signBuilt`, Solana `signCompiled` / `signTransactionMessage`, name-guarded helpers) is refused instead of signed unchecked; off-chain signatures (messages, typed data, permits) are not affected. The conformance mock records the hook's options.
- d82e140: Solana Stake-program instructions are judged by whom they pay or empower, not by the program id: Withdraw names its recipient, Authorize* the new authority, Initialize* the staker, withdrawer and any custodian, SetLockup* the custodian, DelegateStake the vote account, Split / MoveStake / MoveLamports the destination account and Merge the account merged into. Allowlisting `Stake11111111111111111111111111111111111111` no longer lets a Withdraw or Authorize to a foreign address through: allowlist the wallet, the stake accounts and the vote accounts instead.
- d82e140: `transfer` intents now name `recipient`, the only field every chain package pays, instead of `to ?? recipient`. A call that also passes a different `to` is reported with `destinationUnknown: true`, so an allowlist refuses it and a blocklist without a `confirm` hook refuses it.

### Patch Changes

- eec3745: Activity descriptions take the app's own token list: `GenericDescribeOptions.tokens(chain, token)` returns `{ symbol, decimals }` for tokens outside the swap2-assets catalog (custom tokens from `@anywalletkit/tokens`). An approval of such a token used to read "Approved 0x1234…", and `approve(spender, 0)` on it was not recognised as a revoke.
- eec3745: `history()` pagination no longer skips or repeats rows. The merge sorted equal timestamps by chain and hash instead of each source's own order and counted a page as consumed up to the furthest row shown, so with same-second transactions a row was skipped for good or shown twice; a transaction landing at the head between two calls repeated a row; and a transfer between two own addresses on one chain showed twice when it sat on different pages of the two histories. The pages are now merged k-way, each in its source's order (only a prefix of a page is ever consumed), the cursor remembers the last row each page gave (`l`, older cursors still work), and a transaction sent from another own address the feed reads is shown from that address's history only.
- eec3745: A multi-leg intent settles once per `history()` call, the same way every time: any failed leg → failed, else any confirmed leg → confirmed. Each leg used to settle the journal on its own from the status read at the start of the call, so with one leg confirmed and another failed the journal flipped between the two on every call.
- d82e140: Policy-guarded writes now judge and sign one deep copy of their arguments, taken before any check, and `confirm` gets its own copy. A getter that answers differently later, a `confirm` hook that edits `intent.raw`, or code that edits the caller's object during an await can no longer change what is signed after it was checked. The account receives a copy, not the caller's object.
- 398129f: Node 20 is no longer supported: `engines.node` is now `>=22`. Node 20 reached end of life in April 2026 and gets no security fixes, including the October 2026 release (Brotli decoder, `dns.resolve`, TLS hostname checks; fixed in 22.23.4, 24.22.1 and 26.12.1). CI tests on Node 22 and 24 and refuses to run on an unpatched Node.
- Updated dependencies [f743c06]
- Updated dependencies [f743c06]
- Updated dependencies [d82e140]
- Updated dependencies [f743c06]
- Updated dependencies [398129f]
  - @anywalletkit/core@0.6.0
  - @anywalletkit/swap2-assets@0.2.1

## 0.4.2

### Patch Changes

- 8286c28: The policies read a transaction's destination from the field the chain package builds it from: Tron is prebuilt only with a `txID` and a contract call only with a `functionSelector` (otherwise a TRX send to `to`); Solana follows wallet-solana's order (wire, compiled `messageBytes` + `signatures`, `{ to, value }`, `instructions`); EVM is `to` only, so a transaction without `to` (a deployment) has an unknown destination. A shape that fits two readings is unknown, so an allowlisted field riding next to a drainer no longer passes the allowlist.
- f08b92f: No signing path around the policies: the policy wrapper hides the account's `signer`, wraps accounts its methods return (NEAR's `withAccountId`) with the same policies, and `wallet.getManager(chain)` now hands out guarded accounts (`getAccount`, `getAccountByPath`, `getNamedAccount`) and hides the manager's seed and signer accessors. The internal helpers that sign in wallet-btc, wallet-zcash and wallet-ton are named `sign*` (`signSpend`, `signPlan`, `signMessages`), so the kit guards them like every other signing method.
- cd8ee9a: Policy keys match their network in any spelling: rules under `solana:mainnet`, `tron:728126428` / `tron:mainnet`, `bitcoin:mainnet` or `eip155:0x1` now apply to accounts that report `solana:5eykt…`, `tron:0x2b6653dc`, `bip122:…`, `eip155:1` (they were silently skipped), and the `bitcoin` namespace covers `bip122`.
- c0f6103: Policy wrappers close the reflective ways around them: the signer is hidden from property descriptors and key listings, writes to a guarded account (methods, settings) are refused, `_config` reads as a frozen copy, and `getManager` exposes only `getAccount`, `getAccountByPath`, `getNamedAccount`, `getReadOnlyAccount`, `getFeeRates` and `basePath`. Under a `maxFee` rule, a `sign*` / `send*` method the policies cannot quote (a chain package's internal helper) is refused. TON and NEAR destinations come only from the field the package builds from (`to`, `receiverId`).
- a354990: TON and NEAR `sign()` refuse a 32-byte message with `MessageIsTransactionError`: both chains sign transactions over a 32-byte digest (the V5R1 signing-cell hash, sha256(borsh(tx))), so a "message" of those bytes was a valid transaction signature the policies treated as harmless. TON accounts gain `signTonProof` and `signTonConnectData`, which build the TON Connect digests from the request and their own address; the kit treats both as message signatures. extension-kit's `tonProofMessage` / `tonSignDataMessage` are documented as verification helpers.
- Updated dependencies [6dde4e4]
- Updated dependencies [b08c01a]
- Updated dependencies [a354990]
- Updated dependencies [0d0e46e]
  - @anywalletkit/swap2-assets@0.2.0
  - @anywalletkit/core@0.5.0

## 0.4.1

### Patch Changes

- 8aa911d: History no longer calls a raw `approve(spender, 0)` a revoke when it may be an NFT approval. On an ERC-20 it resets the allowance, on an ERC-721 it APPROVES `spender` for token #0; the policies already read it as an approval, while history wrote "Revoked …", so a user could believe an NFT approval was withdrawn when one was granted. The kit's generic description reads it as a `revoke` only on a known ERC-20 (a transfer marked `erc20`, or the swap2-assets catalog: USDT, USDC…), otherwise as an `approve` of the spender; `approve(0x0, id)` now reads as a `revoke` (it clears an NFT approval). `describeApprovalActivity` returns a `revoke` on a token `tokens` lists with `decimals` above 0 (or a transfer marks `erc20`), an `approve` on a known NFT, and null otherwise so the kit's catalog decides; pass `tokens` with `decimals` to keep the module's labels on ERC-20 revokes. Audit 2026-10-25 (post-release), M5.
- 8aa911d: `policies.maxFee` reaches `approve` (EVM) and `sendSerialized` (Solana) too. It reached only `sendTransaction`, `signTransaction` and `transfer`; an approval or a provider-built Solana transaction paid whatever fee it carried. The kit now hands those two the tightest cap as `WriteOptions.maxFee` (second argument of `approve`, third of `sendSerialized`; a tighter caller cap stays), and the accounts hold it on what they sign: wallet-evm's `approve(options, writeOptions?)` passes it to each transaction it sends (the USDT reset too), wallet-solana's `sendSerialized(base64, guard, options?)` checks the proven fee against the tighter of `transactionMaxFee` and `options.maxFee`. The kit README now lists which writes the cap covers, and no longer calls raw `approve(spender, 0)` a revoke. Audit 2026-10-25 (post-release), L2.
- Updated dependencies [8aa911d]
  - @anywalletkit/core@0.4.1
  - @anywalletkit/swap2-assets@0.1.5

## 0.4.0

### Minor Changes

- 80d6451: A write whose account signs on another network than the one it was asked for is refused before any rule, `confirm` or signature (`PolicyViolationError`, `policy: 'chain'`). With one `eip155` namespace registration whose RPC is on Ethereum, `getAccount('eip155:8453')` handed out the Ethereum account and `confirm` showed Base while the signature was for Ethereum; applying both networks' rules did not prevent it. `applyPolicies` now settles the network first — the account's own (asking `getChainId()` while it still reports `eip155:unknown`) and the `chainId` an EVM transaction carries — and compares; the rules of every network in play apply. Off-chain signatures need no RPC call: messages, and typed data, whose domain `chainId` stays the chain package's to judge (wallet-evm's `allowCrossChainTypedData`); an account with no provider at all (offline signing) is judged by the asked-for chain as before, while a provider that fails fails the write. `Wallet.getAccount` hands out such an account for reads (history and activity across one `eip155` registration keep working) but refuses its writes, with or without policies; it returns the same object for the same account and chain on every call. Short and genesis spellings of one network match (`solana:mainnet` = `solana:5eykt…`, `tron:728126428` = `tron:0x2b6653dc`); the new `sameChain()` is exported. Audit 2026-10-25, #7.
- 80d6451: `policies.maxFee` now holds for the transaction that is signed, not only for the quote. The kit compared the cap with `quoteSendTransaction` (an EVM estimate of 21 000 gas) while the account signed its own gas limit with headroom (25 200 gas), so a 22 000 000 wei cap let a 25 200 000 wei transaction through. New `WriteOptions { maxFee }` in core is an optional second argument of `sendTransaction`, `signTransaction` and `transfer`; every chain package checks the tighter of it and its configured `transactionMaxFee` / `transferMaxFee` on what it signs (`feeLimit()` helper), and the kit passes the tightest matching policy cap through it after the quote check. A write whose quote fits but whose signed worst case does not is now refused by the account after `confirm`, with the chain package's own error (EVM: `Error('Exceeded maximum fee cost…')`), not `PolicyViolationError`. Audit 2026-10-25, #4.
- 80d6451: Raw `approve(spender, 0)` calldata is no longer a revoke to the policy engine. On an ERC-20 it zeroes an allowance, on an ERC-721 it approves `spender` for token #0, and the calldata cannot tell them apart: read as a revoke, it skipped the spender's blocklist entry and the allowlist, so a blocklisted drainer could be granted an NFT through `sendTransaction`. It is now `kind: 'approval'` with the spender as a destination. Any single raw `approve` / `setApprovalForAll(…, true)` call is an approval (amount and `unlimited` read off the calldata; the contract called is checked too), and in a batch their spenders join the destinations. If you use an allowlist, it must now also hold the spenders of raw approve calldata (e.g. Permit2 or a router's approval address), and a swap engine's `approve(spender, 0)` cleanup reaches `confirm` as `kind: 'approval'` with amount 0. Unambiguous revokes are unchanged: `approve({amount: 0})`, `approve(0x0, tokenId)`, `setApprovalForAll(operator, false)`, Permit2 `lockdown`, `revokeDelegation()`. `ApprovalsProtocolEvm.revokeAll` with `batch: true` now revokes ERC-20 through the account's `approve` when it has one, so a blocklisted spender can still be revoked. Audit 2026-10-25, #5.

### Patch Changes

- bf2c90f: Security fixes from the 2026-10-25 audit.
  
  - **kit: policies keyed by namespace apply.** `maxFee` / `allowlist` / `blocklist` rules under a namespace key (`eip155`) were documented to cover every chain of the family and were ignored for `eip155:1`. Rules are now looked up by namespace and by exact id, for the asked-for chain and the account's own: every matching fee cap is checked, a destination must be on every matching allowlist, any matching blocklist refuses. An account whose chain id stays unknown gets its namespace rules; an exact-id rule of its family refuses the write (`policy: 'chain'`), and rules of other families no longer refuse it.
  - **keyring: `removeSource` cannot lose a key.** It deleted the secret before saving the metadata, so a failed save left a source without its secret. The metadata now goes first, with the id in the new `KeyringState.pendingSecretDeletes`; the secret is deleted after, and a failed or interrupted delete is finished by `Keyring.load`. An id still pending cannot be adopted. `SecretStorage.delete` must be idempotent.
  - **keyring: parallel imports.** The duplicate check and the secret write ran outside the serialized state change, so two imports of one phrase at once could both land. They now run inside it; the second import fails with `duplicate`, and a secret written before a failed save is removed again.
- 07db4c1: Audit 2026-10-25, findings 16 and 17.
  
  - **Number() on bigints.** A real ESLint now runs on every package (`pnpm lint`, in CI): typescript-eslint's `no-floating-promises`, `await-thenable`, `no-misused-promises`, and a local `no-number-bigint` rule (`Number(x)` of a bigint is lossy above 2^53 and garbage on Hermes above 2^63). Its 92 findings are fixed: values that come from outside are range-checked as bigints before they become numbers (a typed-data or transaction `chainId`, token `decimals` in tx-preview, ABI string lengths, protobuf field numbers in Tron, an RPC nonce in extension-kit, the Permit2 lockdown count in kit's policies, Mellow's asset count); sort comparators compare bigints exactly; panic codes print the bigint; display values go through `bigintToNumber`. A `chainId` that is not a safe integer is now refused by wallet-evm before signing (`UnsafeTransactionError`), and `describeTransaction` reports it as a chain mismatch.
  - **engines.** Every package declares `"engines": { "node": ">=20" }`.
  - **Peers.** `expo-modules-core` in `backup-cloud` and `secure-storage-react-native` is `^58.0.0` (Expo SDK 58, the version the native modules are tested on) instead of `*`.
- 80d6451: Seed bytes passed as a Node `Buffer` (or any view into a larger buffer) are now copied, not aliased. `Wallet`, `WalletManager` and `LocalSigner.fromSeed` took the copy with `.slice()`, which on a `Buffer` is a view sharing the caller's memory: zeroizing the input after construction changed every key derived later, and `dispose()` wiped the caller's bytes. New `copyBytes()` in core makes the independent copy; `sealBackup` copies byte secrets the same way and zeroizes its copy.
- Updated dependencies [07db4c1]
- Updated dependencies [80d6451]
- Updated dependencies [a9a5e0a]
- Updated dependencies [80d6451]
- Updated dependencies [80d6451]
  - @anywalletkit/core@0.4.0
  - @anywalletkit/swap2-assets@0.1.5

## 0.3.2

### Patch Changes

- 2975c93: README: an npm badge and an Install section (npm / pnpm / yarn, the peers to add, a link to the package on npm and to the release workflow that publishes it with provenance).
- Updated dependencies [2975c93]
  - @anywalletkit/core@0.3.2
  - @anywalletkit/swap2-assets@0.1.4

## 0.3.1

### Patch Changes

- 65c3bca: First release through npm trusted publishing: published from the release workflow over GitHub OIDC, with no npm token anywhere. No code change in this package beyond what its other changesets list.
- Updated dependencies [65c3bca]
  - @anywalletkit/core@0.3.1
  - @anywalletkit/swap2-assets@0.1.3

## 0.3.0

### Minor Changes

- 5cad90b: The allow/block lists check every destination a write goes to, read per chain shape (scan F16/F17). `WriteIntent` gains `destinations` (each EVM call's `to`; the NEAR `receiverId`, also of a base64 borsh transaction; the Tron recipient / contract / resource receiver decoded from `raw_data_hex` — never the optional JSON copy —, a Tron `contractAddress`; every TON message; the recipients and programs of decoded Solana instructions; approvals: the spender; revokes: the contracts called) and `destinationUnknown` (part of the write could not be read). Addresses are compared in one canonical form per chain, both sides: EVM lowercase, Tron 41-hex (base58 and hex entries match), TON raw `wc:hex` (friendly and raw forms match). An unknown destination is refused only when the chain has a blocklist and no `confirm` hook is set; otherwise `confirm` sees `destinationUnknown`. An allowlist needs every destination listed. `intent.to` is unchanged.
- 9b9492a: Revokes are `kind: 'revoke'` and are never stopped by the allowlist or the spender's blocklist entry: an `approve` / `signPermit` / EIP-2612 Permit of 0, raw revoke calldata (`approve(spender, 0)`, `approve(0x0, tokenId)`, `setApprovalForAll(…, false)`, Permit2 `lockdown`, or a batch of only these) and `revokeDelegation()`. Before, revoking a blocklisted drainer's allowance was refused, and with an allowlist only allowlisted spenders could be revoked. The blocklist still applies to the contract a revoke calls; the fee cap and `confirm` apply. `WriteIntent` gains `revokes`.
- 4b6d97f: No secret is an object property anywhere. `Wallet` no longer keeps the seed phrase string: it turns the phrase into the 64-byte seed in the constructor, hands each chain manager a copy, and `dispose()` zeroizes it and refuses later calls; `new Wallet(seedBytes)` and managers built from seed bytes are accepted (copied). `LocalSigner` keys and seeds and `WalletManager` seeds live in module WeakMaps, so `console.log`, `JSON.stringify`, `util.inspect` and crash reporters see only public fields; `LocalSigner.toJSON()` is the public view. Accounts get leaf signers (`LocalSigner.leafFromSeed`, `deriveLeaf`) that hold only their own key, never a copy of the master seed. Before: `JSON.stringify(account)` contained the private key and the master seed, and `console.log(wallet)` printed the phrase. The conformance chain suite now walks every property reachable from a manager and an account and fails if a key, the seed or the phrase is found. Manager constructors take `string | Uint8Array | Signer`.

### Patch Changes

- 5d7976e: Security audit 2026-10-13 fixes that had stayed on a side branch: Solana provider-tx guard refuses System Assign/Allocate, Token Batch and undecodable core instructions and checks ownership/authority in the post-state (F1, F2); tx-preview flags native value to unlabeled contracts and unverified token symbols (F5); approvals gets a strict `isRevokeCalldata` and a new `isRevokeTransaction` (F8); kit `applyPolicies` resolves or refuses an unknown EVM chain (F4); NEAR caps token storage deposits (F12); TON checks the jetton wallet's owner and master (F13); EVM signing detects the chain before the mismatch check and strips EIP-712 array types linearly (F16, F17); near-intents strips control characters from logs (F18).
- 2bf5ebc: Two backtracking regexes on dApp / provider input are gone:
  
  - **EIP-712 primary-type inference:** the field type is cut at the first `[`, linear and identical to wallet-evm's signer.
  - **base64 decoding of serialized Solana / NEAR transactions:** padding is stripped with a linear walk, and input above 8 MiB is not decoded.
  
  Measured on the old code: 24 s and 111 s for one hostile request, during which the wallet was frozen before any prompt.
- 6c43eaf: Policies classify a raw `sendTransaction`/`signTransaction` as a revoke only on `eip155` chains, and only for plain EVM calls.
  
  The fixed bypass: a Tron, NEAR or Solana write carrying EVM-looking `to`/`data` (a zero-amount approve) was treated as a harmless revoke. That skipped the allowlist, checked the blocklist only against the fake `to`, and told `confirm` it was a revoke, while the chain package signed the real `raw_data_hex` / `actions` / `instructions`.
- a978ccf: EIP-712 policies judge exactly what gets signed (scan F5/F13). The primary type is resolved as wallet-evm's signer resolves it — the explicit `primaryType`, else the unique type no other type references (new export `resolvePrimaryType`; ambiguous typed data throws, as the signer does) — instead of the first key of `types`, and when the caller omitted it the wrapped `signTypedData` forwards the same object with that `primaryType` made explicit (same EIP-712 hash). An EIP-2612 / DAI `Permit` is classified from fields declared in `types[primaryType]` only: a revoke needs a declared `value` (uint256) of 0 or a declared `allowed` (bool) of false, and undeclared message keys are ignored, so an unlimited permit can no longer pass as a revoke.
- e4083a3: npm metadata for the first public release: repository (with the package directory), homepage, bugs and publishConfig { access: public, provenance: true }; LICENSE inside every package; READMEs for core, conformance, protocol-swap2-core, swap2-assets and tx-preview-evm; descriptions for protocol-swap2-core and swap2-assets.
- Updated dependencies [4b6d97f]
- Updated dependencies [e4083a3]
  - @anywalletkit/core@0.3.0
  - @anywalletkit/swap2-assets@0.1.2

## 0.2.0

### Minor Changes

- 32ea93a: Policies guard every write surface of an account, not only `sendTransaction` / `transfer`: `signTransaction` (fee cap, lists, confirm — a module that signs and broadcasts on its own cannot skip them), `sign` (message signatures: confirm only), and the chain-specific `sendSerialized` / `signCompiled` / `signTransactionMessage` where an account has them. `WriteIntent.method` is the new `WriteMethod` union and carries `message`.
- 99555a7: Policies guard every signing surface, not a fixed list: `signTypedData`, `signPermit`, `approve`, Tron `signRaw`, NEAR `signNep413` / `signBuilt` join the known writes, and any account method named `sign*` / `send*` / `approve*` / `revoke*` / `transfer*` is guarded unless listed in `UNGUARDED_WRITES`. Approvals (`approve`, `signPermit`, EIP-2612 and Permit2 typed data) are checked against the spender — a blocklisted or non-allowlisted spender is refused — and `confirm` receives `kind: 'approval'` with `unlimited` and `deadline`. Other typed data is `kind: 'typedData'` (confirm only). `WriteIntent` gains `kind`; `isGuardedWrite` is exported.

### Patch Changes

- 0d5d074: `buildFeed` matches intent legs to chain rows through the chain alias table: an intent journaled under the catalog id (`bitcoin:mainnet`) now owns the row a source names by genesis hash (`bip122:…`), instead of leaving a bare "send" next to a pending intent; a row already on the page still inherits its intent.
- Updated dependencies [bd4ea91]
- Updated dependencies [386615c]
- Updated dependencies [82464d8]
- Updated dependencies [7004ecf]
- Updated dependencies [e0edbf6]
  - @anywalletkit/core@0.2.0
  - @anywalletkit/swap2-assets@0.1.1

## 0.1.0

### Minor Changes

- First versioned release of the SDK: every package leaves 0.0.1 / its earlier 0.1.x. From here on versions move only through changesets, and every vendored build carries the commit it was built from (`anywalletkit` field in package.json, `manifest.json` next to the tarballs).

### Patch Changes

- Updated dependencies
  - @anywalletkit/core@0.1.0
  - @anywalletkit/swap2-assets@0.1.0
