import {resolveAsset} from "@anywalletkit/swap2-assets";
import {sourceAssetOf} from "@anywalletkit/protocol-swap2-core/util";
import type {Asset, CrossChainProvider, IntentRef, IntentState, IntentStatus, Quote, QuoteParams, UnsignedTx} from "@anywalletkit/protocol-swap2-core/types";
import {refusalOf, type Swap2RefusalInfo} from "@anywalletkit/protocol-swap2-core/errors";
import {describeLayerswapActivity} from "./activity.js";
import {LAYERSWAP_API, fundingFor, layerswap as cfg, layerswapNetwork, type LayerswapFunding} from "./config.js";
import {MAX_NETWORKS_BODY, answerRefusal, clip, decimalToUnits, layerswapClient, networkFor, parseNetworks, tokenOn, unitsToDecimal, type LayerswapNetwork} from "./api.js";
import {LayerswapRefusal, checkBitcoinDeposit, checkEvmDeposit, checkSolanaDeposit, checkSwapRecord, checkTonDeposit, checkTronDeposit, pickAction, type LayerswapRequest, type LayerswapSwapRecord} from "./verify.js";

/**
 * Layerswap — a solver bridge. One source transaction funds a swap Layerswap keeps under an id; Layerswap pays the
 * recipient on the destination chain from its own liquidity (or refunds the source address).
 *
 *  - Display quote (`dry`) = `GET /quote`: nothing is created upstream.
 *  - Execution quote = `POST /swaps`: Layerswap creates the swap and answers its deposit action. The swap record is
 *    held to the request (networks, tokens, recipient, sender, amount, funding) and the deposit is checked
 *    per chain family (`verify.ts`) before the quote is returned; the swap is read back again before the build and
 *    right before the signature.
 *  - EVM: `depositNative` / `depositERC20` on the pinned Depository, rebuilt here byte for byte, the receiver one of
 *    the pinned solver addresses; an ERC-20 input approves exactly the input to the Depository (the engine's own
 *    approval; Layerswap's approval step is never used).
 *  - Solana: Layerswap's prepared legacy transaction, read instruction by instruction (one transfer of exactly the
 *    input to the deposit address, the swap's memo); TON: a transfer / jetton transfer with the swap's comment; Tron:
 *    a TRX / TRC-20 transfer with the memo in `raw_data.data`; Bitcoin: a send to the deposit address minted for the
 *    swap.
 *  - What no check here can see: where Layerswap pays out is its own record. The read-back holds that record to the
 *    request, so a wrong recipient is refused — but an API that answers one record and pays from another is trusted,
 *    as with every deposit-address venue.
 *  - Status: `GET /swaps/{id}`. Display only, nothing is signed on its word.
 */

const INTENT_PREFIX = "layerswap:";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const QUOTE_TTL_MS = 60_000;
/** Solana: the prepared transaction carries a recent blockhash (≈ 60–90 s), so its quote lives shorter. */
const SOLANA_QUOTE_TTL_MS = 40_000;
const NETWORKS_TTL_MS = 15 * 60_000;
const NETWORKS_TIMEOUT_MS = 25_000;
const CREATE_TIMEOUT_MS = 25_000;
const STATUS_TIMEOUT_MS = 12_000;
const MAX_REMEMBERED = 256;
const GAS_FLOOR_NATIVE = 120_000n;
const GAS_FLOOR_ERC20 = 160_000n;
const GAS_CAP = 3_000_000n;
/** Layerswap reads amounts as JSON doubles: more significant digits than a double keeps would be rounded upstream. */
const MAX_SIGNIFICANT_DIGITS = 15;
let dryCounter = 0;

export interface LayerswapProviderConfig {
  enabled?: boolean;
  /** Layerswap's API (default https://api.layerswap.io/api/v2) or the app's own proxy in front of it. */
  baseUrl?: string;
  /**
   * Sent as `X-LS-APIKEY` (Partner Dashboard → app → key; the key picks mainnet or testnet). Read endpoints answer
   * without one; swap creation is attributed to it. Prefer a proxy that adds it — a key shipped in an app is public.
   */
  apiKey?: string;
  /** Injectable for tests and for runtimes that bring their own. */
  fetchImpl?: typeof fetch;
}

