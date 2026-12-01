/**
 * Activity recognition for Layerswap on every EVM chain with the pinned Depository: `depositNative` /
 * `depositERC20` on it is our source leg ("Bridged USDC").
 *
 * The other legs are not claimed. A Solana / TON / Tron / Bitcoin deposit is a plain transfer to an address Layerswap
 * names per swap, and the payout is an ordinary transfer from a Layerswap solver account: nothing on chain a stranger
 * could not imitate. The swap id the engine journals ties them back to the swap.
 */
import type {ActivityItem, ChainTx, DescribeActivityContext} from "@anywalletkit/core";
import {chainLabel, describeSwapLike, matchesCall} from "@anywalletkit/protocol-swap2-core/activity";
import {DEPOSIT_ERC20_SELECTOR, DEPOSIT_NATIVE_SELECTOR, LAYERSWAP_DEPOSITORY, fundingFor} from "./config.js";

export const LAYERSWAP_MODULE = "@anywalletkit/protocol-swap2-layerswap";

export function describeLayerswapActivity(tx: ChainTx, ctx: DescribeActivityContext): ActivityItem | null {
  if (fundingFor(tx.chain) !== "depository") return null;
  if (!matchesCall(tx, [LAYERSWAP_DEPOSITORY], [DEPOSIT_NATIVE_SELECTOR, DEPOSIT_ERC20_SELECTOR])) return null;
  return describeSwapLike(tx, ctx, {protocol: LAYERSWAP_MODULE, subtitle: `Layerswap · ${chainLabel(tx.chain)}`, kind: "bridge", outVerb: "Bridged"});
}
