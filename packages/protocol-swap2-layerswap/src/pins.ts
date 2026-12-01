import {resolveAsset} from "@anywalletkit/swap2-assets";
import {sourceAssetOf} from "@anywalletkit/protocol-swap2-core/util";
import type {Quote, QuoteParams, RemotePins} from "@anywalletkit/protocol-swap2-core/types";
import {refusalOf, type Swap2RefusalInfo} from "@anywalletkit/protocol-swap2-core/errors";
import {LAYERSWAP_DEPOSITORY, fundingFor} from "./config.js";
import {checkBitcoinDeposit, checkEvmDeposit, checkSolanaDeposit, checkTonDeposit, checkTronDeposit, type LayerswapAction, type LayerswapRequest, type LayerswapSwapRecord} from "./verify.js";

/**
 * The app's side of a remote Layerswap stub: `remoteProvider({name: "layerswap", baseUrl, ...layerswapPins})`. A
 * backend's quote is checked here against the app's own request, never against itself: the EVM Depository call is
 * rebuilt (pinned target and receiver, the input token and amount, the swap's sequence number), the Solana
 * transaction read instruction by instruction, the TON / Tron memo held to the swap's sequence number, the Bitcoin
 * send held to the input. What the backend still decides is which swap the deposit names, and Layerswap's record of
 * it — run the backend you trust.
 */
// The reason behind each text the pins return (`layerswapPins.reasonOf`), bounded.
const reasons = new Map<string, Swap2RefusalInfo>();
function noted(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  const info = refusalOf(e);
  if (info) {
    reasons.delete(text);
    reasons.set(text, info);
    if (reasons.size > 256) reasons.delete(reasons.keys().next().value as string);
  }
  return text;
}

export function layerswapVerifyQuote(params: QuoteParams, quote: Quote): string | null {
  try {
    const funding = fundingFor(params.sourceChain);
    if (!funding) return "layerswap: the source chain has no funding method";
    const source = sourceAssetOf(params);
    if (!source) return `layerswap: unknown source token ${params.sourceToken}`;
    const dest = resolveAsset(params.destChain, params.destToken);
    const sender = params.sender ?? params.refundAddress ?? "";
    const request: LayerswapRequest = {
      sourceChain: params.sourceChain, destChain: params.destChain, sourceContract: source.contract ?? null, sourceDecimals: source.decimals,
      destContract: dest ? (dest.contract ?? null) : params.destToken || null, amount: BigInt(params.amountIn), sender, recipient: params.destAddress, funding,
    };
    const seq = quote.providerData?.sequence ?? "";
    if (!/^[1-9]\d{0,15}$/.test(seq)) return "layerswap: the quote names no swap sequence number";
    const record: LayerswapSwapRecord = {id: quote.intentId.replace(/^layerswap:/, ""), sequence: BigInt(seq), status: "user_transfer_pending"};
    // The action as the quote carries it, on the request's own network and token: only its target and payload are the backend's.
    const action = (over: Partial<LayerswapAction>): LayerswapAction => ({
      type: "transfer", step: "deposit", toAddress: "", amountInBaseUnits: request.amount, callData: null, gasLimit: null,
      network: {name: params.sourceChain.startsWith("eip155:") ? undefined : ({"solana:mainnet": "SOLANA_MAINNET", "ton:-239": "TON_MAINNET", "tron:728126428": "TRON_MAINNET", "bitcoin:mainnet": "BITCOIN_MAINNET"} as Record<string, string>)[params.sourceChain], chain_id: params.sourceChain.startsWith("eip155:") ? params.sourceChain.slice(7) : undefined},
      tokenContract: request.sourceContract, ...over,
    });
    const tx = quote.txRequest;
    if (funding === "depository") {
      if (!tx?.to || !tx.data) return "layerswap: the quote carries no Depository call";
      const e = checkEvmDeposit(request, record, action({toAddress: tx.to, callData: tx.data, amountInBaseUnits: BigInt(tx.value ?? "0")}));
      if (tx.data.toLowerCase() !== e.data.toLowerCase() || (tx.approvalAddress ?? "").toLowerCase() !== (e.approvalAddress ?? "")) return "layerswap: the quote's Depository call is not the one rebuilt";
      return null;
    }
    if (params.sourceChain.startsWith("solana:")) {
      if (!tx?.serializedTx) return "layerswap: the quote carries no Solana transaction";
      checkSolanaDeposit(request, record, action({toAddress: quote.providerData?.depositTo ?? "", callData: tx.serializedTx}));
      return null;
    }
    if (tx) return "layerswap: a TON / Tron / Bitcoin deposit is a transfer to an address, not a transaction";
    const memoAction = action({toAddress: quote.depositAddress, callData: quote.depositMemo, type: funding === "deposit_address" ? "manual_transfer" : "transfer"});
    if (params.sourceChain.startsWith("ton:")) {
      checkTonDeposit(request, record, {...memoAction, callData: JSON.stringify({amount: String(request.amount), comment: quote.depositMemo})});
    } else if (params.sourceChain.startsWith("tron:")) {
      checkTronDeposit(request, record, memoAction);
    } else {
      checkBitcoinDeposit(request, memoAction);
    }
    return null;
  } catch (e) {
    return noted(e);
  }
}

export const layerswapPins: RemotePins = Object.freeze({
  callTargets: (chain: string): readonly string[] => (fundingFor(chain) === "depository" ? [LAYERSWAP_DEPOSITORY] : []),
  spenders: (chain: string): readonly string[] => (fundingFor(chain) === "depository" ? [LAYERSWAP_DEPOSITORY] : []),
  depositAddressRoutes: true,
  verifyQuote: layerswapVerifyQuote,
  reasonOf: (text: string) => reasons.get(text),
});
