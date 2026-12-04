# @anywalletkit/wallet-evm

[![npm](https://img.shields.io/npm/v/@anywalletkit/wallet-evm?label=npm)](https://www.npmjs.com/package/@anywalletkit/wallet-evm)

EVM accounts for Any Wallet Kit, derived at `m/44'/60'/0'/0/i` — the same
path as MetaMask and ethers, pinned by golden vectors in `@anywalletkit/conformance`.

## Install

```sh
npm install @anywalletkit/wallet-evm
# or: pnpm add @anywalletkit/wallet-evm  ·  yarn add @anywalletkit/wallet-evm
```

On npm: [@anywalletkit/wallet-evm](https://www.npmjs.com/package/@anywalletkit/wallet-evm), published from the [release workflow](https://github.com/ultratestbro/anywalletkit/blob/main/RELEASING.md) with provenance.

```ts
import WalletManagerEvm from '@anywalletkit/wallet-evm'

const wallet = new WalletManagerEvm(seedPhrase, { provider: ['https://rpc-a', 'https://rpc-b'] })
const account = await wallet.getAccount(0)
await account.transfer({ recipient: '0x…', amount: 10n ** 15n })                  // ETH
await account.transfer({ token: USDT, recipient: '0x…', amount: 1_000_000n })      // ERC-20
await account.approve({ token: USDT, spender: ROUTER, amount: 1_000_000n })
const sig = await account.signTypedData({ domain, types, message })               // EIP-712
wallet.dispose()                                                                  // zeroizes seed + keys
```

Offline signing: omit `provider`, pass `chainId` (or put it on the tx) and call
`signTransaction` with every field set — nothing touches the network.

## Token info

`getTokenInfo(address)` reads an ERC-20 from its contract: `{ address, standard: 'erc20', decimals,
symbol, name, totalSupply, flags }`. `bytes32` symbols (MKR) are decoded; text that is not UTF-8 is
`''`. `flags` holds `upgradeable` when the address is an EIP-1967 / EIP-1822 / beacon / ZeppelinOS
proxy. No code, an EIP-7702-delegated account or no `decimals()` (an NFT, a plain contract) throws
`NotATokenError`; RPC failures are thrown as they are. `@anywalletkit/tokens` builds the "add a
token" flow on it.

## Safety layer

Every send goes through, in order: static refusals → simulation → fee cap → sign → broadcast.

- **What you sign.** `describeTransaction(tx, {chainId})` and `describeTypedData(typed, {chainId, account, knownSpenders})`
  are pure, offline decoders for a confirmation screen: kind (`native-transfer`, `erc20-transfer`,
  `erc20-approve`, `contract-call`, `eip7702-delegation`, …; `permit`, `permit2`, `seaport`, `safe-tx`, `generic`),
  decoded fields (a Permit2 grant's spender, tokens, amounts and deadline; a Seaport order's offer and
  consideration with recipients; a Safe transaction's to / value / data / operation), and warnings
  (`approve-unlimited`, `to-zero-address`, `chain-mismatch`, `deadline-passed`, `owner-mismatch`,
  `legacy-fee-fields`, `spender-unknown`, `consideration-foreign`, `safe-delegatecall`). A `generic`
  payload is one the decoder cannot read: show it as "may authorise actions by the verifying contract",
  never as harmless. `spender-unknown` is on every permit and Permit2 grant whose spender is not in your
  `knownSpenders`, with one built-in exception: a Permit2 grant to a Uniswap Universal Router of the chain
  it is signed for (`UNISWAP_UNIVERSAL_ROUTERS`, pinned per chain from Uniswap's deployment files and
  checked on-chain; `permit2KnownSpender(chainId, spender)` is the lookup) carries the label
  "Uniswap Universal Router" instead. No other protocol is on that list.
- **Hard refusals** before any signature: a tx or typed-data domain for another chain throws
  `ChainMismatchError` (override typed data with `allowCrossChainTypedData`); value to the zero
  address throws `UnsafeTransactionError` (override with `allowBurn`).
- **Simulation.** `simulateTransaction(tx)` runs `eth_call` + gas estimate and returns
  `{ok, gas, returnData}` or `{ok: false, reason, data}` with the decoded `Error(string)` / `Panic` /
  custom-error selector. `sendTransaction` / `transfer` / `approve` simulate first and throw
  `SimulationError` instead of broadcasting a revert; `simulate: false` opts out. The estimated gas
  is reused, so the network is asked once.
- **Fee cap.** `transferMaxFee` / `transactionMaxFee` are checked on the transaction about to be
  signed — gas limit × its `gasPrice` / `maxFeePerGas`, fee fields you set yourself included — before
  every signature. `quoteSendTransaction` prices the same fields, so a kit `maxFee` policy sees them too.
  Its answer (`EvmFeeQuote`) carries `gas` next to `fee`: the gas units priced — the transaction's own `gasLimit`,
  else the node's estimate without the send's headroom (the swap engine builds an `ownGasEstimate` call's gas limit
  on it).
- **Fee-rate ceiling.** A `gasPrice` / `maxFeePerGas` / `maxPriorityFeePerGas` you set yourself is
  refused (`UnsafeTransactionError`) when its rate is above `maxFeeRateMultiplier` (default 10) × the
  network's current quote (the higher of `eth_gasPrice` and the EIP-1559 estimate) and above 10 gwei.
  Fees the account fills in are not checked; without a provider, or when the quote cannot be read,
  nothing is refused (use `transactionMaxFee` for offline signing); the quote is waited for at most
  5 s. `maxFeeRateMultiplier: null` (or `Infinity`) turns it off; a value below 1 throws a `RangeError`
  when the account is created.
- **Broadcast.** A lost answer throws `BroadcastUnknownError` with the locally computed `hash`: watch
  it, do not send again. With several RPCs, `already known` from the next one is the same transaction
  and resolves to its hash. `nonce too low` is re-signed with the next nonce only when the nonce is
  proven taken by another transaction: at least two distinct configured RPCs count the account's mined
  transactions past it (`latest`) and none of them knows the rejected hash. Otherwise — one RPC
  configured, or the RPCs disagree — the send throws `NonceConflictError` (a `BroadcastUnknownError`:
  `maybeSent`, `hash`, plus `nonce` and the node's `nextNonce`) and nothing new is signed, since the RPC
  that refused may still hold and broadcast the signed bytes. Show "the network didn't confirm — check
  activity, then retry"; the account's next send skips the refused nonce. `replacement transaction
  underpriced` is never retried.
- **EIP-2612 permit.** `getPermitInfo(token)` reads `name/version/nonces/DOMAIN_SEPARATOR` and
  reports `supported` only when the rebuilt EIP-712 domain equals the contract's own;
  `signPermit({token, spender, value, deadline})` returns `{signature, v, r, s, nonce, deadline, typedData}`.
  DAI's legacy `permit(holder, spender, nonce, expiry, allowed)` is not supported.

```ts
const d = describeTransaction(tx, { chainId: await account.getChainId() })
if (d.warnings.some((w) => w.code === 'approve-unlimited')) ask(d)
const sim = await account.simulateTransaction(tx)
if (!sim.ok) show(sim.reason)
```
