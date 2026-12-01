import {SingleProviderSwap2} from "@anywalletkit/protocol-swap2-core/swap2/single";
import type {Swap2Account, Swap2EngineConfig} from "@anywalletkit/protocol-swap2-core/swap2/base";
import {layerswap as layerswapCfg} from "./config.js";
import {layerswapProvider, type LayerswapProviderConfig} from "./provider.js";

export interface LayerswapSwap2Config extends Swap2EngineConfig, LayerswapProviderConfig {}

/**
 * Standalone Layerswap swap2: from EVM (through the pinned Depository), Solana, TON, Tron and Bitcoin to any chain
 * Layerswap serves; every swap read back and its deposit checked on the device before it is signed.
 */
export class LayerswapSwap2Protocol extends SingleProviderSwap2 {
  protected readonly provider;
  constructor(account: Swap2Account | undefined, config: LayerswapSwap2Config) {
    super(account, config);
    this.provider = layerswapProvider(config);
  }
  protected override chainSupported(caip2: string): boolean {
    return layerswapCfg.supportsChain(caip2);
  }
  protected override pairSupported(fromChain: string, toChain: string): boolean {
    return layerswapCfg.supports(fromChain, toChain);
  }
}
