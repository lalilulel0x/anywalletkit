# @anywalletkit/protocol-swap2-layerswap

## 0.1.1

### Patch Changes

- Updated dependencies [27f804e]
- Updated dependencies [27f804e]
  - @anywalletkit/core@0.10.0
  - @anywalletkit/protocol-swap2-core@0.19.0
  - @anywalletkit/swap2-assets@0.3.0

## 0.1.0

### Minor Changes

- 9516586: New module: Layerswap cross-chain transfers from 45 EVM chains, Solana, TON, Tron and Bitcoin to any chain Layerswap serves. EVM pays the pinned Layerswap Depository (exact approval; `depositERC20` / `depositNative` rebuilt byte for byte with a pinned solver receiver); Solana signs Layerswap's prepared legacy transfer after it is read instruction by instruction (one transfer of the input to the deposit address, the swap's memo, token accounts derived on the device); TON and Tron send a transfer with the swap's memo; Bitcoin pays a deposit address minted for the swap. The swap record (networks, tokens, recipient, sender, amount) is held to the request at creation, before the build and before the signature, and the deposit's memo must name that swap; Solana priority fees are capped; integrator fees and gas top-ups that were not asked for are refused; one deposit per swap; `layerswapPins` with an on-device `verifyQuote` for `remoteProvider`.