/** Layerswap's swap statuses → swap2 states. */
export const LAYERSWAP_STATUS_MAP: Readonly<Record<string, IntentState>> = Object.freeze({
  user_transfer_pending: "pending",
  ls_transfer_pending: "pending",
  completed: "completed",
  failed: "failed",
  expired: "expired",
  pending_refund: "refund-pending",
  refunded: "refunded",
});

/** `avg_completion_time` (.NET TimeSpan: "00:00:04.78", "1.02:03:04") → whole seconds; null when unreadable. */
export function etaSeconds(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^(?:(\d{1,3})\.)?(\d{1,2}):(\d{2}):(\d{2})(\.\d{1,9})?$/.exec(value.trim());
  if (!m) return null;
  const s = Number(m[1] ?? 0) * 86_400 + Number(m[2]) * 3_600 + Number(m[3]) * 60 + Number(m[4]) + Number(m[5] ?? 0);
  return Math.min(Math.max(1, Math.ceil(s)), 7 * 86_400);
}

/** Slippage as Layerswap takes it (a fraction), one basis point tighter than asked so its float minimum never lands under ours. */
export function slippageText(bps: number): string {
  const tight = Math.max(0, Math.floor(bps) - 1);
  return unitsToDecimal(BigInt(tight), 4);
}

const NETWORK_NAME = /^[A-Z][A-Z0-9_]{1,47}$/;

interface Resolved {
  request: LayerswapRequest;
  /** Layerswap's own network names (`BASE_MAINNET`, `SOLANA_MAINNET`), from its list — what a live create was seen to take. */
  sourceNetwork: string;
  destNetwork: string;
  sourceSymbol: string;
  destSymbol: string;
  destDecimals: number;
  funding: LayerswapFunding;
}

export function layerswapProvider(config: LayerswapProviderConfig = {}): CrossChainProvider {
  config = Object.freeze({...config});
  const api = layerswapClient(config, LAYERSWAP_API);

  let networksCache: {at: number; list: LayerswapNetwork[]} | null = null;
  async function networks(signal?: AbortSignal): Promise<LayerswapNetwork[]> {
    if (networksCache && Date.now() - networksCache.at < NETWORKS_TTL_MS) return networksCache.list;
    const a = await api.get("/networks", undefined, signal, NETWORKS_TIMEOUT_MS, MAX_NETWORKS_BODY);
    if (!a.ok) throw new LayerswapRefusal("networks", `the network list is unavailable (${answerRefusal(a).text})`, "upstream_unavailable");
    const list = parseNetworks(a.body?.data);
    networksCache = {at: Date.now(), list};
    return list;
  }

  // The request each live quote was issued for, kept on this side: a build and a signature are checked against what
  // was asked here, not against what the quote object says was asked.
  const issued = new Map<string, LayerswapRequest>();
  // Swaps a deposit was cleared for: one deposit per swap, ever, from this instance.
  const cleared = new Set<string>();
  const remember = <V>(m: Map<string, V>, k: string, v: V): void => {
    m.delete(k);
    m.set(k, v);
    if (m.size > MAX_REMEMBERED) m.delete(m.keys().next().value as string);
  };

  async function resolve(params: QuoteParams, live: boolean, signal?: AbortSignal): Promise<Resolved> {
    const funding = fundingFor(params.sourceChain);
    if (!funding || !layerswapNetwork(params.destChain) || params.sourceChain === params.destChain) {
      throw new LayerswapRefusal("route", `does not serve ${params.sourceChain} → ${params.destChain}`, "unsupported_pair");
    }
    if (params.flex) throw new LayerswapRefusal("route", "only an exact input is quoted", "unsupported_pair");
    const source = sourceAssetOf(params);
    if (!source) throw new LayerswapRefusal("source-token", `unknown source token ${clip(params.sourceToken, 60)} on ${params.sourceChain}`, "unsupported_pair");
    const listedDest = resolveAsset(params.destChain, params.destToken);
    const destContract = listedDest ? (listedDest.contract ?? null) : (params.destToken === "" || /^0x0{40}$/i.test(params.destToken) ? null : params.destToken);
    const list = await networks(signal);
    const srcNet = networkFor(params.sourceChain, list);
    const dstNet = networkFor(params.destChain, list);
    if (!srcNet || !dstNet) throw new LayerswapRefusal("route", `Layerswap does not list ${!srcNet ? params.sourceChain : params.destChain}`, "unsupported_pair");
    if (!NETWORK_NAME.test(srcNet.name) || !NETWORK_NAME.test(dstNet.name)) throw new LayerswapRefusal("route", "Layerswap names the network unreadably", "upstream_unavailable");
    const srcToken = tokenOn(params.sourceChain, srcNet, source.contract ?? null);
    if (!srcToken) throw new LayerswapRefusal("source-token", `Layerswap does not take ${source.symbol} on ${params.sourceChain}`, "unsupported_pair");
    if (srcToken.decimals !== source.decimals) throw new LayerswapRefusal("source-token", `Layerswap counts ${source.symbol} in ${srcToken.decimals} decimals, not ${source.decimals}`, "policy_refused");
    const dstToken = tokenOn(params.destChain, dstNet, destContract);
    if (!dstToken) throw new LayerswapRefusal("destination-token", `Layerswap does not pay out ${clip(params.destToken || "the native coin", 60)} on ${params.destChain}`, "unsupported_pair");
    if (listedDest && dstToken.decimals !== listedDest.decimals) throw new LayerswapRefusal("destination-token", `Layerswap counts the output in ${dstToken.decimals} decimals, not ${listedDest.decimals}`, "policy_refused");
    if (!/^[1-9]\d{0,77}$/.test(params.amountIn)) throw new LayerswapRefusal("amount", "the input amount is not a positive integer", "policy_refused");
    const significant = unitsToDecimal(BigInt(params.amountIn), source.decimals).replace(".", "").replace(/^0+/, "").replace(/0+$/, "");
    if (significant.length > MAX_SIGNIFICANT_DIGITS) {
      throw new LayerswapRefusal("amount", `Layerswap takes amounts as a double: at most ${MAX_SIGNIFICANT_DIGITS} significant digits — round the amount`, "policy_refused");
    }
    const sender = params.sender ?? params.refundAddress ?? "";
    if (live) {
      if (!params.destAddress) throw new LayerswapRefusal("request", "a swap is never created without the recipient", "recipient_mismatch");
      if (!sender) throw new LayerswapRefusal("request", "a swap is never created without the sending account", "policy_refused");
      // The refund goes back to the account that funds the deposit, on the source chain, never anywhere else.
      if (params.refundAddress && params.refundAddress !== sender) throw new LayerswapRefusal("request", "the refund address must be the sending account", "policy_refused");
    }
    return {
      funding,
      sourceNetwork: srcNet.name,
      destNetwork: dstNet.name,
      sourceSymbol: srcToken.symbol,
      destSymbol: dstToken.symbol,
      destDecimals: dstToken.decimals,
      request: {
        sourceChain: params.sourceChain, destChain: params.destChain,
        sourceContract: source.contract ?? null, sourceDecimals: source.decimals, destContract,
        amount: BigInt(params.amountIn), sender, recipient: params.destAddress, funding,
      },
    };
  }

  /** `data.quote` of a quote / create answer → the amounts and facts a Quote carries, held to the request's tokens. */
  function readQuote(r: Resolved, quote: unknown): {dest: bigint; min: bigint; feeUsd: number; eta: number | null; path: string} {
    const q = (quote ?? null) as Record<string, unknown> | null;
    if (!q) throw new LayerswapRefusal("quote", "the answer carries no quote", "upstream_unavailable");
    // The API names an integrator fee as `integrator_fee_splits` (an empty list when none, seen 2026-12-01); the docs'
    // scalar `integrator_fee` is held too.
    const splits = q.integrator_fee_splits;
    const integratorFee = q.integrator_fee;
    if ((Array.isArray(splits) ? splits.length > 0 : splits !== undefined && splits !== null) || (typeof integratorFee === "number" && integratorFee > 0)) {
      throw new LayerswapRefusal("quote", "the quote charges an integrator fee this module did not ask for", "policy_refused");
    }
    if (typeof q.refuel_in_source === "number" && q.refuel_in_source > 0) throw new LayerswapRefusal("quote", "the quote converts part of the input into a gas top-up this module did not ask for", "policy_refused");
    const dest = decimalToUnits(q.receive_amount, r.destDecimals);
    const min = decimalToUnits(q.min_receive_amount, r.destDecimals);
    if (dest === null || min === null || dest <= 0n || min <= 0n || min > dest) throw new LayerswapRefusal("quote", "the quote's amounts are unreadable", "upstream_unavailable");
    const fee = typeof q.total_fee_in_usd === "number" && Number.isFinite(q.total_fee_in_usd) && q.total_fee_in_usd >= 0 ? q.total_fee_in_usd : 0;
    const path = Array.isArray(q.path) ? (q.path as Array<{provider?: unknown}>).map((p) => clip(String(p?.provider ?? "?"), 30)).join(">") : "";
    return {dest, min, feeUsd: fee, eta: etaSeconds(q.avg_completion_time), path};
  }

  function routeQuery(r: Resolved, params: QuoteParams): Record<string, string> {
    return {
      source_network: r.sourceNetwork,
      source_token: r.sourceSymbol,
      destination_network: r.destNetwork,
      destination_token: r.destSymbol,
      amount: unitsToDecimal(r.request.amount, r.request.sourceDecimals),
      ...(r.funding === "depository" ? {use_depository: "true"} : {}),
      ...(r.funding === "deposit_address" ? {use_deposit_address: "true"} : {}),
      ...(params.slippageBps !== undefined ? {slippage: slippageText(params.slippageBps)} : {}),
    };
  }

  /** The deposit of a swap, checked for its family. */
  function checkDeposit(request: LayerswapRequest, swap: LayerswapSwapRecord, actions: unknown) {
    const a = pickAction(actions);
    const ns = request.sourceChain.split(":")[0];
    if (ns === "eip155") return {kind: "evm" as const, evm: checkEvmDeposit(request, swap, a)};
    if (ns === "solana") return {kind: "solana" as const, solana: checkSolanaDeposit(request, swap, a)};
    if (ns === "ton") return {kind: "memo" as const, memo: checkTonDeposit(request, swap, a)};
    if (ns === "tron") return {kind: "memo" as const, memo: checkTronDeposit(request, swap, a)};
    return {kind: "memo" as const, memo: checkBitcoinDeposit(request, a)};
  }

  function requestOf(quote: Quote): LayerswapRequest {
    const mine = issued.get(quote.intentId);
    if (!mine) throw new LayerswapRefusal("request", "this quote was not issued by this provider instance — quote again", "policy_refused");
    return mine;
  }

  function swapIdOf(intentId: string): string {
    const id = intentId.startsWith(INTENT_PREFIX) ? intentId.slice(INTENT_PREFIX.length) : "";
    if (!UUID.test(id)) throw new LayerswapRefusal("intent", "malformed Layerswap intent id", "policy_refused");
    return id;
  }

  /** The swap as Layerswap holds it now, checked against the request; still waiting for this deposit. */
  async function readBack(request: LayerswapRequest, swapId: string): Promise<{record: LayerswapSwapRecord; actions: unknown}> {
    // The record from the swap; the deposit from deposit_actions for this sender — `GET /swaps/{id}` alone lists the
    // Solana deposit as a manual transfer with no transaction, which is built per source address (seen 2026-12-01).
    const [a, d] = await Promise.all([
      api.get(`/swaps/${swapId}`, {exclude_deposit_actions: "true"}, undefined, STATUS_TIMEOUT_MS),
      api.get(`/swaps/${swapId}/deposit_actions`, {source_address: request.sender}, undefined, STATUS_TIMEOUT_MS),
    ]);
    for (const r of [a, d]) {
      if (!r.ok) {
        const why = answerRefusal(r);
        throw new LayerswapRefusal("read-back", `the swap could not be read back (${why.text})`, why.info.reason);
      }
    }
    const data = (a.body?.data ?? null) as {swap?: unknown} | null;
    const record = checkSwapRecord(request, data?.swap);
    if (record.id !== swapId) throw new LayerswapRefusal("read-back", "the read-back answered another swap", "policy_refused");
    if (record.status !== "user_transfer_pending") throw new LayerswapRefusal("read-back", `the swap is ${clip(record.status || "in an unknown state", 40)}, no longer waiting for a deposit — quote again`, "quote_expired");
    return {record, actions: (d.body as {data?: unknown} | null)?.data};
  }

  /**
   * The deposit the quote carries, held to the swap as Layerswap holds it NOW (sequence number, deposit target, memo,
   * calldata): at build, and again right before the signature.
   */
  function currentDeposit(quote: Quote, request: LayerswapRequest, now: {record: LayerswapSwapRecord; actions: unknown}): UnsignedTx {
    const {record, actions} = now;
    if (record.sequence.toString(10) !== quote.providerData?.sequence) throw new LayerswapRefusal("read-back", "the swap's sequence number changed", "policy_refused");
    const tx = quote.txRequest;
    if (request.sourceChain.startsWith("eip155:")) {
      // The Depository call is rebuilt from the read-back; it must be the quoted one.
      const e = checkEvmDeposit(request, record, pickAction(actions));
      if (!tx || tx.to !== e.to || tx.data !== e.data || tx.value !== e.value.toString(10)) throw new LayerswapRefusal("build", "the swap's deposit changed since the quote — quote again", "quote_expired");
      return {chain: request.sourceChain, to: e.to, value: tx.value!, data: e.data, chainId: e.chainId, ...(tx.gasLimit ? {gasLimit: tx.gasLimit} : {}), ...(e.approvalAddress ? {approvalAddress: e.approvalAddress} : {})};
    }
    if (request.sourceChain.startsWith("solana:")) {
      // The quoted transaction (its blockhash) is the one signed: checked again against the deposit address now.
      if (!tx?.serializedTx) throw new LayerswapRefusal("build", "the Solana quote carries no transaction", "policy_refused");
      const s = checkSolanaDeposit(request, record, {...pickAction(actions), callData: tx.serializedTx});
      if (s.depositTo !== quote.providerData?.depositTo) throw new LayerswapRefusal("build", "the swap's deposit address changed since the quote — quote again", "quote_expired");
      return {chain: request.sourceChain, to: "", value: s.value.toString(10), serializedTx: s.serializedTx};
    }
    const d = checkDeposit(request, record, actions);
    if (d.kind !== "memo" || d.memo.to !== quote.depositAddress || (d.memo.memo ?? null) !== quote.depositMemo) {
      throw new LayerswapRefusal("build", "the swap's deposit address or memo changed since the quote — quote again", "quote_expired");
    }
    return {chain: request.sourceChain, to: d.memo.to, value: d.memo.value.toString(10), ...(d.memo.memo !== undefined ? {memo: d.memo.memo} : {})};
  }

  return {
    name: "layerswap",
    describeActivity: describeLayerswapActivity,
    enabled: () => config.enabled ?? true,
    // The Depository call goes out with the account's own gas estimate of exactly that call, dry-run before broadcast.
    ownGasEstimate: true,
    supportsChain: (chain: string) => cfg.supportsChain(chain),
    supportsChainPair: (from: string, to: string) => cfg.supports(from, to),
    supportsRoute: (from: Asset, to: Asset) => cfg.supports(from.chain, to.chain),

    async getQuote(params: QuoteParams, signal?: AbortSignal): Promise<Quote | null> {
      const refuse = (text: string, info?: Swap2RefusalInfo): null => {
        params.onRefusal?.(text.startsWith("layerswap:") ? text : `layerswap: ${text}`, info);
        return null;
      };
      const live = params.dry === false;
      try {
        const r = await resolve(params, live, signal);
        if (!live) {
          const a = await api.get("/quote", routeQuery(r, params), signal);
          if (!a.ok || !a.body?.data) {
            const why = answerRefusal(a);
            return refuse(`no quote — ${why.text}`, signal?.aborted ? undefined : why.info);
          }
          const q = readQuote(r, (a.body.data as {quote?: unknown}).quote);
          return {
            provider: "layerswap",
            intentId: `dry:${Date.now().toString(36)}-${(dryCounter = (dryCounter + 1) % 1_000_000).toString(36)}`,
            depositAddress: "",
            depositMemo: null,
            sourceAmount: params.amountIn,
            destAmount: q.dest.toString(10),
            minDestAmount: q.min.toString(10),
            destDecimals: r.destDecimals,
            feeUsd: q.feeUsd,
            etaSeconds: q.eta,
            reliability: 0.95,
            validUntilMs: Date.now() + QUOTE_TTL_MS,
            providerData: {path: q.path, funding: r.funding},
          };
        }

        // Execution: create the swap. Amounts go out as exact decimal literals (Layerswap reads JSON numbers).
        const query = routeQuery(r, params);
        const body = JSON.stringify({
          source_network: query.source_network,
          source_token: query.source_token,
          destination_network: query.destination_network,
          destination_token: query.destination_token,
          amount: "__AMOUNT__",
          source_address: r.request.sender,
          destination_address: r.request.recipient,
          refund_address: r.request.sender,
          refuel: false,
          ...(r.funding === "depository" ? {use_depository: true} : {}),
          ...(r.funding === "deposit_address" ? {use_deposit_address: true} : {}),
          ...(query.slippage !== undefined ? {slippage: query.slippage} : {}),
        }).replace('"__AMOUNT__"', query.amount!);
        const a = await api.post("/swaps", body, signal, CREATE_TIMEOUT_MS);
        if (!a.ok || !a.body?.data) {
          const why = answerRefusal(a);
          return refuse(`no swap — ${why.text}`, signal?.aborted ? undefined : why.info);
        }
        const data = a.body.data as {swap?: unknown; quote?: unknown; deposit_actions?: unknown};
        const record = checkSwapRecord(r.request, data.swap);
        if (record.status !== "user_transfer_pending") return refuse(`the new swap is ${clip(record.status, 40)}, not waiting for a deposit`, {reason: "upstream_unavailable"});
        // The swap is priced again at creation: its own quote is the one reviewed.
        const q = readQuote(r, data.quote);
        const deposit = checkDeposit(r.request, record, data.deposit_actions);
        const intentId = `${INTENT_PREFIX}${record.id}`;
        remember(issued, intentId, r.request);
        const ttl = deposit.kind === "solana" ? SOLANA_QUOTE_TTL_MS : QUOTE_TTL_MS;
        const common = {
          provider: "layerswap",
          intentId,
          sourceAmount: params.amountIn,
          destAmount: q.dest.toString(10),
          minDestAmount: q.min.toString(10),
          destDecimals: r.destDecimals,
          feeUsd: q.feeUsd,
          etaSeconds: q.eta,
          reliability: 0.95,
          validUntilMs: Date.now() + ttl,
        };
        const pd = {swapId: record.id, sequence: record.sequence.toString(10), funding: r.funding, path: q.path, depositTo: deposit.kind === "evm" ? deposit.evm.to : deposit.kind === "solana" ? deposit.solana.depositTo : deposit.memo.to};
        if (deposit.kind === "evm") {
          const e = deposit.evm;
          const floor = e.approvalAddress ? GAS_FLOOR_ERC20 : GAS_FLOOR_NATIVE;
          const doubled = e.gasLimit !== null ? e.gasLimit * 2n : 0n;
          const gas = doubled > GAS_CAP ? GAS_CAP : doubled > floor ? doubled : floor;
          return {
            ...common,
            depositAddress: "",
            depositMemo: null,
            txRequest: {
              to: e.to, data: e.data, value: e.value.toString(10), chainId: e.chainId, gasLimit: gas.toString(10),
              ...(e.approvalAddress ? {approvalAddress: e.approvalAddress} : {}),
            },
            providerData: {...pd, receiver: e.receiver},
          };
        }
        if (deposit.kind === "solana") {
          return {
            ...common,
            depositAddress: "",
            depositMemo: null,
            txRequest: {value: deposit.solana.value.toString(10), serializedTx: deposit.solana.serializedTx},
            providerData: pd,
          };
        }
        return {...common, depositAddress: deposit.memo.to, depositMemo: deposit.memo.memo ?? null, providerData: pd};
      } catch (err) {
        if (err instanceof LayerswapRefusal) return refuse(err.message, refusalOf(err));
        const info = refusalOf(err) ?? (signal?.aborted ? undefined : {reason: "upstream_unavailable" as const});
        return refuse(`request failed — ${clip(err instanceof Error ? err.message : String(err))}`, info);
      }
    },

    /** The quote's own deposit, after the swap has been read back and its deposit checked once more. */
    async buildDeposit(quote: Quote): Promise<UnsignedTx> {
      const request = requestOf(quote);
      return currentDeposit(quote, request, await readBack(request, swapIdOf(quote.intentId)));
    },

    /** Right before the signature: the swap read back once more, and each swap funded once. */
    async preflightDeposit(quote: Quote, tx: UnsignedTx): Promise<void> {
      const request = requestOf(quote);
      const swapId = swapIdOf(quote.intentId);
      if (tx.chain && tx.chain !== request.sourceChain) throw new LayerswapRefusal("preflight", `the deposit is for ${clip(tx.chain, 40)}, not ${request.sourceChain}`, "vault_mismatch");
      if (tx.typedData !== undefined || tx.bodyBoc !== undefined || tx.permit2Transfer !== undefined) throw new LayerswapRefusal("preflight", "a Layerswap deposit is one transfer or one Depository call", "policy_refused");
      // EVM / Solana: native value only for a native input. TON / Tron / Bitcoin: the transfer amount, native or token.
      const valueLeg = request.sourceChain.startsWith("eip155:") || request.sourceChain.startsWith("solana:");
      const expected = valueLeg ? (request.sourceContract === null ? request.amount : 0n) : request.amount;
      if (!/^\d{1,78}$/.test(tx.value || "") || BigInt(tx.value) !== expected) throw new LayerswapRefusal("preflight", "the deposit value is not the input", "policy_refused");
      if (cleared.has(swapId)) throw new LayerswapRefusal("preflight", "this swap was already cleared for a deposit — quote again", "policy_refused");
      // The deposit about to be signed must still be the swap's: target, memo, calldata, transaction.
      const now = currentDeposit(quote, request, await readBack(request, swapId));
      const same = (x: string | undefined, y: string | undefined) => (x ?? "").toLowerCase() === (y ?? "").toLowerCase();
      if (!same(tx.to, now.to) || tx.value !== now.value || !same(tx.data, now.data) || tx.serializedTx !== now.serializedTx || (tx.memo ?? null) !== (now.memo ?? null) || !same(tx.approvalAddress, now.approvalAddress)) {
        throw new LayerswapRefusal("preflight", "the transaction about to be signed is not the swap's deposit", "policy_refused");
      }
      cleared.add(swapId);
      if (cleared.size > MAX_REMEMBERED) cleared.delete(cleared.values().next().value as string);
    },

    /** Layerswap matches deposits on its own; the hash speeds that up. Best effort. */
    async notifyDeposit(intentId: string, txHash: string): Promise<void> {
      const swapId = swapIdOf(intentId);
      if (typeof txHash !== "string" || !/^[\x21-\x7e]{8,200}$/.test(txHash)) return;
      const a = await api.post(`/swaps/${swapId}/deposit_speedup`, JSON.stringify({transaction_id: txHash}), undefined, STATUS_TIMEOUT_MS);
      if (!a.ok) {
        const why = answerRefusal(a);
        throw new LayerswapRefusal("notify", `deposit speed-up failed (${why.text})`, why.info.reason);
      }
    },

    async trackIntent(ref: IntentRef): Promise<IntentStatus> {
      let swapId: string;
      try { swapId = swapIdOf(ref.intentId); } catch { return {state: "failed"}; }
      try {
        const a = await api.get(`/swaps/${swapId}`, {exclude_deposit_actions: "true"}, undefined, STATUS_TIMEOUT_MS);
        if (!a.ok) return {state: "pending"};
        const swap = ((a.body?.data ?? null) as {swap?: Record<string, unknown>} | null)?.swap;
        const status = typeof swap?.status === "string" ? swap.status : "";
        if (String(swap?.id ?? "").toLowerCase() !== swapId) return {state: "pending"};
        if (status === "user_transfer_pending" && ref.sourceTxHash) {
          // Sent but not matched yet: hand the hash over again (the post-broadcast notification may have failed).
          await this.notifyDeposit?.(ref.intentId, ref.sourceTxHash).catch(() => {});
        }
        const state = Object.prototype.hasOwnProperty.call(LAYERSWAP_STATUS_MAP, status) ? LAYERSWAP_STATUS_MAP[status]! : "pending";
        const txs = Array.isArray(swap?.transactions) ? (swap!.transactions as Array<Record<string, unknown>>) : [];
        const output = txs.find((t) => t?.type === "output" && typeof t.transaction_hash === "string" && /^[\x21-\x7e]{8,200}$/.test(t.transaction_hash));
        const received = status !== "user_transfer_pending" && status !== "expired" && status !== "";
        return {state, ...(received ? {depositReceived: true} : {}), ...(state === "completed" && output ? {destTxHash: output.transaction_hash as string} : {})};
      } catch {
        return {state: "pending"};
      }
    },
  };
}
