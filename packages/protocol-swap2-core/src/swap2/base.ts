/**
 * `Swap2Protocol` adapter over the cross-chain engine.
 *
 * The engine speaks in symbols + CAIP-2 chain ids and a deposit-address /
 * calldata execution model; core's `Swap2Protocol` speaks in provider token ids
 * bound to an account whose chain is the source. This base bridges the two:
 * it maps `Swap2Options` → the engine's `QuoteParams`, delegates quoting to a
 * provider (or the router, in the aggregator), and executes the source leg
 * through the bound account. Subclasses only supply "which provider(s)".
 */
import {Swap2Protocol} from "@anywalletkit/core";
import {decodeAbiParameters, encodeFunctionData, getAddress} from "viem";
import {decodeCall} from "@anywalletkit/tx-preview-evm";
import type {
  Swap2Options,
  Swap2Quote,
  Swap2Result,
  Swap2StatusOptions,
  Swap2StatusResult,
  Swap2Status,
  Swap2Fee,
  Swap2ProtocolConfig,
  Swap2SupportedChain,
  Swap2SupportedToken,
  Swap2SupportedTokensOptions,
  BridgeOptions,
  BridgeResult,
  SwapOptions,
  SwapResult,
} from "@anywalletkit/core";
import {
  CC_SOURCE_CHAINS,
  ccAsset,
  ccAssetByToken,
  isTokenAddress,
  isUnlisted,
  resolveAsset,
  type CcAsset,
  type CcChain,
} from "@anywalletkit/swap2-assets";
import type {CrossChainProvider, IntentStatus, QuoteParams, Quote, UnsignedTx, RecoveryQuote} from "../types.js";
import {ownGasLimit, ownGasLimitMax, validRouteId, validVenueGas} from "../validate.js";
import {tonRawAddress} from "../util.js";
import {PERMIT2_ADDRESS, appendPermit2Signature, readPermit2Transfer, type Permit2Transfer} from "../permit2.js";
import {GPV2_ORDER_FIELDS, assertGpv2Cancellation, assertGpv2Order, assertGpv2Permit, isGpv2Order, type Gpv2OrderExpectation} from "./gpv2.js";
import {SLIPPAGE_ROUNDING_BPS} from "../validate.js";
import {Swap2OperationJournal, loadSwap2Operation, type Swap2OperationStore, type Swap2Operation} from "../operation.js";
import {
  Swap2ConfigurationError,
  Swap2Error,
  Swap2ExecutionError,
  Swap2FeeLimitError,
  Swap2InFlightError,
  Swap2InsufficientGasError,
  Swap2MaybeSentError,
  Swap2QuoteError,
  Swap2StatusError,
  Swap2UnsupportedOperationError,
  Swap2ValidationError,
  combinedRefusal,
  refusal,
  refusalOf,
  type Swap2Refusal,
  type Swap2RefusalReason,
} from "../errors.js";

const ZERO = "0x0000000000000000000000000000000000000000";

const ERC20_TRANSFER_ABI = [
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      {name: "to", type: "address"},
      {name: "amount", type: "uint256"},
    ],
    outputs: [{type: "bool"}],
  },
] as const;
const ERC20_APPROVE_ABI = [
  {type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{name: "spender", type: "address"}, {name: "amount", type: "uint256"}], outputs: [{type: "bool"}]},
] as const;
const approveData = (spender: string, amount: bigint) =>
  encodeFunctionData({abi: ERC20_APPROVE_ABI, functionName: "approve", args: [spender as `0x${string}`, amount]});

/** swap2() calls running per account object, keyed by their options: a double tap must not run two swaps. */
const IN_FLIGHT = new WeakMap<object, Set<string>>();
const inFlightKey = (fromChain: string, o: Swap2Options) =>
  JSON.stringify([fromChain, o.fromToken, o.toToken, o.toChain, o.recipient, o.refundAddress, o.fromTokenAmount, o.toTokenAmount, o.minAmountOut, o.slippage],
    (_k, v) => (typeof v === "bigint" ? v.toString() : v));

/** A lost transport answer, in a message, an error code or an error name (Node / undici / React Native / browsers). */
const LOST_ANSWER = /socket hang up|ECONNRESET|ECONNABORTED|ETIMEDOUT|EPIPE|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|UND_ERR_[A-Z_]+|timed? ?out|TimeoutError|request aborted|AbortError|connection (?:closed|reset)|fetch failed|failed to fetch|network request failed|other side closed/i;

/**
 * Did a failed broadcast possibly reach the node? Every chain package says so on its error
 * (`BroadcastUnknownError`: `maybeSent` + the locally computed `hash`), anywhere in the cause
 * chain. A node's explicit refusal (`answered: true`) is a clean failure. Otherwise a lost
 * transport answer — in the message, code or name of any error in the chain (`fetch failed` with
 * an `UND_ERR_*` cause, React Native's `Network request failed`, `ECONNRESET`, a `TimeoutError`) —
 * is treated as possibly sent (round 3, M12). A refusal before signing is a clean failure.
 */
function maybeSent(error: unknown): {hash?: string} | null {
  const chain: Array<{maybeSent?: unknown; hash?: unknown; answered?: unknown; message?: unknown; code?: unknown; name?: unknown}> = [];
  for (let e = error as {cause?: unknown} | undefined, i = 0; e && typeof e === "object" && i < 6; e = e.cause as typeof e, i++) chain.push(e as never);
  for (const e of chain) if (e.maybeSent === true) return typeof e.hash === "string" && e.hash ? {hash: e.hash} : {};
  if (chain.some((e) => e.answered === true)) return null;
  const texts = chain.length ? chain.map((e) => [e.message, e.code, e.name].filter((x) => typeof x === "string").join(" ")) : [String(error)];
  return texts.some((t) => LOST_ANSWER.test(t)) ? {} : null;
}

/** A node saying the call itself fails: the revert error viem names, its "execution reverted" text, JSON-RPC code 3. */
const REVERTED = /execution reverted|\breverted\b|ExecutionReverted|ContractFunctionReverted/i;
/** The endpoint not answering at all, beyond {@link LOST_ANSWER}: an HTTP failure or a rate limit. */
const UNANSWERED = /HttpRequestError|WebSocketRequestError|SocketClosedError|LimitExceededRpcError|ResourceUnavailableRpcError|too many requests|rate.?limit|\b429\b|took too long to respond/i;
/** How long the dry run waits before asking an RPC that did not answer once more. */
const DRY_RUN_RETRY_MS = 500;

/**
 * Why a dry run (the account's `quoteSendTransaction` of the exact call) failed: a revert anywhere in the cause chain
 * is the call's own failure; a transport failure (`fetch failed`, a timeout, an HTTP error status, a 429) with no
 * revert behind it says nothing about the call. Anything else is taken as the call failing, as before.
 */
function dryRunFailure(error: unknown): "revert" | "transport" | "other" {
  const chain: Array<{message?: unknown; shortMessage?: unknown; details?: unknown; code?: unknown; name?: unknown; status?: unknown}> = [];
  for (let e = error as {cause?: unknown} | undefined, i = 0; e && typeof e === "object" && i < 8; e = e.cause as typeof e, i++) chain.push(e as never);
  const text = (e: (typeof chain)[number]) => [e.message, e.shortMessage, e.details, e.code, e.name].filter((x) => typeof x === "string").join(" ");
  if (chain.some((e) => e.code === 3 || REVERTED.test(text(e)))) return "revert";
  const status = (s: unknown) => typeof s === "number" && (s === 429 || (s >= 500 && s <= 599));
  if (chain.some((e) => status(e.status) || e.code === -32005 || LOST_ANSWER.test(text(e)) || UNANSWERED.test(text(e)))) return "transport";
  return "other";
}

/**
 * Errors a swap's dry run reverts with, by selector: the 0x Settler, Permit2, OpenZeppelin ERC-20 and the Uniswap
 * routers. Names only — their arguments (addresses, amounts) never reach a message.
 */
const REVERT_NAMES: Record<string, string> = {
  "0x97a6f3b9": "TooMuchSlippage", "0xe758b8d5": "ConfusedDeputy", "0xc321526c": "InvalidSignatureLen", "0x3c74eed6": "ActionInvalid", "0xfb772a88": "ZeroSellAmount",
  "0xcd21db4f": "SignatureExpired", "0x756688fe": "InvalidNonce", "0x815e1d64": "InvalidSigner", "0x8baa579f": "InvalidSignature", "0x4be6321b": "InvalidSignatureLength",
  "0x3728b83d": "InvalidAmount", "0xb0669cbc": "InvalidContractSignature", "0xd81b2f2e": "AllowanceExpired", "0xf96fb071": "InsufficientAllowance",
  "0xfb8f41b2": "ERC20InsufficientAllowance", "0xe450d38c": "ERC20InsufficientBalance",
  "0x39d35496": "V3TooLittleReceived", "0x849eaf98": "V2TooLittleReceived", "0x5bf6f916": "TransactionDeadlinePassed",
  "0x08c379a0": "Error", "0x4e487b71": "Panic",
};

/**
 * The revert behind a failed dry run, as `0x<selector> <Name>`: the 4-byte selector of the revert data (viem keeps it
 * in the cause chain's `data` — `RpcRequestError`, `RawContractError` — or as `raw` on `ContractFunctionRevertedError`,
 * never in the message), the error's name when it is a known one, and an `Error(string)` reason when it is plain words
 * (one with digits or hex could carry an amount or an address, and is left out). Undefined without revert data.
 */
function revertOf(error: unknown): string | undefined {
  let data: string | undefined;
  for (let e = error as {cause?: unknown; data?: unknown; raw?: unknown} | undefined, i = 0; e && typeof e === "object" && i < 8 && !data; e = e.cause as typeof e, i++) {
    const nested = e.data && typeof e.data === "object" ? (e.data as {data?: unknown}).data : undefined;
    data = [e.raw, e.data, nested].find((d): d is string => typeof d === "string" && /^0x[0-9a-fA-F]{8}(?:[0-9a-fA-F]{2})*$/.test(d));
  }
  if (!data) return undefined;
  const selector = data.slice(0, 10).toLowerCase();
  if (selector === "0x08c379a0") {
    try {
      const [reason] = decodeAbiParameters([{type: "string"}], `0x${data.slice(10)}`);
      if (/^[A-Za-z _:'.-]{1,64}$/.test(reason)) return `${selector} Error("${reason}")`;
    } catch { /* the selector and name alone */ }
  }
  const name = REVERT_NAMES[selector];
  return name ? `${selector} ${name}` : selector;
}

/** Our config adds the account's source chain (CAIP-2) the base type omits. */
/**
 * Where an execution is, for progress UIs. A source leg can spend a minute
 * before anything is signed (two awaited ERC-20 approvals for USDT), so
 * "signing" alone reads as hung. "requoting": the mined approvals outlived
 * the quote's TTL and the engine is fetching a fresh quote for the same
 * spender and amount (the allowance is kept, not revoked). Diagnostics only:
 * a throwing observer can never change the outcome.
 */
/**
 * Most native coin a route may charge on top of the input (bridge messaging
 * fees), base units per chain. Above this the quote is refused even though it
 * declared the fee — a provider bug or a hostile backend must not turn a
 * token swap into a native drain.
 */
/**
 * Base-unit precision of a chain's native coin — what `value`, `eth_getBalance`
 * and a declared `nativeFee` are counted in. Every EVM chain the engine knows
 * accounts for gas in 18-decimal units, Arc included: Arc's gas token is USDC,
 * but its native accounting is 18-decimal ("the native USDC gas token uses 18
 * decimals of precision, while the USDC ERC-20 interface uses 6" —
 * docs.arc.network, gas-and-fees / contract-addresses, 2026-10-14). Arc is
 * pinned here so the 6-decimal ERC-20 view can never leak into a ceiling:
 * 10 USDC of fee headroom is 10 × 10^18 base units, not 10 × 10^6. A chain
 * whose native accounting is genuinely not 18-decimal gets its own row and
 * every cap below, declared in whole coins, scales with it.
 */
export const NATIVE_DECIMALS: Readonly<Record<string, number>> = Object.freeze({
  "eip155:5042": 18, // Arc — USDC gas token, 18-decimal native accounting (ERC-20 view at 0x3600… is 6)
});
const DEFAULT_NATIVE_DECIMALS = 18;
/** Decimals of `chain`'s native coin in base units (18 unless the chain says otherwise). */
export function nativeDecimals(chain: string): number {
  return NATIVE_DECIMALS[chain] ?? DEFAULT_NATIVE_DECIMALS;
}
/** `whole` native coins (an integer, or a decimal string such as "0.005") in `chain`'s base units. */
export function nativeUnits(chain: string, whole: number | string): bigint {
  const text = String(whole);
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error(`swap2: malformed native amount '${text}'`);
  const [int, frac = ""] = text.split(".") as [string, string?];
  const decimals = nativeDecimals(chain);
  if (frac.length > decimals) throw new Error(`swap2: '${text}' has more than ${decimals} fractional digits for ${chain}`);
  return BigInt(int + frac.padEnd(decimals, "0"));
}
const NATIVE_FEE_CAP: Readonly<Record<string, bigint>> = Object.freeze({
  "eip155:1": 5_000_000_000_000_000n, // 0.005 ETH
  "eip155:137": 20_000_000_000_000_000_000n, // 20 POL
  "eip155:56": 5_000_000_000_000_000n, // 0.005 BNB
  "eip155:43114": 100_000_000_000_000_000n, // 0.1 AVAX
  "eip155:999": 100_000_000_000_000_000n, // 0.1 HYPE
  // Non-ETH natives, ~$10-12 each at 2026-10-13 prices (0.005 ETH ≈ $12.6).
  "eip155:100": 10_000_000_000_000_000_000n, // 10 xDAI
  "eip155:143": 400_000_000_000_000_000_000n, // 400 MON
  "eip155:146": 200_000_000_000_000_000_000n, // 200 S
  "eip155:9745": 150_000_000_000_000_000_000n, // 150 XPL
  "eip155:42220": 100_000_000_000_000_000_000n, // 100 CELO
  "eip155:80094": 50_000_000_000_000_000_000n, // 50 BERA
  "eip155:1329": 200_000_000_000_000_000_000n, // 200 SEI
  "eip155:98866": 500_000_000_000_000_000_000n, // 500 PLUME
  "eip155:196": 100_000_000_000_000_000n, // 0.1 OKB
  // 2026-10-14 batch, ~$10 each at 2026-10-14 prices; declared in whole coins so the chain's native decimals apply.
  "eip155:5000": nativeUnits("eip155:5000", 20), // 20 MNT (≈ $0.53 each)
  "eip155:14": nativeUnits("eip155:14", 1500), // 1500 FLR (≈ $0.0067 each)
  "eip155:5042": nativeUnits("eip155:5042", 10), // 10 USDC — Arc's gas token, in its 18-decimal native units
  // Katana and Morph are ETH-denominated: the 0.005 ETH default applies.
  // 2026-11-10: Elysium pays gas in HYPE (18 decimals, ≈ $74.5 on li.quest that day) — HyperEVM's 0.1 HYPE ceiling, not
  // the ETH default (0.005 HYPE ≈ $0.37 would refuse ordinary bridge fees).
  "eip155:99901": nativeUnits("eip155:99901", "0.1"), // 0.1 HYPE
});
const DEFAULT_NATIVE_FEE_CAP = 5_000_000_000_000_000n; // 0.005 of an ETH-denominated L2

/**
 * The hard maximum of {@link Swap2EngineConfig.nativeFeeCeiling}: it may name at most this many times the chain's
 * default cap (0.1 ETH on Ethereum and the ETH-denominated L2s, 2000 CELO on Celo). A value above it is refused, so a
 * units slip (wei for gwei, an extra zero) or a "no limit" sentinel cannot switch the ceiling off.
 */
export const NATIVE_FEE_CEILING_MAX_MULTIPLE = 20n;

/** What {@link Swap2EngineConfig.nativeFeeCeiling} is asked about: the native fee one execution's quote declares. */
export interface Swap2NativeFeeCeilingContext {
  /**
   * The provider the route came from, e.g. `"usdt0"`: the name it is installed under (the router binds every quote to
   * its provider's name, so a quote cannot claim another venue's).
   */
  readonly provider: string;
  /**
   * The quote's intent id as the provider wrote it, e.g. `"usdt0-mesh:30101:30420"` (USDT0 Legacy Mesh, Ethereum →
   * Tron). Through a swap2 server (`remoteProvider`) it ends in `~<token>`: match its start.
   */
  readonly intentId: string;
  /** CAIP-2 of the source chain, where the fee is paid (`"eip155:1"`). */
  readonly fromChain: string;
  /** CAIP-2 of the destination in the catalog form: Tron is `"tron:728126428"` whichever form the app passed. */
  readonly destChain: string;
  /** The native fee the quote declares, in base units of the source chain's native coin. */
  readonly nativeFee: bigint;
  /** The engine's own cap for `fromChain`: what applies when the hook returns `undefined`. */
  readonly defaultCap: bigint;
  /** The most the hook may return: {@link NATIVE_FEE_CEILING_MAX_MULTIPLE} × `defaultCap`. */
  readonly maxCeiling: bigint;
}

/** The route a declared native fee is judged for, and the app's hook (absent: the per-chain cap). */
interface NativeFeeRoute {
  provider: string;
  intentId: string;
  destChain: string;
  ceiling?: (ctx: Swap2NativeFeeCeilingContext) => bigint | undefined;
}

/** A hook's answer for a refusal text: its type and a short rendering, never the whole value. */
function describeCeilingAnswer(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "bigint") return String(value);
  if (typeof value === "string") return `the string "${value.slice(0, 40)}"`;
  if (typeof value === "number" || typeof value === "boolean") return `the ${typeof value} ${String(value)}`;
  if (typeof value === "function") return "a function";
  let thenable = false;
  try {
    thenable = typeof (value as {then?: unknown}).then === "function";
    // An async hook: its answer comes too late to count, and its rejection must not surface as an unhandled one.
    if (thenable) (value as Promise<unknown>).then(undefined, () => {});
  } catch { /* an exotic object: described as one */ }
  return thenable ? "a Promise (the hook must answer synchronously)" : typeof value === "object" ? "an object" : `a ${typeof value}`;
}

/** The cap a declared `fee` on `chain` is held to: the per-chain default, or the app's hook for this route. */
function nativeFeeCap(chain: string, fee: bigint, route?: NativeFeeRoute): bigint {
  const defaultCap = NATIVE_FEE_CAP[chain] ?? DEFAULT_NATIVE_FEE_CAP;
  const hook = route?.ceiling;
  if (hook === undefined) return defaultCap;
  const maxCeiling = defaultCap * NATIVE_FEE_CEILING_MAX_MULTIPLE;
  const where = `${route!.provider} ${chain} → ${route!.destChain}`;
  if (typeof hook !== "function") {
    throw new Swap2ConfigurationError(`swap2: nativeFeeCeiling is ${describeCeilingAnswer(hook)}, not a function — the native fee of ${where} is refused`);
  }
  const ctx: Swap2NativeFeeCeilingContext = Object.freeze({
    provider: route!.provider, intentId: route!.intentId, fromChain: chain, destChain: route!.destChain, nativeFee: fee, defaultCap, maxCeiling,
  });
  let answer: unknown;
  try {
    answer = hook(ctx);
  } catch (error) {
    const why = (error instanceof Error ? error.message : String(error)).slice(0, 160);
    throw new Swap2ConfigurationError(`swap2: nativeFeeCeiling threw for ${where} (${why}) — the native fee is refused`, {cause: error});
  }
  if (answer === undefined) return defaultCap;
  if (typeof answer !== "bigint" || answer < 0n) {
    throw new Swap2ConfigurationError(`swap2: nativeFeeCeiling returned ${describeCeilingAnswer(answer)} for ${where}, not a non-negative bigint or undefined — the native fee is refused`);
  }
  if (answer > maxCeiling) {
    throw new Swap2ConfigurationError(`swap2: nativeFeeCeiling returned ${answer} for ${where}, above the hard maximum ${maxCeiling} (${NATIVE_FEE_CEILING_MAX_MULTIPLE} × the default cap ${defaultCap}) — the native fee is refused`);
  }
  return answer;
}

function declaredNativeFee(q: {txRequest?: {nativeFee?: string}}, chain: string, route?: NativeFeeRoute): bigint {
  const raw = q.txRequest?.nativeFee;
  if (raw === undefined) return 0n;
  if (!/^\d+$/.test(raw)) throw refusal("upstream_unavailable", "swap2: quote declares a malformed native fee");
  const fee = BigInt(raw);
  const cap = nativeFeeCap(chain, fee, route);
  if (fee > cap) throw refusal("policy_refused", `swap2: quoted native fee ${fee} exceeds the cap ${cap} for ${chain}`);
  return fee;
}

/**
 * How providers name a chain's native coin in a fee's `token`, lowercase: "native" (0x, Jupiter) on any chain, and on
 * EVM chains the zero address (Relay, Across) or 0xEeee…EEeE. The engine keys a native source by its catalog asset id,
 * so the fee caps take these as the source only when the source is the native coin (SDK-318): for an ERC-20 source
 * they stay another token.
 */
const NATIVE_FEE_TOKENS: ReadonlySet<string> = new Set(["native"]);
const EVM_NATIVE_FEE_TOKENS: ReadonlySet<string> = new Set([ZERO, "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"]);

/** Whether a fee's `token` (lowercased) names `chain`'s native coin. */
function isNativeFeeToken(chain: string, token: string): boolean {
  return NATIVE_FEE_TOKENS.has(token) || (chain.startsWith("eip155:") && EVM_NATIVE_FEE_TOKENS.has(token));
}

export type Swap2ExecutionPhase = "approving" | "requoting" | "preflight" | "signing" | "broadcast";
export interface Swap2ExecutionPhaseDetail {
  /** approving: which approval of how many (USDT on Ethereum needs two). */
  index?: number;
  total?: number;
  /** broadcast: the source transaction hash. */
  hash?: string;
}

/** A bigint chain id as a number, or undefined outside the safe range (checked before converting: Hermes mis-converts above 2^63). */
const safeChainId = (v: bigint): number | undefined => (v >= 0n && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v.toString()) : undefined);

/** EIP-712 domain with `chainId` as a number whatever notation the provider used. */
export function normalizeTypedDomain(domain: unknown): unknown {
  if (!domain || typeof domain !== "object") return domain;
  const raw = (domain as {chainId?: unknown}).chainId;
  let chainId: number | undefined;
  if (typeof raw === "number") chainId = raw;
  else if (typeof raw === "bigint") chainId = safeChainId(raw);
  else if (typeof raw === "string" && /^\d+$/.test(raw)) chainId = Number(raw);
  else if (typeof raw === "string" && /^0x[0-9a-fA-F]+$/.test(raw)) chainId = safeChainId(BigInt(raw));
  return chainId === undefined || !Number.isSafeInteger(chainId) ? domain : {...(domain as object), chainId};
}

/**
 * Bind a provider's EIP-712 payload to the swap before anything is approved or signed (scan 2026-10-27 modules, F4):
 * only a Limit Order Protocol `Order` for the settlement contract the swap approves, on the source chain, from this
 * account, selling exactly the swap's input of the source token. A `Permit*` or any other typed message a backend
 * chose — an allowance to anyone, signed off-chain — is refused.
 */
function assertTypedOrder(typedData: string, approvalAddress: string | undefined, e: {self: string; token: string | undefined; amount: string; chainId: number | null}): void {
  const fail = (why: string) => new Swap2ValidationError(`swap2: typed order refused — ${why}`, {reason: "policy_refused"});
  let parsed: unknown;
  try { parsed = JSON.parse(typedData); } catch { throw fail("the typed data is not JSON"); }
  if (!parsed || typeof parsed !== "object") throw fail("the typed data is not an object");
  const td = parsed as {domain?: {verifyingContract?: unknown}; types?: Record<string, unknown>; primaryType?: unknown; message?: Record<string, unknown>};
  const primary = td.primaryType;
  if (typeof primary !== "string" || !primary) throw fail("it names no primaryType");
  if (/^permit/i.test(primary)) throw fail(`${primary} is a token approval, not an order`);
  if (primary !== "Order") throw fail(`primaryType ${primary} is not an order this engine signs`);
  const fields = td.types?.Order;
  const has = (name: string, type: string) => Array.isArray(fields) && fields.some((f: {name?: unknown; type?: unknown} | null) => f?.name === name && f?.type === type);
  if (!has("maker", "address") || !has("makerAsset", "address") || !has("makingAmount", "uint256")) throw fail("the Order type has no maker / makerAsset / makingAmount");
  const verifying = td.domain?.verifyingContract;
  if (!approvalAddress || typeof verifying !== "string" || verifying.toLowerCase() !== approvalAddress.toLowerCase()) {
    throw fail(`verifyingContract ${String(verifying)} is not the settlement contract the swap approves`);
  }
  if (e.chainId !== null && (normalizeTypedDomain(td.domain) as {chainId?: unknown} | undefined)?.chainId !== e.chainId) throw fail("the domain chainId is not the source chain");
  const m = td.message ?? {};
  if (String(m.maker ?? "").toLowerCase() !== e.self.toLowerCase()) throw fail("the maker is not this account");
  if (!e.token || String(m.makerAsset ?? "").toLowerCase() !== e.token.toLowerCase()) throw fail("the makerAsset is not the source token");
  // uint256 fields come as decimal or 0x-hex strings (Omniston sends hex, live 2026-10-16).
  const raw = m.makingAmount;
  const making = typeof raw === "string" && /^(?:0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(raw) ? BigInt(raw) : typeof raw === "number" && Number.isSafeInteger(raw) ? BigInt(raw) : null;
  if (making === null || making !== BigInt(e.amount)) throw fail(`makingAmount ${String(raw)} is not the swap's ${e.amount}`);
}

export interface Swap2EngineConfig extends Swap2ProtocolConfig {
  /** Durable app-owned journal. When configured, each swap must supply a fresh operationId. */
  operationStore?: Swap2OperationStore;
  /** CAIP-2 of the chain the bound account lives on (the swap2 source). */
  fromChain: string;
  /** Progress observer, see {@link Swap2ExecutionPhase}. */
  onExecutionPhase?: (phase: Swap2ExecutionPhase, detail?: Swap2ExecutionPhaseDetail) => void;
  /** Explicit escape hatch for adapters that can prove chain binding elsewhere. */
  skipAccountChainCheck?: boolean;
  /** Optional account chain identity when the account does not expose a provider. */
  accountChain?: string;
  /**
   * Decodes a base64 BoC into a TON `Cell` for deposits that carry a cell body
   * (e.g. Omniston escrow payloads). The package deliberately does not depend on
   * `@ton/core`; the caller supplies e.g. `(b) => Cell.fromBase64(b)`. Without
   * it, cell-body deposits fail closed — a TON account treats a string body
   * as a TEXT COMMENT, which would strand the swap.
   */
  decodeTonBody?: (bocBase64: string) => unknown;
  /**
   * Provider-SERIALIZED legs (a swap aggregator's fully built Solana
   * transaction): how much native coin, in base units, the account may lose
   * on top of the swap input — rent for a destination token account, wrapped
   * SOL juggling, priority fees. Default 20 000 000 lamports (0.02 SOL).
   */
  serializedNativeAllowance?: bigint | number | string;
  /**
   * The most nanoTON a TON cell-body deposit may attach as gas: on top of the input for a native source, the whole
   * attached value for a jetton source (default 1 TON; live Omniston swaps attach 0.1–0.4). A build attaching more is
   * refused (scan 2026-10-27 modules, F7).
   */
  tonGasCeiling?: bigint | number | string;
  /**
   * The app's native-fee ceiling for a route. A route may charge native coin on top of the input (a bridge's messaging
   * fee, declared by the quote); the engine refuses a fee above its per-chain cap (0.005 ETH on Ethereum and on chains
   * without a row, 100 CELO on Celo, …). This hook is asked for every execution pass whose quote declares a native fee, before
   * that pass's review and approvals (once, unless the quote expires during an approval and the engine re-quotes: the
   * fresh quote is asked again; a refusal then revokes the allowance just granted):
   *
   * - a non-negative `bigint` is the cap for that execution, in place of the chain's own (higher or lower; `0n` refuses
   *   any fee). It may be at most {@link NATIVE_FEE_CEILING_MAX_MULTIPLE} × the chain's cap (`ctx.maxCeiling`);
   * - `undefined` keeps the chain's cap, exactly as without the hook;
   * - anything else (a number, a string, `null`, a Promise), a value above `ctx.maxCeiling`, or a throw refuses the
   *   execution (`Swap2ConfigurationError`). There is no answer that removes the cap. The option itself is a function or
   *   left out: any other value (`null` included) refuses every execution that declares a native fee.
   *
   * Route policy is the app's: match the provider, the destination and the intent id, and leave every other route to
   * the default. USDT0 Legacy Mesh into Tron (LayerZero eid 30420; its fee, 0.0053 ETH / 170 CELO on 2026-11-12 plus
   * the provider's 25 % headroom, is above the default caps):
   *
   * ```ts
   * const TRON_MESH = new Map([["eip155:1", 10n ** 16n], ["eip155:42161", 10n ** 16n], ["eip155:42220", 300n * 10n ** 18n]]);
   * nativeFeeCeiling: ({provider, intentId, fromChain, destChain}) =>
   *   provider === "usdt0" && destChain === "tron:728126428" && /^usdt0-mesh:\d+:30420(?:~|$)/.test(intentId)
   *     ? TRON_MESH.get(fromChain) // 0.01 ETH on Ethereum and Arbitrum, 300 CELO on Celo; other sources: the default
   *     : undefined
   * ```
   *
   * Only execution (`swap2()`) applies a native-fee cap: `quoteSwap2` and the router's route list do not check one, so
   * they list a route whose fee is above the cap, and its `swap2()` refuses it.
   */
  nativeFeeCeiling?: (ctx: Swap2NativeFeeCeilingContext) => bigint | undefined;
  /**
   * Review gate: called once the live quote is built and every payload/value
   * check has passed, BEFORE any approval or signature. It receives a copy of
   * exactly what will be signed; throwing (the user cancelled) aborts with
   * nothing sent. A quote that expires while the gate is open is refused
   * before the first approval. When the quote expires while the engine's own
   * approval is being mined, the engine re-quotes once; if the fresh quote
   * differs from the reviewed one (payload, gas, a worse output) the gate is
   * called again with `requoted: true`, and throwing then revokes the allowance.
   */
  reviewExecution?: (plan: Swap2ExecutionPlan) => Promise<void> | void;
  /**
   * Accept tokens the swap catalog does not list, named by their contract (EVM) or mint (Solana):
   * tokens the user added at their own risk. Off by default. The source token's decimals are read
   * with the account's `getTokenInfo` (a `fromTokenDecimals` that disagrees is refused); an account
   * without it must be given `fromTokenDecimals`. Only providers that trade any token (LI.FI,
   * Uniswap, Balancer, Fynd, Jupiter) quote them, and they have no USD value: the router cannot
   * judge their price, so show the user the amounts.
   */
  allowUnlistedTokens?: boolean;
  /**
   * What an ERC-20 swap does with an allowance already in place for its spender (README, "Approvals"); `swap2()`'s
   * second argument overrides it per execution ({@link Swap2ExecutionConfig}).
   *
   * - `"exact"` (default, the 0.17.0 behaviour): the allowance is set to exactly the input unless it already equals
   *   it (a Permit2 allowance covering the input is left as it is); a different one is overwritten in one approval
   *   (mainnet USDT: reset to 0 first) and, when the swap does not go out, revoked to 0.
   * - `"sufficient"`: an allowance that covers the input is used as it is — no approval, nothing raised or lowered,
   *   never revoked; the swap spends exactly the input from it, and the plan and the result say so
   *   (`reusedAllowance`). A smaller one is set to exactly the input as in `"exact"`, and when the swap does not go out
   *   it is put back to what it was (not to 0): only what this execution granted is taken back. One that cannot be
   *   read is refused before the review, nothing sent (`Swap2ExecutionError`, `upstream_unavailable`, when the read
   *   failed; `Swap2ConfigurationError` when the account has no `getAllowance`): whether the user's allowance covers
   *   the input is then unknown, and approving the input could lower it. A Permit2 spender keeps the `"exact"` rule
   *   for an unread allowance (approved to the input; a Permit2 allowance is never revoked).
   *
   * Pins, calldata checks, simulations and the gas and price checks are the same in both modes: the spender must still
   * be the route's pinned `approvalAddress`. CoW orders keep their own allowance target either way. What
   * `"sufficient"` gives up: under `"exact"` the token contract caps what the swap's call can pull at the input; with a
   * reused larger allowance that cap is the allowance, and that the call pulls only the input rests on the module's
   * own check of its calldata (README, "Approvals"). A provider that declares
   * {@link CrossChainProvider.exactAllowanceOnly} for the chain is held to `"exact"`.
   */
  allowanceReuse?: Swap2AllowanceReuse;
  /**
   * Whether an allowance this execution granted and did not spend is revoked (default `true`, the 0.17.0 behaviour):
   * the swap did not go out after the one re-quote on it, the second review was cancelled, a preflight or dry run
   * failed. `false` leaves it in place — no revoke transaction — and the error says what is left (`leftAllowance`, read
   * with {@link leftAllowanceOf}). The re-quote on a mined approval is unchanged. An allowance that was there before
   * the execution and that it did not replace is never revoked in any mode; a Permit2 allowance spent only by
   * signature transfer is left in place either way, as before. `swap2()`'s second argument overrides it. A provider
   * that declares {@link CrossChainProvider.exactAllowanceOnly} for the chain is held to `true`.
   */
  revokeUnspentApproval?: boolean;
}

/** See {@link Swap2EngineConfig.allowanceReuse}. */
export type Swap2AllowanceReuse = "exact" | "sufficient";

/** An ERC-20 allowance of this account an execution used or left behind. */
export interface Swap2Allowance {
  /** The ERC-20 contract. */
  token: string;
  /** Who may spend it: the route's pinned spender. */
  spender: string;
  /** In the token's base units. */
  amount: bigint;
  chainId?: number;
}

/**
 * `swap2()`'s second argument: the fee ceilings of {@link Swap2ProtocolConfig} plus this execution's approval policy,
 * which overrides the engine's ({@link Swap2EngineConfig.allowanceReuse}, {@link Swap2EngineConfig.revokeUnspentApproval}).
 */
export interface Swap2ExecutionConfig extends Swap2ProtocolConfig {
  allowanceReuse?: Swap2AllowanceReuse;
  revokeUnspentApproval?: boolean;
}

/** What `swap2()` returns: the core result, plus the allowance it spent from when it reused one. */
export interface Swap2EngineResult extends Swap2Result {
  /**
   * `allowanceReuse: "sufficient"` only: the allowance already in place that this swap spent its input from, as it
   * stood before the swap (no approval was sent).
   */
  reusedAllowance?: Swap2Allowance;
}

const LEFT_ALLOWANCE = "leftAllowance";

/**
 * With `revokeUnspentApproval: false`: the allowance a failed `swap2()` left in place — granted by that execution,
 * not spent, not revoked — read from the error it threw (its own `leftAllowance`). Undefined otherwise. Show it and
 * offer the revoke (an approvals screen).
 */
export function leftAllowanceOf(error: unknown): Swap2Allowance | undefined {
  if (!error || typeof error !== "object") return undefined;
  const left = (error as {[LEFT_ALLOWANCE]?: unknown})[LEFT_ALLOWANCE];
  if (!left || typeof left !== "object") return undefined;
  const {token, spender, amount, chainId} = left as Partial<Swap2Allowance>;
  if (typeof token !== "string" || typeof spender !== "string" || typeof amount !== "bigint") return undefined;
  return {token, spender, amount, ...(typeof chainId === "number" ? {chainId} : {})};
}

/**
 * The error a failed execution throws when it left an allowance: a NEW error carrying `leftAllowance`. The value that
 * was thrown is never modified — it may be an app's module-level sentinel (`const CANCELLED = new Error(…)` thrown by
 * `reviewExecution`), an account's or a venue's error, and a later swap that left nothing may throw it again.
 *
 * - An engine error (`Swap2Error` and its subclasses — `Swap2QuoteError`, `Swap2MaybeSentError`, …) comes back as a
 *   copy of the same class: a real `Error` with that prototype and the same own fields (message, name, code, reason,
 *   cause, hash, …), so `instanceof` and `refusalOf` answer as for the original.
 * - Anything else (an app's or an account's error, a string) is wrapped in a `Swap2ExecutionError` with the same text,
 *   the refusal reason it carries, and the value itself as `cause`.
 */
function withLeftAllowance(error: unknown, left: Swap2Allowance): Error {
  let out: Error | undefined;
  if (error instanceof Swap2Error) {
    const proto = Object.getPrototypeOf(error) as {constructor?: unknown} | null;
    const ctor = proto?.constructor;
    if (typeof ctor === "function" && (ctor as {prototype?: unknown}).prototype === proto) {
      try {
        // A real Error of the original's class, its constructor not run again: its own fields are copied below.
        const copy = Reflect.construct(Error, [], ctor) as Error;
        const own = Object.getOwnPropertyDescriptors(error) as Record<string, PropertyDescriptor>;
        delete own[LEFT_ALLOWANCE];
        // The stack is copied as a value: engines keep it behind an accessor that answers only for its own error.
        delete own.stack;
        Object.defineProperties(copy, own);
        let stack: unknown;
        try { stack = error.stack; } catch { stack = undefined; }
        if (typeof stack === "string") {
          try { Object.defineProperty(copy, "stack", {value: stack, writable: true, configurable: true}); } catch { /* the copy keeps its own */ }
        }
        out = copy;
      } catch {
        out = undefined;
      }
    }
  }
  if (!out) {
    let text = "swap2: the execution failed";
    try { text = error instanceof Error ? String(error.message) : String(error); } catch { /* keep the default text */ }
    out = new Swap2ExecutionError(text, {cause: error, ...refusalOf(error)});
  }
  Object.defineProperty(out, LEFT_ALLOWANCE, {value: Object.freeze({...left}), enumerable: true});
  return out;
}

/** One `swap2()` call's approval policy, and what it left behind (shared by its re-quote pass). */
interface ExecutionRun {
  reuse: Swap2AllowanceReuse;
  revokeUnspent: boolean;
  left?: Swap2Allowance;
}

/** The approval policy of one execution: its own config over the engine's, both checked. */
function executionRun(engine: Swap2EngineConfig, execution: Swap2ExecutionConfig | undefined): ExecutionRun {
  const pick = <K extends "allowanceReuse" | "revokeUnspentApproval">(key: K) =>
    execution?.[key] !== undefined ? execution[key] : engine[key];
  // Only a missing value means the default: null or any other value is refused, never read as "exact" / true.
  const reuseRaw: unknown = pick("allowanceReuse");
  const revokeRaw: unknown = pick("revokeUnspentApproval");
  const reuse = reuseRaw === undefined ? "exact" : reuseRaw;
  const revoke = revokeRaw === undefined ? true : revokeRaw;
  if (reuse !== "exact" && reuse !== "sufficient") throw new Swap2ConfigurationError(`swap2: allowanceReuse must be "exact" or "sufficient", not ${JSON.stringify(reuse)?.slice(0, 40) ?? typeof reuse}`);
  if (typeof revoke !== "boolean") throw new Swap2ConfigurationError(`swap2: revokeUnspentApproval must be a boolean, not ${typeof revoke}`);
  return {reuse, revokeUnspent: revoke};
}

/** What a TON cell body does, as the engine read it before signing (scan 2026-10-27 modules, F13): its op, and the jetton transfer it is. */
export interface TonBodySummary {
  op: number | null;
  /** TEP-74 transfer from the account's own jetton wallet: amount, where it goes, where the excess returns, the TON forwarded. */
  jettonTransfer?: {amount: bigint; destination: string | null; responseDestination: string | null; forwardTon: bigint};
}

/** What `swap2()` is about to sign, handed to {@link Swap2EngineConfig.reviewExecution}. */
export interface Swap2ExecutionPlan {
  provider: string;
  routeId?: string;
  fromChain: string;
  destChain: string;
  destToken: string;
  recipient: string;
  refundAddress: string;
  sourceAmount: bigint;
  destAmount: bigint;
  minDestAmount: bigint;
  feeUsd: number;
  etaSeconds: number | null;
  validUntilMs: number;
  /** ERC-20 approvals sent first, in order (USDT on Ethereum resets to 0 first). */
  approvals: {token: string; spender: string; amount: bigint; chainId?: number}[];
  /**
   * CoW Protocol: EIP-2612 permits signed instead of an approval transaction (no gas). The allowance is
   * granted when the order settles, through the order's pre-hook; the order then signed is the reviewed
   * one with another `appData` (the hash that commits to the hook).
   */
  permits?: {token: string; spender: string; amount: bigint; deadline: number; chainId?: number}[];
  /**
   * `allowanceReuse: "sufficient"` only: the allowance already in place that covers the input, so `approvals` is empty
   * and the swap spends exactly `sourceAmount` from it ("using your approval for 500 000 FOLD"). `amount` is what it
   * stands at now.
   */
  reusedAllowance?: Swap2Allowance;
  /**
   * `true` on a second review: the first quote expired while its approval was being mined, and
   * the fresh one differs from what was reviewed (another payload, a worse output). The allowance
   * is already in place, so `approvals` is empty; cancelling revokes it.
   */
  requoted?: true;
  /** The source leg exactly as the account will receive it. */
  source:
    | {kind: "call"; to: string; data?: string; value: bigint; chainId?: number; gasLimit?: bigint; memo?: string; memoEncoding?: "utf8" | "hex"; cellBody?: boolean; cellBodyDecoded?: TonBodySummary;
        /**
         * Permit2 signature-transfer swaps: the EIP-712 `PermitTransferFrom` (JSON, rebuilt locally from the checked
         * values) the account signs right before this call. The call goes out as `data` followed by
         * `uint256(signature length)` and the signature — the only bytes sent beyond what is shown here.
         */
        permit2Transfer?: string}
    | {kind: "token-transfer"; token: string; recipient: string; amount: bigint; memo?: string; memoEncoding?: "utf8" | "hex"}
    | {kind: "serialized"; serializedTx: string}
    | {kind: "typed-order"; typedData: string};
}

export interface Swap2RecoveryOptions {
  /** New, app-owned journal key for this explicit recovery attempt. */
  operationId: string;
  /** Maximum native value attached to the call; wallet gas policies apply separately. */
  maxNativeValue: bigint;
  /** Required review gate. Throw to cancel without a signature. */
  review: (quote: Readonly<RecoveryQuote>) => Promise<void> | void;
}

export interface Swap2ResumeResult {
  operation: Swap2Operation;
  id?: string;
  status: IntentStatus | {state: "unknown"};
}

/**
 * What a provider-serialized transaction is allowed to do with the bound
 * account's balances; derived from the validated quote and handed to the
 * account's `sendSerializedTransaction` hook, which must prove it (simulate
 * with post-state balances) before signing. Amounts are base-unit strings.
 */
export interface SerializedExecutionExpectation {
  /** Most native coin the account may lose, fee excluded: swap input (native source) + allowance. */
  maxValueOut: string;
  /** Same-chain swaps: the token the account must receive and the quoted minimum (zero address = native). */
  tokenIn?: {token: string; minAmount: string};
  /** Token sources: the token the account may send and the exact swap input. */
  source?: {token: string; maxAmount: string};
  /**
   * Bridges: the destination chain (CAIP-2) and the reviewed recipient there. Value leaving the account may only go into
   * the bridge (plus the provider's declared fee), and a bridge instruction whose recipient the account can read must
   * name this one; an account that cannot prove where the funds go refuses the transaction. The engine also names the
   * reviewed destination token (zero address = native), the quoted minimum in its base units with its decimals (the
   * catalog's, else the caller's verified `toTokenDecimals`; never the quote's alone), and the slippage the plan allows, so a bridge
   * order's own token and minimum can be held to them.
   * Set on every cross-chain serialized leg. A Solana account maps the whole expectation with wallet-solana's
   * `serializedGuardFromExecution`; a hand mapping that drops `bridgeOut` leaves the leg checked against the SOL ceiling only.
   */
  bridgeOut?: {destChain: string; recipient: string; destToken: string; minAmountOut: string; destDecimals?: number; slippageBps?: number};
}

const DEFAULT_SERIALIZED_NATIVE_ALLOWANCE = 20_000_000n;
const DEFAULT_TON_GAS_CEILING = 1_000_000_000n;
const JETTON_TRANSFER_OP = 0x0f8a7ea5;

/** A TON cell body read as a TEP-74 jetton transfer, duck-typed over the Cell `decodeTonBody` returned (@ton/core); null when it is not one. */
function readTonBody(cell: unknown): TonBodySummary {
  type Slice = {loadUint(n: number): number; loadUintBig(n: number): bigint; loadCoins(): bigint; loadAddress(): unknown; loadMaybeAddress(): unknown; loadMaybeRef(): unknown};
  let s: Slice;
  try { s = (cell as {beginParse(): Slice}).beginParse(); } catch { return {op: null}; }
  let op: number;
  try { op = s.loadUint(32); } catch { return {op: null}; }
  if (op !== JETTON_TRANSFER_OP) return {op};
  try {
    s.loadUintBig(64); // query_id
    const amount = s.loadCoins();
    const destination = tonRawAddress(s.loadAddress());
    const response = s.loadMaybeAddress();
    s.loadMaybeRef(); // custom_payload
    const forwardTon = s.loadCoins();
    return {op, jettonTransfer: {amount, destination, responseDestination: response == null ? null : tonRawAddress(response), forwardTon}};
  } catch {
    return {op};
  }
}

/**
 * A bound wallet account, accepted opaquely: the write surface we need is
 * reached through {@link Swap2Signer}. Passing `undefined` builds a quote-only
 * protocol (no `swap2()` execution).
 */
export type Swap2Account = unknown;

/** Minimal write surface we need off the bound account to send the leg. */
interface Swap2Signer {
  getAddress(): Promise<string> | string;
  sendTransaction(tx: {
    to?: string;
    data?: string;
    value?: bigint;
    chainId?: number;
    gasLimit?: bigint;
    /** TON message body: a text comment (string) or a decoded Cell. */
    body?: string | unknown;
    /** Tron: swap memo the account must place in `raw_data.data`. */
    memo?: string;
    /** Tron: 'hex' = `memo` is a binary payload in 0x-hex (default 'utf8'). */
    memoEncoding?: "utf8" | "hex";
  }): Promise<{hash?: string}>;
  /** The account's token-transfer surface, used by TON/Solana/Tron accounts. */
  transfer?: (options: {
    token: string;
    recipient: string;
    amount: bigint;
    /** Tron TRC-20: memo in `raw_data.data` next to the TriggerSmartContract. */
    memo?: string;
    /** Tron: 'hex' = `memo` is a binary payload in 0x-hex (default 'utf8'). */
    memoEncoding?: "utf8" | "hex";
  }) => Promise<{hash?: string}>;
  signTypedData?: (args: {domain: unknown; types: unknown; primaryType?: string; message: unknown}) => Promise<string>;
  /** TON: this account's jetton wallet for a jetton master — a jetton-source cell body must be sent to it. */
  getJettonWalletAddress?: (token: string) => Promise<unknown>;
  /**
   * Execute a provider-built transaction the account cannot rebuild (a swap
   * aggregator's serialized Solana tx). The account owns the proof: it must
   * refuse anything beyond `expect` before signing. Behind the kit's policies it also receives
   * `{ maxFee }` (the policy fee cap), to hold the transaction it signs to.
   */
  sendSerializedTransaction?: (serializedTx: string, expect: SerializedExecutionExpectation, options?: {maxFee?: bigint | number}) => Promise<{hash?: string}>;
  /**
   * Wait until a transaction this account sent is INCLUDED (and succeeded).
   * Used between an ERC-20 approval and the deposit that spends it: a signer
   * that returns on broadcast leaves the deposit's gas estimate looking at a
   * block where the allowance is still zero (or, for USDT's approve(0) →
   * approve(n) dance, still non-zero) — "execution reverted" before any
   * funds move. Accounts without it keep the fire-and-forget behaviour.
   */
  waitForTransaction?: (hash: string) => Promise<void>;
  /**
   * Current ERC-20 allowance of this account for `spender`. With it the
   * engine sends only the approvals the chain needs: none when the exact
   * allowance is already live, a single approve(n) for mainnet USDT when the
   * current allowance is 0 (its reset rule only bites non-zero → non-zero).
   * Without it (or when the read fails) the engine assumes the worst and
   * resets USDT every time.
   */
  getAllowance?: (token: string, spender: string) => Promise<bigint | number | string>;
  /** EVM gas pre-check before approvals: native balance and a fee upper bound per tx. */
  getBalance?: () => Promise<bigint | number | string>;
  /**
   * A fee upper bound for the transaction (gas × fee cap). `gas`: the gas units that fee prices — the transaction's own
   * `gasLimit`, else the account's estimate of it (wallet-evm reports it). An `ownGasEstimate` call's limit is built on
   * that estimate; an account that leaves `gas` out keeps such calls on its own estimate (no limit passed).
   */
  quoteSendTransaction?: (tx: {to: string; data?: string; value?: bigint; chainId?: number; gasLimit?: bigint}) => Promise<{fee: bigint; gas?: bigint}>;
  /** CAIP-2 id of a @anywalletkit/core account. */
  chain?: string;
  getChainId?: () => Promise<number | bigint> | number | bigint;
  getNetwork?: () => Promise<{chainId?: number | bigint} | string> | {chainId?: number | bigint} | string;
  chainId?: number | bigint;
  _provider?: {getNetwork?: () => Promise<{chainId?: number | bigint}>};
  provider?: {getNetwork?: () => Promise<{chainId?: number | bigint}>};
}

/**
 * An exact allowance the first execution pass mined before its quote
 * expired — or before a dry run of the swap failed — handed to the re-quote
 * pass (SDK-128). The pass that adopts it owns its cleanup; until then the
 * first pass revokes on any failure.
 */
interface CarriedAllowance {
  journal?: Swap2OperationJournal;
  provider: string;
  routeId?: string;
  token: string;
  spender: string;
  amount: bigint;
  /** What the re-quote pass does with it when it cannot spend it: revoke it, or (revokeUnspentApproval: false) leave it. */
  revoke: () => Promise<void>;
  /** The real revoke, whatever `revoke` does: for a signed order whose registration answer was lost. */
  revokeNow: () => Promise<void>;
  /** The first pass spent it through Permit2 as a signature transfer only: it is not revoked on failure (see executeSwap2). */
  signatureTransferOnly: boolean;
  adopted: boolean;
  /** What the first pass's `reviewExecution` approved; the re-quote is reviewed again if it differs. */
  reviewed?: Swap2ExecutionPlan;
}

/** An `ownGasEstimate` call that goes out with an explicit limit, and the venue's own gas figure when it gave a valid one. */
interface ExplicitGas {
  venueGas?: bigint;
  /** The chain's ceiling ({@link ownGasLimitMax}). */
  maxLimit: bigint;
}

/** Gas units an account reported (`quoteSendTransaction`'s `gas`): a positive bigint or safe integer; undefined otherwise. */
function gasUnitsOf(gas: unknown): bigint | undefined {
  if (typeof gas === "bigint") return gas > 0n ? gas : undefined;
  return typeof gas === "number" && Number.isSafeInteger(gas) && gas > 0 ? BigInt(gas) : undefined;
}

/** {@link ownGasLimit} of the account's estimate and the venue's figure, refused above the chain's {@link ownGasLimitMax}. */
function cappedOwnGasLimit(estimate: bigint, explicit: ExplicitGas): bigint {
  const limit = ownGasLimit(estimate, explicit.venueGas);
  if (limit > explicit.maxLimit) {
    const from = [...(estimate > 0n ? [`the account's estimate ${estimate}`] : []), ...(explicit.venueGas !== undefined ? [`the venue's ${explicit.venueGas}`] : [])].join(", ");
    throw new Swap2ExecutionError(`swap2: the swap would need a gas limit of ${limit} (${from}, × 1.3 + 100000), above the ${explicit.maxLimit} this engine sends on this chain — refused, the swap was not sent`, {reason: "policy_refused"});
  }
  return limit;
}

/**
 * What a reviewer committed to, minus what a re-quote may refresh without asking again: the
 * timing, fee estimate and ETA, the approvals (already mined), and the expected output, which is
 * compared separately (only a worse one asks again).
 */
function reviewedIdentity(plan: Swap2ExecutionPlan): string {
  const {feeUsd: _fee, etaSeconds: _eta, validUntilMs: _valid, approvals: _approvals, destAmount: _dest, requoted: _requoted, ...pinned} = plan;
  return JSON.stringify(pinned, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
}

/** Swap2 status ids are `awk1.<provider>.<intent>[.<sourceTxHash>]` (URI-encoded segments). */
export const SWAP2_ID_PREFIX = "awk1";

/** Versioned provider/intent/source-hash id for durable status tracking. */
/**
 * `awk1.<provider>.<intentId>[.<sourceTxHash>[.<destTxHash>[.ok]]]`. The destination claim's hash
 * rides in the id `claimSwap2` returns, and `.ok` after it when the account saw the claim included
 * and succeed: a provider without a destination RPC can take that as the delivery (round 3, M27).
 */
const CONFIRMED_SEGMENT = "ok";
function encodeId(provider: string, intentId: string, sourceTxHash?: string, destTxHash?: string, destTxConfirmed = false): string {
  // encodeURIComponent leaves "." unescaped, which would shift decodeId's
  // split — escape it explicitly so segments are dot-safe.
  const enc = (v: string) => encodeURIComponent(v).replace(/\./g, "%2E");
  const dest = destTxHash != null ? [destTxHash, ...(destTxConfirmed ? [CONFIRMED_SEGMENT] : [])] : [];
  const parts = [provider, intentId, ...(sourceTxHash != null ? [sourceTxHash, ...dest] : [])];
  return `${SWAP2_ID_PREFIX}.${parts.map(enc).join(".")}`;
}
function decodeId(id: string): {provider: string; intentId: string; sourceTxHash?: string; destTxHash?: string; destTxConfirmed?: true} {
  try {
    if (!id.startsWith(`${SWAP2_ID_PREFIX}.`)) throw new Error("unsupported id version");
    const parts = id.slice(SWAP2_ID_PREFIX.length + 1).split(".");
    if (parts.length < 2 || parts.length > 5 || !parts[0] || !parts[1]) throw new Error("invalid id shape");
    const provider = decodeURIComponent(parts[0]);
    const intentId = decodeURIComponent(parts[1]);
    const sourceTxHash = parts[2] ? decodeURIComponent(parts[2]) : undefined;
    const destTxHash = parts[3] ? decodeURIComponent(parts[3]) : undefined;
    if (!/^[A-Za-z0-9_-]+$/.test(provider) || !intentId || (parts[2] !== undefined && !sourceTxHash) || (parts[3] !== undefined && !destTxHash)) {
      throw new Error("invalid id contents");
    }
    if (parts[4] !== undefined && parts[4] !== CONFIRMED_SEGMENT) throw new Error("invalid id contents");
    return {provider, intentId, ...(sourceTxHash ? {sourceTxHash} : {}), ...(destTxHash ? {destTxHash} : {}), ...(parts[4] !== undefined ? {destTxConfirmed: true as const} : {})};
  } catch {
    throw new Swap2ValidationError("swap2: malformed swap2 status id");
  }
}

async function readAccountChain(signer: Swap2Signer, configured?: string): Promise<string | number | bigint | undefined> {
  if (configured) return configured;
  // @anywalletkit/core accounts carry their CAIP-2 id directly.
  if (typeof signer.chain === "string" && signer.chain && !signer.chain.endsWith(":unknown")) return signer.chain;
  if (typeof signer.getChainId === "function") return await signer.getChainId();
  if (typeof signer.getNetwork === "function") {
    const network = await signer.getNetwork();
    return typeof network === "string" ? network : network?.chainId;
  }
  if (signer.chainId != null) return signer.chainId;
  for (const provider of [signer._provider, signer.provider]) {
    if (provider?.getNetwork) {
      const network = await provider.getNetwork();
      if (network?.chainId != null) return network.chainId;
    }
  }
  return undefined;
}

/** CAIP-2 → the coarse VM family Swap2SupportedChain.type expects. */
function chainType(caip2: string): string {
  const ns = caip2.split(":")[0] ?? "";
  if (ns === "eip155") return "evm";
  if (ns === "solana") return "svm";
  if (ns === "tron") return "tvm";
  if (["bitcoin", "litecoin", "doge", "bch", "zcash"].includes(ns)) return "utxo";
  return ns;
}

/**
 * The wallet packages name non-EVM chains by genesis hash (CAIP-2 proper:
 * `account.chain` of a Solana account is `solana:5eykt…`), while the swap2
 * catalog and every provider use the short ids. The engine takes either.
 */
export const SWAP2_CHAIN_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": "solana:mainnet",
  "tron:0x2b6653dc": "tron:728126428",
  "bip122:000000000019d6689c085ae165831e93": "bitcoin:mainnet",
});
/** The swap2 id for `chain` (itself when it has no alias). */
export const swap2ChainId = (chain: string): string => SWAP2_CHAIN_ALIASES[chain] ?? chain;

/** Normalize a `toChain` (number chainId | CAIP-2 | numeric string) to CAIP-2. */
function toCaip2(chain: string | number | undefined, fallback: string): string {
  if (chain == null || chain === "") return fallback;
  if (typeof chain === "number") {
    if (!Number.isSafeInteger(chain) || chain <= 0) throw new Swap2ValidationError("swap2: chain id must be a positive safe integer");
    return `eip155:${chain}`;
  }
  if (/^\d+$/.test(chain)) {
    const id = Number(chain);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Swap2ValidationError("swap2: chain id must be a positive safe integer");
    return `eip155:${id}`;
  }
  if (!/^[a-z0-9]{3,8}:[-_A-Za-z0-9]{1,32}$/.test(chain)) {
    throw new Swap2ValidationError("swap2: chain must be a valid CAIP-2 identifier");
  }
  return swap2ChainId(chain);
}

/** An empty token ref would resolve to the native coin (round 3, M25): it is refused instead. */
function nonEmptyRef(ref: string, side: string): string {
  if (typeof ref !== "string" || ref.trim() === "") throw new Swap2ValidationError(`swap2: ${side} token must not be empty (pass the symbol or the contract address)`);
  return ref;
}

/** Resolve a token ref (symbol OR on-chain address) to the engine's symbol. */
function toSymbol(caip2: string, ref: string): string {
  nonEmptyRef(ref, "source");
  const byToken = ref.startsWith("0x") || ref.length > 20 ? ccAssetByToken(caip2, ref) : undefined;
  if (byToken) return byToken.symbol;
  if (ccAsset(caip2, ref)) return ref; // already a symbol we know
  return ref;
}

/** Resolve a dest token ref to the engine's dest address (zero = native). */
function toDestAddress(caip2: string, ref: string, allowUnlisted = false): string {
  nonEmptyRef(ref, "destination");
  if (ref.startsWith("0x")) return ref;
  const asset = ccAssetByToken(caip2, ref) ?? ccAsset(caip2, ref);
  if (!asset) {
    if (allowUnlisted && isTokenAddress(caip2, ref)) return ref;
    throw new Error(`swap2: unknown destination token '${ref}' on ${caip2}`);
  }
  return asset.contract ?? ZERO;
}

function snapshotOptions(options: Swap2Options): Swap2Options {
  return Object.freeze({...options});
}

function snapshotConfig(config?: Swap2ProtocolConfig): Swap2ProtocolConfig | undefined {
  return config ? Object.freeze({...config}) : undefined;
}

function snapshotQuote<T extends Quote>(quote: T): T {
  return Object.freeze({
    ...quote,
    ...(quote.txRequest ? {txRequest: Object.freeze({...quote.txRequest})} : {}),
    ...(quote.providerData ? {providerData: Object.freeze({...quote.providerData})} : {}),
    ...(quote.fees ? {fees: Object.freeze(quote.fees.map((fee) => Object.freeze({...fee})))} : {}),
  }) as T;
}

function exactPositiveAmount(value: number | bigint, name: string): bigint {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Swap2ValidationError(`swap2: ${name} must be a positive safe integer or bigint`);
    }
    return BigInt(value);
  }
  if (value <= 0n) throw new Swap2ValidationError(`swap2: ${name} must be a positive safe integer or bigint`);
  return value;
}

/**
 * floor(x × scale) that forgives binary representation error: a caller's
 * 0.0029 is 29 bps, though 0.0029 × 10 000 is 28.999…96 in floating point
 * (573 of the 10 001 whole-bps decimals land one short with a plain floor).
 */
function floorScaled(x: number, scale: number): number {
  const v = x * scale;
  const nearest = Math.round(v);
  return Math.abs(v - nearest) < 1e-6 ? nearest : Math.floor(v);
}

function callerConstraints(options: Swap2Options): {minAmountOut?: bigint; slippageBps?: number} {
  let minAmountOut: bigint | undefined;
  if (options.minAmountOut !== undefined) {
    try {
      minAmountOut = BigInt(options.minAmountOut);
    } catch {
      throw new Error("swap2: minAmountOut must be a positive integer");
    }
    if (minAmountOut <= 0n) throw new Error("swap2: minAmountOut must be a positive integer");
  }
  let slippageBps: number | undefined;
  if (options.slippage !== undefined) {
    if (!Number.isFinite(options.slippage) || options.slippage < 0 || options.slippage >= 1) {
      throw new Error("swap2: slippage must be a finite decimal in [0, 1)");
    }
    // Providers accept whole bps. Round down so their on-chain/API tolerance
    // can never be wider than the caller requested; the exact decimal is also
    // checked against the returned quote below.
    slippageBps = floorScaled(options.slippage, 10_000);
  }
  return {
    ...(minAmountOut !== undefined ? {minAmountOut} : {}),
    ...(slippageBps !== undefined ? {slippageBps} : {}),
  };
}

function assertQuoteConstraints(q: Quote, options: Swap2Options): void {
  const {minAmountOut} = callerConstraints(options);
  const nominal = BigInt(q.destAmount);
  const guaranteed = BigInt(q.minDestAmount);
  if (minAmountOut !== undefined && guaranteed < minAmountOut) {
    throw refusal("price_check_failed", `swap2: quoted minimum ${guaranteed} is below caller minAmountOut ${minAmountOut}`);
  }
  if (options.slippage !== undefined) {
    const scale = 1_000_000_000n;
    // The caller's slippage plus the providers' rounding (SLIPPAGE_ROUNDING_BPS), floored like
    // the providers compute their minimum (see validQuote).
    const permitted = BigInt(floorScaled(options.slippage, 1_000_000_000)) + BigInt(SLIPPAGE_ROUNDING_BPS) * 100_000n;
    const required = permitted >= scale ? 0n : (nominal * (scale - permitted)) / scale;
    if (guaranteed < required) {
      throw refusal("price_check_failed", `swap2: quote exceeds caller slippage (${options.slippage})`);
    }
  }
}

/** The bridge leg's reviewed terms for {@link SerializedExecutionExpectation.bridgeOut}. */
function bridgeOutOf(params: QuoteParams, q: Quote, toTokenDecimals: number | undefined): NonNullable<SerializedExecutionExpectation["bridgeOut"]> {
  // The catalog's decimals, else the app's verified `toTokenDecimals` for a token the catalog does not list. The quote's
  // own `destDecimals` is the provider's word: it never stands in alone (an account refuses a bridge order it cannot
  // hold to a minimum), and one that disagrees with the app's is refused.
  let decimals = resolveAsset(params.destChain, params.destToken)?.decimals;
  if (decimals === undefined && toTokenDecimals !== undefined) {
    if (q.destDecimals !== undefined && q.destDecimals !== toTokenDecimals) {
      throw new Swap2ValidationError(`swap2: the quote's destDecimals ${q.destDecimals} do not match toTokenDecimals ${toTokenDecimals}`);
    }
    decimals = toTokenDecimals;
  }
  return {
    destChain: params.destChain, recipient: params.destAddress, destToken: params.destToken, minAmountOut: q.minDestAmount,
    ...(decimals !== undefined ? {destDecimals: decimals} : {}),
    ...(params.slippageBps !== undefined ? {slippageBps: params.slippageBps} : {}),
  };
}

function requireExecutionFloor(options: Swap2Options): void {
  if (options.minAmountOut === undefined) {
    throw new Error("swap2: swap2() requires caller-supplied minAmountOut");
  }
  callerConstraints(options);
}

function mapStatus(s: IntentStatus): Swap2StatusResult {
  const status: Swap2Status =
    s.state === "completed"
      ? "completed"
      : s.state === "action-required"
        ? "action-required"
        : s.state === "refund-pending"
          ? "refund-pending"
          : s.state === "partial"
            ? "partial"
            : s.state === "failed"
              ? "failed"
              : s.state === "refunded"
                ? "refunded"
                : s.state === "cancelled"
                  ? "cancelled"
                  : s.state === "expired"
                    ? "expired"
                    : "pending";
  return s.destTxHash
    ? {status, transactions: [{hash: s.destTxHash, type: "destination"}]}
    : {status};
}

/** `""` / whitespace → undefined: an empty input field names no address. */
function blankToUndefined(v: string | undefined): string | undefined {
  return typeof v === "string" && v.trim() === "" ? undefined : v;
}

/** The options with blank `recipient` / `refundAddress` dropped (they default to the account). */
function withoutBlankAddresses(o: Swap2Options): Swap2Options {
  const {recipient, refundAddress, ...rest} = o;
  const r = blankToUndefined(recipient);
  const f = blankToUndefined(refundAddress);
  return {...rest, ...(r !== undefined ? {recipient: r} : {}), ...(f !== undefined ? {refundAddress: f} : {})} as Swap2Options;
}

/**
 * Abstract swap2 protocol backed by the engine. Concrete subclasses bind
 * either a single provider (contribution-shaped) or the router (aggregator).
 */
export abstract class BaseSwap2Protocol extends Swap2Protocol {
  protected readonly fromChain: string;

  constructor(account: Swap2Account | undefined, config: Swap2EngineConfig) {
    const fromChain = toCaip2(config.fromChain, "");
    if (!fromChain) throw new Swap2ValidationError("swap2: fromChain is required");
    const configSnapshot = Object.freeze({...config, fromChain});
    super(account as never, configSnapshot);
    this.fromChain = fromChain;
  }

  /** Quote the route (single provider, or best across the router). */
  protected abstract resolveQuote(params: QuoteParams, provider?: string): Promise<Quote | null>;

  /** Why the last resolveQuote came back empty (venue names + reasons), or "".
   *  Rides inside the no-route error so execution failures are diagnosable
   *  from the surface that shows them. */
  protected noRouteDetail(_params?: QuoteParams): string {
    return "";
  }
  /**
   * Each venue's refusal behind the empty resolveQuote for `params` (the object it was given), classified where the
   * venue could (`Swap2RefusalReason`). Per call: overlapping quotes on one instance must not read each other's.
   */
  protected noRouteRefusals(_params?: QuoteParams): readonly Swap2Refusal[] {
    return [];
  }
  /** The engine's "no route available" for that call, carrying every venue's refusal and the reason they add up to. */
  private noRouteError(params: QuoteParams): Swap2QuoteError {
    const detail = this.noRouteDetail(params);
    const refusals = this.noRouteRefusals(params);
    return new Swap2QuoteError(`swap2: no route available for the requested pair${detail ? ` :: ${detail}` : ""}`, {...combinedRefusal(refusals), refusals});
  }
  /** Look up a provider by name to resume/track an in-flight swap2. */
  protected abstract providerFor(name: string): CrossChainProvider | undefined;
  /** Whether this protocol can route a chain at all (for support discovery). */
  protected abstract chainSupported(caip2: string): boolean;

  /** Report an execution phase; an observer that throws is ignored. */
  protected emitPhase(phase: Swap2ExecutionPhase, detail?: Swap2ExecutionPhaseDetail): void {
    const observer = (this._config as Swap2EngineConfig).onExecutionPhase;
    if (!observer) return;
    try {
      observer(phase, detail);
    } catch {
      /* diagnostics only */
    }
  }
  /** Runtime availability used by the public discovery methods. */
  protected protocolEnabled(): boolean { return true; }
  /** Pair-level capability used when discovery specifies both endpoints. */
  protected pairSupported(fromChain: string, toChain: string): boolean {
    return this.chainSupported(fromChain) && this.chainSupported(toChain);
  }

  private unlistedAllowed(): boolean {
    return (this._config as Swap2EngineConfig).allowUnlistedTokens === true;
  }

  /** The source asset the options name: the catalog's, or (allowUnlistedTokens) an unlisted one with its decimals. */
  protected sourceAsset(options: Swap2Options): CcAsset | undefined {
    const decimals = options.fromTokenDecimals;
    return resolveAsset(this.fromChain, toSymbol(this.fromChain, options.fromToken), {
      allowUnlisted: this.unlistedAllowed(),
      ...(decimals !== undefined ? {decimals} : {}),
    });
  }

  private readonly unlistedDecimals = new Map<string, number>();

  /**
   * Options ready to quote: with `allowUnlistedTokens`, an unlisted source token gets its decimals,
   * read from the chain through the account (cached per token) — a caller's `fromTokenDecimals` that
   * disagrees is refused. Listed tokens and every option otherwise pass through unchanged.
   */
  protected async prepareOptions(options: Swap2Options): Promise<Swap2Options> {
    if (!this.unlistedAllowed()) return options;
    const ref = toSymbol(this.fromChain, options.fromToken);
    if (resolveAsset(this.fromChain, ref) || !isTokenAddress(this.fromChain, ref)) return options;
    const key = ref.startsWith("0x") ? ref.toLowerCase() : ref;
    let decimals = this.unlistedDecimals.get(key);
    if (decimals === undefined) {
      const reader = this._account as {getTokenInfo?: (token: string) => Promise<{decimals: number}>} | undefined;
      if (typeof reader?.getTokenInfo !== "function") {
        if (options.fromTokenDecimals === undefined) {
          throw new Swap2ValidationError(`swap2: '${ref}' is not in the catalog — pass fromTokenDecimals, or use an account that can read token info`);
        }
        return options;
      }
      decimals = (await reader.getTokenInfo(ref)).decimals;
      this.unlistedDecimals.set(key, decimals);
    }
    if (options.fromTokenDecimals !== undefined && options.fromTokenDecimals !== decimals) {
      throw new Swap2ValidationError(`swap2: fromTokenDecimals ${options.fromTokenDecimals} does not match the token's ${decimals}`);
    }
    return snapshotOptions({...options, fromTokenDecimals: decimals});
  }

  /** Swap2Options → the engine's QuoteParams (exact-in only). */
  protected toParams(given: Swap2Options, dry: boolean): QuoteParams {
    const options = withoutBlankAddresses(given);
    if (options.fromTokenAmount == null) {
      throw new Swap2UnsupportedOperationError("swap2: exact-out swap2 is not supported by the engine");
    }
    const destChain = toCaip2(options.toChain, this.fromChain);
    const constraints = callerConstraints(options);
    const toDecimals = options.toTokenDecimals;
    if (toDecimals !== undefined && (!Number.isInteger(toDecimals) || toDecimals < 0 || toDecimals > 36)) {
      throw new Swap2ValidationError("swap2: toTokenDecimals must be whole decimals in 0..36");
    }
    const amountIn = exactPositiveAmount(options.fromTokenAmount, "fromTokenAmount");
    const source = this.sourceAsset(options);
    const params: QuoteParams = {
      ...(options.routeId !== undefined ? {routeId: options.routeId} : {}),
      sourceChain: this.fromChain,
      sourceToken: isUnlisted(source) ? source.contract : toSymbol(this.fromChain, options.fromToken),
      ...(isUnlisted(source) ? {sourceDecimals: source.decimals} : {}),
      destChain,
      destToken: toDestAddress(destChain, options.toToken, this.unlistedAllowed()),
      amountIn: amountIn.toString(),
      destAddress: options.recipient ?? "",
      dry,
      ...(constraints.minAmountOut !== undefined ? {minAmountOut: constraints.minAmountOut.toString()} : {}),
      ...(constraints.slippageBps !== undefined ? {slippageBps: constraints.slippageBps} : {}),
    };
    return options.refundAddress ? {...params, refundAddress: options.refundAddress} : params;
  }

  private async assertAccountChain(signer: Swap2Signer): Promise<void> {
    const config = this._config as Swap2EngineConfig;
    if (config.skipAccountChainCheck) return;
    const actual = await readAccountChain(signer, config.accountChain);
    if (actual == null) {
      throw new Error(`swap2: account chain identity is unavailable for ${this.fromChain}; set accountChain or explicitly opt out with skipAccountChainCheck`);
    }
    const expected = this.fromChain;
    const expectedId = expected.startsWith("eip155:") ? expected.slice("eip155:".length) : expected;
    const actualText = swap2ChainId(typeof actual === "string" ? actual : String(actual));
    const actualId = actualText.startsWith("eip155:") ? actualText.slice("eip155:".length) : actualText;
    if (actualId !== expectedId) {
      throw new Error(`swap2: account is bound to ${actualText}, but fromChain is ${expected}`);
    }
  }

  protected assertFeeConfig(config?: Swap2ProtocolConfig): void {
    const configured = {...(this._config as Swap2ProtocolConfig), ...(config ?? {})};
    for (const [name, value] of [["maxNetworkFeeBps", configured.maxNetworkFeeBps], ["maxProtocolFeeBps", configured.maxProtocolFeeBps]] as const) {
      if (value === undefined) continue;
      const bps = typeof value === "bigint" ? value : Number.isSafeInteger(value) ? BigInt(value) : -1n;
      if (bps < 0n || bps > 10_000n) throw new Swap2ConfigurationError(`swap2: ${name} must be an integer between 0 and 10000`);
    }
  }

  /**
   * Hold itemized fees to `maxNetworkFeeBps` / `maxProtocolFeeBps` of the input. Every fee of a capped type must be in
   * the source token (`sourceToken`, compared case-insensitively); with `sourceNative` (the source is the chain's native
   * coin) a fee in a provider's native spelling — "native", the zero address, 0xEeee…EEeE — counts as the source too.
   */
  protected assertFeeCaps(
    fees: readonly Swap2Fee[] | undefined,
    sourceAmount: bigint,
    sourceToken: string,
    config?: Swap2ProtocolConfig,
    sourceNative = false,
  ): void {
    this.assertFeeConfig(config);
    const configured = {...(this._config as Swap2ProtocolConfig), ...(config ?? {})};
    const caps = [
      ["network", configured.maxNetworkFeeBps],
      ["protocol", configured.maxProtocolFeeBps],
    ] as const;
    if (!caps.some(([, cap]) => cap !== undefined)) return;
    if (!fees) throw new Swap2FeeLimitError("swap2: fee caps require an itemized provider fee breakdown", {reason: "policy_refused"});
    const normalizedSource = sourceToken.toLowerCase();
    const inSource = (token: string): boolean => {
      const normalized = token.toLowerCase();
      return normalized === normalizedSource || (sourceNative && isNativeFeeToken(this.fromChain, normalized));
    };
    for (const [type, cap] of caps) {
      if (cap === undefined) continue;
      const matching = fees.filter((fee) => fee.type === type);
      if (matching.some((fee) => !inSource(fee.token))) {
        throw new Swap2FeeLimitError(`swap2: cannot apply ${type} fee cap across different fee tokens`, {reason: "policy_refused"});
      }
      const total = matching.reduce((sum, fee) => sum + fee.amount, 0n);
      const bps = typeof cap === "bigint" ? cap : BigInt(cap);
      if (total * 10_000n > sourceAmount * bps) {
        throw new Swap2FeeLimitError(`swap2: ${type} fee exceeds configured cap`, {reason: "policy_refused"});
      }
    }
  }

  protected assertQuoteFeeCaps(q: Quote, options: Swap2Options, config?: Swap2ProtocolConfig): void {
    const source = this.sourceAsset(options);
    if (!source) throw new Error(`swap2: unknown source token '${options.fromToken}' on ${this.fromChain}`);
    const token = source.contract ?? source.assetId;
    const fees = q.fees?.map((fee) => ({...fee, amount: BigInt(fee.amount)} as Swap2Fee));
    // No contract is the catalog's native coin (an unlisted token always has one).
    this.assertFeeCaps(fees, BigInt(q.sourceAmount), token, config, !source.contract);
  }

  protected toQuote(q: Quote, options: Swap2Options): Swap2Quote {
    // Never fabricate a zero-valued fee. Providers that expose base-unit fee
    // amounts map them precisely; otherwise the net guaranteed output remains
    // authoritative and the itemized list is honestly empty.
    const fees: Swap2Fee[] = (q.fees ?? []).map((fee) => ({
      type: fee.type,
      amount: BigInt(fee.amount),
      token: fee.token,
      included: fee.included,
      ...(fee.description ? {description: fee.description} : {}),
    }));
    return {
      ...(q.routeId !== undefined ? {routeId: q.routeId} : {}),
      fromTokenAmount: BigInt(q.sourceAmount),
      toTokenAmount: BigInt(q.destAmount),
      toTokenAmountMin: BigInt(q.minDestAmount),
      fees,
      ...(q.etaSeconds ? {estimatedDuration: q.etaSeconds} : {}),
      ...(q.validUntilMs ? {expiry: Math.floor(q.validUntilMs / 1000)} : {}),
    };
  }

  /** A frozen, validated copy of caller options (what every engine path works from). */
  protected snapshotOf(options: Swap2Options): Swap2Options {
    return snapshotOptions(options);
  }

  /** A dry route the auction already validated → the public quote, or null when the caller's floor / fee caps refuse it. */
  protected routeQuote(q: Quote, options: Swap2Options): Swap2Quote | null {
    try {
      assertQuoteConstraints(q, options);
      this.assertQuoteFeeCaps(q, options);
      return this.toQuote(q, options);
    } catch {
      return null;
    }
  }

  /**
   * Ask for a quote and check it against the request (amounts, slippage floor, fee ceilings in the
   * protocol config). Works on a read-only account.
   *
   * @throws {@link Swap2QuoteError} when no route answers, with the provider's own reason when it
   * gave one.
   */
  override async quoteSwap2(options: Swap2Options): Promise<Swap2Quote> {
    const snapshot = await this.prepareOptions(snapshotOptions(options));
    const params = this.toParams(snapshot, true);
    const q = await this.resolveQuote(params);
    if (!q) throw this.noRouteError(params);
    assertQuoteConstraints(q, snapshot);
    this.assertQuoteFeeCaps(q, snapshot);
    return this.toQuote(q, snapshot);
  }

  /**
   * Re-quote, check the quote, show it to `reviewExecution` when configured, send any approvals,
   * then sign and broadcast the source leg. An identical call already in flight on the same account
   * is refused.
   *
   * `config` takes the fee ceilings and this execution's approval policy (`allowanceReuse`, `revokeUnspentApproval`),
   * which overrides the engine's.
   *
   * @throws {@link Swap2ExecutionError} for a read-only account, {@link Swap2InFlightError} for a
   * double tap, {@link Swap2MaybeSentError} when the broadcast outcome is unknown (do not retry;
   * track `hash`). With `revokeUnspentApproval: false`, an error after an approval this execution
   * granted and did not spend carries it as `leftAllowance` ({@link leftAllowanceOf}).
   */
  override async swap2(options: Swap2Options, config?: Swap2ExecutionConfig): Promise<Swap2EngineResult> {
    const store = (this._config as Swap2EngineConfig).operationStore;
    if (!!store !== (options.operationId !== undefined)) throw new Swap2ConfigurationError("swap2: operationStore and operationId must be used together");
    // Account first: a read-only or missing account is refused before any option is
    // validated or any network call is made (SDK protocol conformance).
    const signerCandidate = this._account as Partial<Swap2Signer> | undefined;
    if (!signerCandidate || typeof signerCandidate.sendTransaction !== "function") {
      throw new Swap2ExecutionError("swap2: swap2() requires a signing account (read-only accounts can only quote)");
    }
    const snapshot = snapshotOptions(options);
    requireExecutionFloor(snapshot);
    // The approval policy is read once, before anything else happens, and holds for the re-quote pass too.
    const run = executionRun(this._config as Swap2EngineConfig, config);
    // A double tap re-quotes and would run a second complete swap: refuse it
    // while the identical call is still in flight on this account.
    const key = inFlightKey(this.fromChain, snapshot);
    const running = IN_FLIGHT.get(signerCandidate) ?? new Set<string>();
    if (running.has(key)) throw new Swap2InFlightError("swap2: an identical swap is already in progress on this account — wait for its result");
    running.add(key);
    IN_FLIGHT.set(signerCandidate, running);
    try {
      return await this.executeSwap2(signerCandidate as Swap2Signer, snapshot, config, run);
    } catch (error) {
      // revokeUnspentApproval: false — the allowance this execution granted and left in place is reported, not hidden.
      if (run.left) throw withLeftAllowance(error, run.left);
      throw error;
    } finally {
      running.delete(key);
    }
  }

  private async executeSwap2(signer: Swap2Signer, snapshot: Swap2Options, config: Swap2ProtocolConfig | undefined, run: ExecutionRun, carried?: CarriedAllowance): Promise<Swap2EngineResult> {
    const configSnapshot = snapshotConfig(config);
    this.assertFeeConfig(configSnapshot);
    await this.assertAccountChain(signer);
    // Refunds land on the SOURCE chain, so the only safe default is the bound
    // account's own address — never the recipient, which may be a dest-chain
    // address (a TON-source swap with an EVM recipient would otherwise hand the
    // provider an EVM string as the TON refund/trader wallet).
    const selfAddress = await signer.getAddress();
    // A blank field ("" from an empty input) is no address at all: this account, never a provider's placeholder (round 3, H8).
    const recipient = blankToUndefined(snapshot.recipient) ?? selfAddress;
    const refundAddress = blankToUndefined(snapshot.refundAddress) ?? selfAddress;
    const executionOptions = await this.prepareOptions(snapshotOptions({...snapshot, recipient, refundAddress}));
    // The signing account rides with the request: a provider whose deposit names its sender binds to it (QuoteParams.sender).
    const params: QuoteParams = {...this.toParams(executionOptions, false), ...(typeof selfAddress === "string" && selfAddress ? {sender: selfAddress} : {}), ...(carried?.routeId !== undefined ? {routeId: carried.routeId} : {})};
    const resolved = await this.resolveQuote(params, carried?.provider);
    if (!resolved) throw this.noRouteError(params);
    const q = snapshotQuote(resolved);
    if ((params.routeId !== undefined && q.routeId !== params.routeId) || (carried && (q.provider !== carried.provider || q.routeId !== carried.routeId))) {
      throw new Swap2QuoteError("swap2: the fresh quote changed the selected provider or route");
    }
    assertQuoteConstraints(q, executionOptions);
    this.assertQuoteFeeCaps(q, executionOptions, configSnapshot);

    const provider = this.providerFor(q.provider);
    if (!provider) throw new Error(`swap2: provider '${q.provider}' is not registered`);
    // A provider whose spender must not keep an allowance on this chain (`exactAllowanceOnly`: KyberSwap's generic-build
    // routers, whose owner key could spend one) is held to the defaults — exactly the input, revoked when unspent —
    // whatever this execution's approval options say. Asked only when an option departs from the defaults; a throw or
    // any answer but `false` counts as yes. The re-quote pass is the same provider on the same chain.
    if (run.reuse !== "exact" || !run.revokeUnspent) {
      let exactOnly = false;
      if (typeof provider.exactAllowanceOnly === "function") {
        try { exactOnly = provider.exactAllowanceOnly(this.fromChain) !== false; } catch { exactOnly = true; }
      }
      if (exactOnly) {
        run.reuse = "exact";
        run.revokeUnspent = true;
      }
    }
    let journal = carried?.journal;
    if (journal) await journal.requote(q.intentId);
    else if (snapshot.operationId !== undefined) {
      const store = (this._config as Swap2EngineConfig).operationStore!;
      journal = await Swap2OperationJournal.create(store, {
        id: snapshot.operationId, provider: q.provider, ...(q.routeId !== undefined ? {routeId: q.routeId} : {}),
        intentId: q.intentId, sourceChain: this.fromChain, sender: selfAddress,
        request: {sourceToken: params.sourceToken, destChain: params.destChain, destToken: params.destToken, recipient, refundAddress,
          amountIn: params.amountIn, minAmountOut: params.minAmountOut ?? "", slippageBps: String(params.slippageBps ?? "")},
      });
    }
    let providerEnabled = false;
    try { providerEnabled = provider.enabled(); } catch { /* fail closed below */ }
    if (!providerEnabled) throw refusal("policy_refused", `swap2: provider '${q.provider}' is disabled`);
    let unsigned: UnsignedTx = Object.freeze({...await provider.buildDeposit(q)});

    const serialized = unsigned.serializedTx !== undefined;
    if (serialized) {
      if (!unsigned.serializedTx) throw refusal("policy_refused", "swap2: provider returned an empty serialized transaction");
      if (unsigned.data !== undefined || unsigned.bodyBoc !== undefined || unsigned.typedData !== undefined || unsigned.memo !== undefined || unsigned.approvalAddress !== undefined) {
        throw refusal("policy_refused", "swap2: provider returned ambiguous execution payloads");
      }
      if (typeof signer.sendSerializedTransaction !== "function") {
        throw new Swap2ExecutionError(`swap2: ${this.fromChain} serialized execution requires account.sendSerializedTransaction`);
      }
    }
    if (unsigned.chain && unsigned.chain !== this.fromChain) {
      throw refusal("policy_refused", `swap2: provider transaction chain ${unsigned.chain} does not match ${this.fromChain}`);
    }
    if (unsigned.stateInitBoc !== undefined) {
      throw new Error("swap2: deposit requires a stateInit the generic account cannot attach");
    }
    // A remote build response is not a new authority. For ordinary calldata and
    // deposit-address providers the validated quote already commits every
    // execution field; require buildDeposit to reproduce it exactly.
    if (q.txRequest) {
      const tx = q.txRequest;
      const sameAddress = (a: string | undefined, b: string | undefined) =>
        a === b || (!!a && !!b && a.startsWith("0x") && b.startsWith("0x") && a.toLowerCase() === b.toLowerCase());
      if (
        !sameAddress(unsigned.to, tx.to ?? "") ||
        unsigned.data !== tx.data ||
        unsigned.value !== (tx.value ?? "0") ||
        unsigned.chainId !== tx.chainId ||
        unsigned.gasLimit !== tx.gasLimit ||
        unsigned.venueGas !== tx.venueGas ||
        !sameAddress(unsigned.approvalAddress, tx.approvalAddress) ||
        unsigned.serializedTx !== tx.serializedTx ||
        unsigned.permit2Transfer !== tx.permit2Transfer
      ) {
        throw refusal("policy_refused", "swap2: provider build does not match the validated quote transaction");
      }
    } else if (!unsigned.bodyBoc && !unsigned.typedData) {
      // A deposit-address quote commits the address and the memo only: the build may not add
      // calldata, a spender, a serialized transaction or a venue gas figure the quote never had (round 3, L15).
      if (!q.depositAddress || unsigned.to !== q.depositAddress || (unsigned.memo ?? null) !== q.depositMemo ||
        unsigned.data !== undefined || unsigned.approvalAddress !== undefined || unsigned.serializedTx !== undefined || unsigned.venueGas !== undefined) {
        throw refusal("vault_mismatch", "swap2: provider build does not match the validated quote deposit");
      }
    }
    const executionModels = [unsigned.data !== undefined, unsigned.bodyBoc !== undefined, unsigned.typedData !== undefined]
      .filter(Boolean).length;
    if (executionModels > 1 || (unsigned.memo !== undefined && (unsigned.bodyBoc !== undefined || unsigned.typedData !== undefined)) ||
      (unsigned.orderExtension !== undefined && unsigned.typedData === undefined)) {
      throw refusal("policy_refused", "swap2: provider returned ambiguous execution payloads");
    }
    if (unsigned.approvalAddress && !unsigned.data && !unsigned.typedData) {
      throw refusal("policy_refused", "swap2: approval is only valid for calldata or typed-order execution");
    }
    // A Permit2 signature transfer rides in the calldata of a quoted EVM call and nowhere else.
    if (unsigned.permit2Transfer !== undefined && (!q.txRequest || !unsigned.data || serialized || unsigned.memo !== undefined ||
      unsigned.typedData !== undefined || unsigned.bodyBoc !== undefined || !this.fromChain.startsWith("eip155:"))) {
      throw refusal("policy_refused", "swap2: provider returned ambiguous execution payloads");
    }
    // A remote stub's build that pays an address its backend named — a deposit address, a plain value send — skips
    // every pin below; it runs only on a stub the app opened to such routes (scan 2026-10-28, F9).
    if (provider.remote === true && provider.depositAddressRoutes !== true &&
      unsigned.data === undefined && unsigned.bodyBoc === undefined && unsigned.typedData === undefined && !serialized) {
      throw new Swap2ValidationError(`swap2: remote provider '${q.provider}' sends the input to ${unsigned.to}, an address its backend named, and the app did not allow deposit-address routes for it (remoteProvider depositAddressRoutes) — refused`, {reason: "policy_refused"});
    }
    // Memo'd deposits: TON carries it as the message body, Tron in
    // raw_data.data (both TRX and TRC-20 — bifrost reads that field for
    // either contract type). Every other chain would silently drop it.
    const tronSource = this.fromChain.startsWith("tron:");
    // NEAR: a NEP-141 `ft_transfer` carries `memo`; a native transfer cannot
    // (the account refuses a memo it would otherwise drop).
    const nearSource = this.fromChain.startsWith("near:");
    if (unsigned.memo && !this.fromChain.startsWith("ton:") && !tronSource && !nearSource) {
      throw new Error(`swap2: deposit memo execution is not implemented for ${this.fromChain}`);
    }
    if (unsigned.data !== undefined && !this.fromChain.startsWith("eip155:")) {
      throw new Error(`swap2: calldata execution is not implemented for ${this.fromChain}`);
    }
    // Cell-body deposits (Omniston escrow): the body MUST be decoded to a Cell —
    // a TON account renders a string body as a text comment, stranding the
    // swap. Fail closed unless the caller supplied `decodeTonBody`.
    let cellBody: unknown;
    if (unsigned.bodyBoc !== undefined) {
      if (!unsigned.bodyBoc) throw new Error("swap2: cell-body deposit has an empty body");
      if (!this.fromChain.startsWith("ton:")) {
        throw new Error(`swap2: cell-body execution is not implemented for ${this.fromChain}`);
      }
      const decode = (this._config as Swap2EngineConfig).decodeTonBody;
      if (!decode) {
        throw new Error("swap2: cell-body deposit needs config.decodeTonBody (e.g. Cell.fromBase64)");
      }
      cellBody = decode(unsigned.bodyBoc);
      if (cellBody == null) {
        throw new Error("swap2: config.decodeTonBody returned no Cell");
      }
    }
    if (unsigned.chainId !== undefined && this.fromChain.startsWith("eip155:") && String(unsigned.chainId) !== this.fromChain.slice("eip155:".length)) {
      throw refusal("policy_refused", `swap2: provider transaction chain ${unsigned.chainId} does not match ${this.fromChain}`);
    }

    // TOKEN-asset sources on deposit-address routes need token-transfer
    // semantics: a bare {to, value} would move the NATIVE coin with the
    // token's base-unit amount (audit C1 — e.g. USDT source via a 1Click
    // deposit address would have sent ETH wei). EVM sources are rewritten
    // into an ERC-20 transfer(depositAddress, amount); supported non-EVM
    // sources use the account's transfer() token surface below.
    let tokenId: string | undefined;
    // The deposit-address transfer the engine writes itself (source token, quoted amount, quoted deposit address).
    let engineTransfer = false;
    if (!unsigned.data && !unsigned.bodyBoc && !unsigned.typedData && !serialized) {
      const src = this.sourceAsset(executionOptions);
      if (src?.contract) {
        if (this.fromChain.startsWith("eip155:")) {
          engineTransfer = true;
          unsigned = {
            ...unsigned,
            to: src.contract,
            data: encodeFunctionData({
              abi: ERC20_TRANSFER_ABI,
              functionName: "transfer",
              args: [unsigned.to as `0x${string}`, BigInt(q.sourceAmount)],
            }),
            value: "0",
          };
        } else if (
          this.fromChain.startsWith("solana:") ||
          this.fromChain.startsWith("ton:") ||
          this.fromChain.startsWith("tron:") ||
          nearSource
        ) {
          // Solana SPL / TON jetton / Tron TRC-20 / NEAR NEP-141 source. These
          // accounts expose token movement through `transfer()`; their
          // `sendTransaction({to,value})` surface is a NATIVE transfer and does
          // not recognize custom token metadata.
          tokenId = src.contract;
        } else {
          throw new Error(
            `swap2: token deposit-address execution is not implemented for ${this.fromChain} — only cell-body/calldata providers can move non-native assets here`,
          );
        }
      }
    }

    // A TON jetton transfer carries the memo as its forward-payload comment: the
    // account's `transfer({memo})` surface places it there (TEP-74), exactly as
    // Tron puts it in raw_data.data and NEAR in the ft_transfer memo.
    const tonSource = this.fromChain.startsWith("ton:");
    if (tokenId && (cellBody !== undefined || (unsigned.memo !== undefined && !tronSource && !nearSource && !tonSource))) {
      throw new Error("swap2: token deposit with memo/cell payload is not implemented");
    }

    // Bind the value presented to the signer to the already validated quote.
    // Native deposits and the amount handed to transfer() must carry the exact
    // input amount; EVM token execution must never attach native value.
    const source = this.sourceAsset(executionOptions);
    if (!source) throw new Error(`swap2: unknown source token '${executionOptions.fromToken}' on ${this.fromChain}`);
    const executionValue = BigInt(unsigned.value);
    // The route a declared native fee is capped for: the app's nativeFeeCeiling sees it, the per-chain cap otherwise.
    const ceiling = (this._config as Swap2EngineConfig).nativeFeeCeiling;
    const feeRoute: NativeFeeRoute = {provider: q.provider, intentId: q.intentId, destChain: params.destChain, ...(ceiling !== undefined ? {ceiling} : {})};
    if (serialized) {
      // The native coin leaves through the serialized tx itself; `value` only
      // declares what the account may let it take: the input for a native
      // source, nothing for a token source.
      if (executionValue !== (source.contract ? 0n : BigInt(q.sourceAmount))) {
        throw refusal("policy_refused", "swap2: provider execution amount does not match the validated quote");
      }
    } else if (source.contract && this.fromChain.startsWith("eip155:")) {
      // Only a fee the sealed quote declared, and only up to the route's cap (the chain's, or the app's nativeFeeCeiling).
      const declared = declaredNativeFee(q, this.fromChain, feeRoute);
      if (executionValue !== declared) {
        throw refusal("policy_refused", declared === 0n
          ? "swap2: token execution attempted to attach native value"
          : `swap2: token execution value ${executionValue} does not match the quoted native fee ${declared}`);
      }
    } else if (!unsigned.typedData && !unsigned.bodyBoc && executionValue !== BigInt(q.sourceAmount) + declaredNativeFee(q, this.fromChain, feeRoute)) {
      throw refusal("policy_refused", "swap2: provider execution amount does not match the validated quote");
    }

    // A TON cell body is bound like every other build (scan 2026-10-27 modules, F7/F13/F18/F19): the TON it attaches is
    // the input (native source) plus gas up to `tonGasCeiling`; a jetton source's body is a TEP-74 transfer of exactly
    // the input from this account's own jetton wallet, its excess returning here. A remote stub's cell body also needs
    // the app's own validator (`remoteProvider` `verifyBuild`, e.g. Omniston's `omnistonVerifyBuild`).
    let tonBody: TonBodySummary | undefined;
    if (cellBody !== undefined) {
      const refuse = (why: string): never => { throw new Swap2ValidationError(`swap2: TON cell-body build refused — ${why}`, {reason: "policy_refused"}); };
      const raw = (this._config as Swap2EngineConfig).tonGasCeiling;
      const ceiling = raw === undefined ? DEFAULT_TON_GAS_CEILING : BigInt(raw);
      if (ceiling < 0n) throw new Swap2ConfigurationError("swap2: tonGasCeiling must be non-negative");
      if (provider.remote === true && provider.verifiesBuilds !== true) refuse("a remote provider's cell body needs the app's own validator (remoteProvider verifyBuild)");
      tonBody = readTonBody(cellBody);
      const input = BigInt(q.sourceAmount);
      if (source.contract) {
        if (executionValue > ceiling) refuse(`it attaches ${executionValue} nanoTON to a jetton transfer, more than the ${ceiling} gas ceiling`);
        const t = tonBody.jettonTransfer;
        if (!t) refuse("a jetton-source body must be a jetton transfer");
        if (t!.amount !== input) refuse(`the jetton transfer moves ${t!.amount}, not the swap's ${input}`);
        if (!t!.responseDestination || t!.responseDestination !== tonRawAddress(selfAddress)) refuse("the jetton transfer returns its excess to another wallet");
        if (t!.forwardTon >= executionValue) refuse("the jetton transfer forwards more TON than the message carries");
        const own = typeof signer.getJettonWalletAddress === "function" ? tonRawAddress(await signer.getJettonWalletAddress(source.contract)) : null;
        if (!own) refuse("the account cannot name its own jetton wallet (getJettonWalletAddress), so the target cannot be checked");
        if (tonRawAddress(unsigned.to) !== own) refuse(`it is sent to ${unsigned.to}, not this account's ${source.symbol ?? "source"} jetton wallet`);
      } else {
        if (executionValue < input || executionValue - input > ceiling) refuse(`it attaches ${executionValue} nanoTON for a ${input} input, more than the ${ceiling} gas ceiling on top`);
        // A remote native-source body goes to a contract the app pinned, when it pins any (DEX pools are too many to
        // pin: then the app's verifyBuild, required above, checks the target).
        const pinned = provider.remote === true ? [...(provider.callTargets?.(this.fromChain) ?? []), ...(q.depositAddress ? [q.depositAddress] : [])].map(tonRawAddress).filter((a): a is string => !!a) : [];
        if (pinned.length && !pinned.includes(tonRawAddress(unsigned.to) ?? "")) refuse(`remote provider '${q.provider}' sends it to ${unsigned.to}, which the app did not pin (remoteProvider callTargets)`);
      }
    }

    // The engine binds the build to the quote; also bind what the quote's own calldata hands out
    // (scan 2026-10-27 modules, F8/F9/F16). A token call may only move the SOURCE token, at most the
    // swap amount, to this account, the deposit address of a deposit-address route, or a declared
    // spender; operator and Permit2 approvals are never a swap's main call. For a remote provider the
    // addresses come only from the app's pins (`callTargets` / `spenders`): the backend that wrote
    // `to`, `approvalAddress` and `depositAddress` is not the authority over them. Aggregator calldata
    // (a LI.FI diamond, a THORChain router) is not decoded here — its target is pinned, and the
    // provider's own checks and the review screen cover what it does.
    const remote = provider.remote === true;
    const pins = (list: readonly string[] | undefined) => (list ?? []).filter((a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a)).map((a) => a.toLowerCase());
    const pinnedTargets = remote ? pins(provider.callTargets?.(this.fromChain)) : [];
    const pinnedSpenders = remote ? pins(provider.spenders?.(this.fromChain)) : [];
    if (remote && unsigned.approvalAddress && !pinnedSpenders.includes(unsigned.approvalAddress.toLowerCase())) {
      throw new Swap2ValidationError(`swap2: remote provider '${q.provider}' asks to approve ${unsigned.approvalAddress} on ${this.fromChain}, which the app did not pin as a spender (remoteProvider spenders) — refused`, {reason: "policy_refused"});
    }
    let gpv2: ReturnType<typeof assertGpv2Order> | undefined;
    let gpv2Expect: Gpv2OrderExpectation | undefined;
    if (unsigned.typedData !== undefined) {
      // The engine binds the domain, the maker and the input; the price, the receiver, the traits and the extension
      // are the provider's to check. A remote stub's order is signed only after the app's own validator ran on it
      // (`remoteProvider` `verifyBuild`, e.g. `omnistonVerifyBuild`), as for cell bodies (scan 2026-10-28, F6).
      if (remote && provider.verifiesBuilds !== true) {
        throw new Swap2ValidationError(`swap2: remote provider '${q.provider}' asks to sign a typed order, which needs the app's own validator (remoteProvider verifyBuild) — refused`, {reason: "policy_refused"});
      }
      const chainId = this.fromChain.startsWith("eip155:") ? Number(this.fromChain.slice("eip155:".length)) : null;
      if (isGpv2Order(unsigned.typedData)) {
        // A CoW Protocol order names its receiver, its price and its expiry in the signed struct itself: the
        // engine binds every field, not only the maker side.
        gpv2Expect = {self: selfAddress, token: source.contract ?? undefined, amount: q.sourceAmount, chainId, recipient, destToken: params.destToken, minDest: q.minDestAmount, now: Math.floor(Date.now() / 1000)};
        gpv2 = assertGpv2Order(unsigned.typedData, unsigned.approvalAddress, gpv2Expect);
        // Known before any approval is sent: an order nobody can sign must not cost an allowance transaction.
        if (typeof signer.signTypedData !== "function") throw new Swap2ExecutionError("swap2: a CoW order needs an account with signTypedData");
      } else {
        assertTypedOrder(unsigned.typedData, unsigned.approvalAddress, {self: selfAddress, token: source.contract ?? undefined, amount: q.sourceAmount, chainId});
      }
    }
    if (!gpv2 && (unsigned.permit !== undefined || unsigned.approvalAmount !== undefined)) {
      throw new Swap2ValidationError("swap2: a permit or an allowance target is only accepted with a CoW order — refused");
    }
    // Permit2 signature transfer (0x Settler): the engine binds what the account will sign — Permit2's own domain on
    // the source chain, the source token, exactly the input, the called contract as the only spender, a near deadline
    // — and signs the payload it REBUILT from those values, never the provider's object. The allowance goes to
    // Permit2 itself and to nothing else. What the calldata does with the pulled tokens (recipient, minimum) is the
    // provider's to check, and for a remote stub the app's own (`verifyQuote` / `verifyBuild`, enforced below).
    let permit2: Permit2Transfer | undefined;
    if (unsigned.permit2Transfer !== undefined) {
      const refuse = (why: string, reason: Swap2RefusalReason): never => { throw new Swap2ValidationError(`swap2: Permit2 transfer refused — ${why}`, {reason}); };
      if (!source.contract) refuse("a native-coin input has nothing to permit", "policy_refused");
      // The permitted token is the whole payment: no native value (a declared native fee included) rides along.
      if (executionValue !== 0n || (q.txRequest?.nativeFee !== undefined && q.txRequest.nativeFee !== "0")) refuse("it sends native coin along with the token sale", "policy_refused");
      if (!unsigned.approvalAddress || unsigned.approvalAddress.toLowerCase() !== PERMIT2_ADDRESS.toLowerCase()) refuse("the allowance it needs is not Permit2's", "vault_mismatch");
      permit2 = readPermit2Transfer(unsigned.permit2Transfer, {
        chainId: Number(this.fromChain.slice("eip155:".length)),
        token: source.contract!,
        amount: BigInt(q.sourceAmount),
        spender: unsigned.to,
      });
      if (unsigned.to.toLowerCase() === selfAddress.toLowerCase()) refuse("the spender is this account", "vault_mismatch");
      // The quote may not outlive the signature it carries.
      if (q.validUntilMs > Number(permit2.deadline.toString()) * 1000) refuse("the quote is valid for longer than its signature deadline", "policy_refused");
    }
    // The account's own gas estimate of the exact call, dry-run right before the broadcast: always for a Permit2 call,
    // and for every EVM call of a provider that declares `ownGasEstimate` (0x's native sales). The quoted gas limit is
    // the venue's — or a backend's — word, and is then neither shown as the limit nor sent.
    const ownGas = !!permit2 || (provider.ownGasEstimate === true && this.fromChain.startsWith("eip155:") && !serialized && !tokenId &&
      cellBody === undefined && unsigned.typedData === undefined && unsigned.memo === undefined);
    // An `ownGasEstimate` provider's call goes out with an explicit limit built on that estimate (`ownGasLimit`: × 1.3 +
    // 100 000, at least the venue's own figure, at most the chain's ownGasLimitMax) when the account reports the gas units it
    // estimated. A Permit2 call of a provider without the flag keeps the account's own estimate, as before.
    const explicitGas: ExplicitGas | undefined = ownGas && provider.ownGasEstimate === true
      ? {maxLimit: ownGasLimitMax(this.fromChain), ...(validVenueGas(unsigned.venueGas) ? {venueGas: BigInt(unsigned.venueGas)} : {})}
      : undefined;
    if (unsigned.data !== undefined && this.fromChain.startsWith("eip155:")) {
      const call = decodeCall({to: unsigned.to, data: unsigned.data, value: executionValue});
      // Calldata that is not hex bytes cannot be judged: refused, not passed as a plain call (scan 2026-10-27 modules F3).
      if (call.undecodable) throw new Swap2ValidationError("swap2: quote calldata is not hex bytes — refused", {reason: "policy_refused"});
      if (permit2 && (call.transfer || call.approval)) throw new Swap2ValidationError("swap2: Permit2 transfer refused — the call it rides in is a token call, not a swap", {reason: "policy_refused"});
      if (call.approval && call.approval.kind !== "erc20") {
        throw new Swap2ValidationError(`swap2: quote calldata is ${call.approval.kind === "operator" ? "an operator approval (setApprovalForAll)" : "a Permit2 approval"} — never a swap's main call; refused`, {reason: "policy_refused"});
      }
      if (call.transfer || call.approval) {
        // A token call: the token is the call's target.
        if (!source.contract || unsigned.to.toLowerCase() !== source.contract.toLowerCase()) {
          throw new Swap2ValidationError(`swap2: quote calldata (${call.method}) moves ${getAddress(unsigned.to)}, not the source token — refused`, {reason: "policy_refused"});
        }
        if (call.method === "transferFrom") throw new Swap2ValidationError("swap2: quote calldata pulls the source token with transferFrom — refused", {reason: "policy_refused"});
        const amount = call.transfer?.amount ?? call.approval?.amount ?? null;
        if (amount === null || amount > BigInt(q.sourceAmount)) {
          throw new Swap2ValidationError(`swap2: quote calldata (${call.method}) covers ${amount === null ? "an unlimited amount" : amount} of the source token, more than the swap's ${q.sourceAmount} — refused`, {reason: "policy_refused"});
        }
        const named = (call.transfer?.to ?? call.approval!.spender).toLowerCase();
        const allowed = engineTransfer
          ? [q.depositAddress]
          : remote
            ? [selfAddress, ...pinnedTargets, ...pinnedSpenders]
            : [selfAddress, q.depositAddress, unsigned.approvalAddress];
        if (!allowed.filter((a): a is string => !!a).map((a) => a.toLowerCase()).includes(named)) {
          throw new Swap2ValidationError(`swap2: quote calldata (${call.method}) names ${getAddress(named)}, which is not this account, the deposit address or ${remote ? "a spender the app pinned" : "the declared spender"} — refused`, {reason: "recipient_mismatch"});
        }
      } else if (remote && !pinnedTargets.includes(unsigned.to.toLowerCase())) {
        throw new Swap2ValidationError(`swap2: remote provider '${q.provider}' calls ${getAddress(unsigned.to)} on ${this.fromChain}, which the app did not pin as a call target (remoteProvider callTargets) — refused`, {reason: "policy_refused"});
      } else if (remote && provider.verifiesQuotes !== true && provider.verifiesBuilds !== true) {
        // A pinned contract executes whatever its arguments say — recipient, domain, minimum (scan 2026-10-30, F3): the
        // app's own decode of the call (the provider's `verifyQuote`, or `verifyBuild`) must have run on it.
        throw new Swap2ValidationError(`swap2: remote provider '${q.provider}' calls ${getAddress(unsigned.to)} with calldata the app does not check (remoteProvider verifyQuote / verifyBuild) — refused`, {reason: "policy_refused"});
      }
    }

    // ERC-20 calldata/typed-order routes need an exact allowance. Decide the
    // approvals now (the reviewer sees exactly what will be sent) but send
    // them only after every local payload/value check, so a malformed build
    // cannot leave an allowance behind before failing validation.
    const needsApproval = !!unsigned.approvalAddress && !!source.contract;
    const approvalAmount = needsApproval ? BigInt(executionOptions.fromTokenAmount!) : 0n;
    // CoW orders share one allowance per token: the target covers the account's other open orders too, an
    // allowance that already covers it is left alone, and cleanup puts back what was there instead of zero.
    let allowanceTarget = approvalAmount;
    if (unsigned.approvalAmount !== undefined) {
      const declared = /^(?:0|[1-9][0-9]{0,77})$/.test(unsigned.approvalAmount) ? BigInt(unsigned.approvalAmount) : null;
      if (!needsApproval || declared === null || declared < approvalAmount || declared >= 1n << 255n) {
        throw new Swap2ValidationError(`swap2: the allowance target ${unsigned.approvalAmount} is not a finite amount covering the swap's ${approvalAmount} — refused`);
      }
      allowanceTarget = declared;
    }
    let restoreAllowance = 0n;
    let resetBeforeRestore = false;
    const sameHex = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    let approvalAmounts: bigint[] = [];
    let revokeApproval: (() => Promise<void>) | undefined;
    // An allowance to canonical Permit2 that this execution spends only as a signature transfer (PermitTransferFrom,
    // 0x Settler) is not revoked after a failure: Permit2 moves nothing on it without a fresh signature per transfer,
    // and the revoke would cost a transaction and a wallet prompt, and the next such swap an approval again. Every
    // other spender is revoked as before, and so is a Permit2 allowance a pass would spend through Permit2's own
    // allowances (AllowanceTransfer: no `permit2Transfer` on the quote). Permit2 allowances the user signed earlier
    // to other spenders are theirs: this engine never signs one.
    const signatureTransferOnly = !!permit2 && (!carried || carried.signatureTransferOnly);
    const keep = async (): Promise<void> => {};
    // revokeUnspentApproval: false — an allowance this execution granted and did not spend stays where it is: no revoke
    // transaction, the execution reports it instead (`leftAllowance` on the error, see swap2()). A carried allowance's
    // `revoke` is then this, from the pass that granted it.
    const txChainId = unsigned.chainId !== undefined ? {chainId: unsigned.chainId} : {};
    const leave = (token: string, spender: string, amount: bigint) => async (): Promise<void> => { run.left = {token, spender, amount, ...txChainId}; };
    const revokedNote = (kept: boolean, allowance = "the allowance") => kept
      ? "the Permit2 allowance was left in place (it moves nothing without a new signature)"
      : run.revokeUnspent ? `${allowance} was revoked` : `${allowance} was left in place (revokeUnspentApproval: false)`;
    if (carried && !needsApproval) {
      // The fresh quote no longer spends through an allowance: the one the
      // first pass mined would outlive this swap with nobody to revoke it.
      carried.adopted = true;
      if (!carried.signatureTransferOnly || !run.revokeUnspent) await carried.revoke().catch(() => {});
      throw new Swap2QuoteError(`swap2: the fresh quote no longer spends through an allowance — aborted, ${revokedNote(carried.signatureTransferOnly)}`, {reason: "policy_refused"});
    }
    // allowanceReuse "sufficient": the live allowance that covers the input and is spent as it stands (no approval).
    let reused: bigint | undefined;
    if (needsApproval && carried) {
      // Re-quote pass: the allowance must fit the fresh quote exactly;
      // otherwise it is revoked and the swap aborts (the caller may retry).
      if (!sameHex(carried.token, source.contract!) || !sameHex(carried.spender, unsigned.approvalAddress!) || carried.amount !== allowanceTarget) {
        carried.adopted = true;
        if (!carried.signatureTransferOnly || !run.revokeUnspent) await carried.revoke().catch(() => {});
        throw new Swap2QuoteError(`swap2: the fresh quote moved the spender to ${unsigned.approvalAddress} — aborted, ${revokedNote(carried.signatureTransferOnly, `the allowance for ${carried.spender}`)}`, {reason: "vault_mismatch"});
      }
      carried.adopted = true;
      revokeApproval = signatureTransferOnly && run.revokeUnspent ? keep : carried.revoke;
    } else if (needsApproval) {
      // Mainnet USDT refuses non-zero → non-zero; every other token
      // overwrites. The live allowance decides what is actually needed: the
      // reset only when USDT holds a non-zero value, nothing at all when the
      // exact amount is already in place (an allowance this engine did not
      // create is left alone on failure). A failed read assumes the worst.
      const usdtMainnet = this.fromChain === "eip155:1" && source.symbol.toUpperCase() === "USDT";
      let current: bigint | undefined;
      // Why the allowance could not be read, when the account tried (allowanceReuse "sufficient" refuses on it).
      let unread: unknown;
      if (typeof signer.getAllowance === "function") {
        try {
          current = BigInt(await signer.getAllowance(source.contract!, unsigned.approvalAddress!));
        } catch (error) {
          current = undefined;
          unread = error;
        }
      }
      if (gpv2) {
        approvalAmounts = current !== undefined && current >= allowanceTarget ? [] : [...(usdtMainnet && current !== 0n ? [0n] : []), allowanceTarget];
        restoreAllowance = current ?? 0n;
        resetBeforeRestore = usdtMainnet && restoreAllowance !== 0n;
        // The same decision in both modes (a CoW order's allowance target); "sufficient" only says so.
        if (run.reuse === "sufficient" && !approvalAmounts.length) reused = current;
      } else if (run.reuse === "sufficient") {
        // An allowance that covers the input is the user's and is spent as it stands: not lowered to the input, not
        // raised, and — no approval having been sent — never revoked. A smaller one is set to exactly the input
        // (mainnet USDT: reset to 0 first when it is not 0), and when the swap does not go out it is put back to what it
        // was, not to 0: only what this execution granted is taken back.
        if (current !== undefined && current >= approvalAmount) {
          approvalAmounts = [];
          reused = current;
        } else if (current === undefined && !permit2) {
          // One that cannot be read may well cover the input: approving exactly the input would lower the user's
          // allowance, and a swap that then failed would put it back to 0 — both what "sufficient" promises not to do.
          // Refused before the review, nothing sent. A Permit2 spender keeps the "exact" rule (below): its allowance is
          // never revoked after a signature transfer.
          if (typeof signer.getAllowance !== "function") {
            throw new Swap2ConfigurationError(`swap2: allowanceReuse "sufficient" needs an account that reads allowances (getAllowance) — refused, nothing was sent`);
          }
          throw new Swap2ExecutionError(`swap2: allowanceReuse "sufficient" could not read the ${source.symbol} allowance for ${unsigned.approvalAddress} — refused, nothing was sent; try again`, {reason: "upstream_unavailable", ...(unread !== undefined ? {cause: unread} : {})});
        } else {
          approvalAmounts = [...(usdtMainnet && current !== 0n ? [0n] : []), approvalAmount];
          restoreAllowance = current ?? 0n;
          resetBeforeRestore = usdtMainnet && restoreAllowance !== 0n;
        }
      } else {
        // Permit2 is a standing spender many apps share: an allowance already covering the input is the user's own and
        // is left as it is (lowering it to the exact amount would cost a transaction and break those apps). A smaller
        // one, or one that cannot be read, is set to exactly the input like any other approval. When the swap does not go
        // out it stays (signature transfer only, see above); otherwise it is taken back to 0 (the earlier, smaller value
        // is not restored).
        approvalAmounts = current === approvalAmount || (permit2 && current !== undefined && current >= approvalAmount)
          ? [] : [...(usdtMainnet && current !== 0n ? [0n] : []), approvalAmount];
      }
    }
    // A token with EIP-2612: the allowance comes from a signed permit carried in the order (no transaction, no gas).
    let permit: {typedData: string; amount: bigint; deadline: number} | undefined;
    if (unsigned.permit !== undefined && gpv2 && needsApproval && !carried && approvalAmounts.length
      && typeof provider.applyPermit === "function" && typeof signer.signTypedData === "function") {
      const checked = assertGpv2Permit(unsigned.permit, {self: selfAddress, token: source.contract!, value: allowanceTarget, chainId: gpv2Expect!.chainId, deadline: gpv2.validTo});
      permit = {typedData: unsigned.permit, ...checked};
      approvalAmounts = [];
    }

    const reusedResult: Pick<Swap2EngineResult, "reusedAllowance"> = reused !== undefined
      ? {reusedAllowance: {token: source.contract!, spender: unsigned.approvalAddress!, amount: reused, ...txChainId}} : {};

    // The re-quote pass is reviewed again only when it differs from what the
    // reviewer approved: source amount, spender and the caller's floor are
    // pinned by construction, but the payload (calldata, deposit, memo, gas)
    // and the output come fresh from the provider.
    const review = (this._config as Swap2EngineConfig).reviewExecution;
    let reviewed: Swap2ExecutionPlan | undefined;
    if (review && (!carried || carried.reviewed)) {
      const chainId = unsigned.chainId !== undefined ? {chainId: unsigned.chainId} : {};
      const approvals: Swap2ExecutionPlan["approvals"] = approvalAmounts.map((amount) =>
        ({token: source.contract!, spender: unsigned.approvalAddress!, amount, ...chainId}));
      const plan: Swap2ExecutionPlan = {
        provider: q.provider,
        ...(q.routeId !== undefined ? {routeId: q.routeId} : {}),
        fromChain: this.fromChain,
        destChain: params.destChain,
        destToken: params.destToken,
        recipient,
        refundAddress,
        sourceAmount: BigInt(q.sourceAmount),
        destAmount: BigInt(q.destAmount),
        minDestAmount: BigInt(q.minDestAmount),
        feeUsd: q.feeUsd,
        etaSeconds: q.etaSeconds,
        validUntilMs: q.validUntilMs,
        approvals,
        ...(reused !== undefined ? {reusedAllowance: {token: source.contract!, spender: unsigned.approvalAddress!, amount: reused, ...chainId}} : {}),
        ...(permit ? {permits: [{token: source.contract!, spender: unsigned.approvalAddress!, amount: permit.amount, deadline: permit.deadline, ...chainId}]} : {}),
        source: serialized
          ? {kind: "serialized", serializedTx: unsigned.serializedTx!}
          : unsigned.typedData
            ? {kind: "typed-order", typedData: unsigned.typedData}
            : tokenId
              ? {kind: "token-transfer", token: tokenId, recipient: unsigned.to, amount: BigInt(q.sourceAmount), ...(unsigned.memo ? {memo: unsigned.memo, ...(unsigned.memoEncoding ? {memoEncoding: unsigned.memoEncoding} : {})} : {})}
              : {
                  kind: "call",
                  to: unsigned.to,
                  ...(unsigned.data ? {data: unsigned.data} : {}),
                  value: BigInt(unsigned.value),
                  ...(unsigned.chainId !== undefined ? {chainId: unsigned.chainId} : {}),
                  ...(unsigned.gasLimit && !ownGas ? {gasLimit: BigInt(unsigned.gasLimit)} : {}),
                  ...(unsigned.memo ? {memo: unsigned.memo, ...(unsigned.memoEncoding ? {memoEncoding: unsigned.memoEncoding} : {})} : {}),
                  ...(cellBody !== undefined ? {cellBody: true, ...(tonBody ? {cellBodyDecoded: tonBody} : {})} : {}),
                  ...(permit2 ? {permit2Transfer: JSON.stringify({domain: permit2.domain, types: permit2.types, primaryType: permit2.primaryType, message: permit2.message})} : {}),
                },
      };
      const previous = carried?.reviewed;
      if (!previous || reviewedIdentity(previous) !== reviewedIdentity(plan) || plan.destAmount < previous.destAmount) {
        try {
          // A frozen deep copy: nothing the reviewer does reaches the payload sent below.
          reviewed = deepFreeze(structuredCloneSafe(previous ? {...plan, requoted: true as const} : plan));
          await review(reviewed);
          if (q.validUntilMs > 0 && q.validUntilMs <= Date.now()) {
            throw new Swap2QuoteError(`swap2: quote expired during review — ${previous ? revokedNote(signatureTransferOnly) : "nothing was signed"}`, {reason: "quote_expired"});
          }
        } catch (error) {
          // Second review: the allowance is ours and already adopted by this pass.
          if (previous) await revokeApproval?.().catch(() => {});
          throw error;
        }
      }
    }

    try {
      await this.assertNativeGas(signer, unsigned, approvalAmounts, source.contract ?? undefined, !!unsigned.typedData || serialized || !!tokenId, explicitGas);
    } catch (error) {
      // Re-quote pass: the allowance is adopted here, nobody else revokes it.
      if (carried) await revokeApproval?.().catch(() => {});
      throw error;
    }

    // Permit2 signature transfer: the locally rebuilt typed data is signed (never a raw hash) and the signature
    // appended where the calldata expects it. The signature stays in memory: the signed call is dry-run right before
    // its broadcast and is never sent anywhere else. When the Permit2 allowance is already in place (or adopted by a
    // re-quote pass) the permit is signed here, before anything else — a signature needs no allowance, so an account
    // that will not sign costs nothing. When approvals are needed it is signed only after them, once the quote is
    // known to be still live (re-quoted otherwise) and the provider's preflight passed: the approvals can outlive the
    // quote, and a permit signed before them would be thrown away with it and asked for again (2026-11-17, 0x on
    // Ethereum: permit → approve → permit). A permit declined after the approvals leaves the Permit2 allowance in place,
    // which moves nothing without a signature (see `signatureTransferOnly`). An account with no signTypedData at all is
    // refused here, before any approval.
    let signedData: string | undefined;
    const signPermit2 = async (): Promise<void> => {
      this.emitPhase("signing");
      try {
        signedData = await this.signPermit2Transfer(signer, unsigned, permit2!, revokeApproval ? revokedNote(signatureTransferOnly) : undefined);
      } catch (error) {
        // The allowance this swap created, or the one a re-quote pass adopted: nobody else revokes it.
        await revokeApproval?.().catch(() => {});
        throw error;
      }
    };
    if (permit2 && !signer.signTypedData) {
      await revokeApproval?.().catch(() => {});
      throw new Swap2ExecutionError("swap2: a Permit2 swap needs an account with signTypedData");
    }
    if (permit2 && !approvalAmounts.length) await signPermit2();

    // The real revoke of the approvals this pass sends, whatever `revokeApproval` does on failure: a re-quote pass
    // gets it and decides again.
    let revokeAllowance: (() => Promise<void>) | undefined;
    // What a pass that cannot spend this allowance does with it: the real revoke, or (revokeUnspentApproval: false)
    // leaving it in place and reporting it. A re-quote pass gets this as `carried.revoke`.
    let releaseAllowance: (() => Promise<void>) | undefined;
    if (approvalAmounts.length) {
      // revokeUnspentApproval: false reports an allowance only once an approval of it may have reached the chain:
      // an approval refused before it was sent left nothing behind.
      let granted = false;
      const approve = async (amount: bigint, kind: "approval" | "revoke" = "approval") => {
        const send = async () => {
          const sent = await signer.sendTransaction({
            to: source.contract!,
            data: approveData(unsigned.approvalAddress!, amount),
            value: 0n,
            ...(unsigned.chainId !== undefined ? {chainId: unsigned.chainId} : {}),
          });
          if (journal && !sent.hash) throw new Swap2MaybeSentError("swap2: approval returned no hash — reconcile before continuing");
          return sent;
        };
        let sent: Awaited<ReturnType<typeof send>>;
        try {
          sent = journal ? await journal.effect(kind, this.fromChain, send, {hash: (r) => r.hash, ambiguous: maybeSent}) : await send();
        } catch (error) {
          if (kind === "approval" && amount > 0n && maybeSent(error)) granted = true;
          throw error;
        }
        if (kind === "approval" && amount > 0n) granted = true;
        // The next step (a second approve, or the deposit's gas estimate)
        // reads on-chain allowance: it must see this approval mined.
        if (sent.hash && typeof signer.waitForTransaction === "function") await signer.waitForTransaction(sent.hash);
        return sent;
      };
      // Install cleanup BEFORE broadcasting approval. An RPC can lose the
      // response after the transaction was accepted; treating that exception
      // as "nothing happened" would leave a live allowance with no callback.
      revokeAllowance = async () => {
        // A GPv2 approval (and any approval under allowanceReuse "sufficient") restores what was there before (other
        // open orders spend it, or it was the user's); any other returns to 0.
        if (resetBeforeRestore) await approve(0n, "revoke");
        await approve(restoreAllowance, "revoke");
      };
      const left = leave(source.contract!, unsigned.approvalAddress!, allowanceTarget);
      releaseAllowance = run.revokeUnspent ? revokeAllowance : left;
      revokeApproval = signatureTransferOnly && run.revokeUnspent ? keep : releaseAllowance;
      try {
        for (const [i, amount] of approvalAmounts.entries()) {
          this.emitPhase("approving", {index: i + 1, total: approvalAmounts.length});
          await approve(amount);
        }
      } catch (error) {
        if (!journal || journal.snapshot.steps.some((s) => s.kind === "approval" && s.state !== "rejected")) {
          if (run.revokeUnspent) await revokeApproval().catch(() => {});
          else if (granted) await left();
        }
        throw error;
      }
    }

    // The approvals this pass mined are exact and ours. When the swap cannot go out as quoted — the quote expired
    // while they were mined, or the dry run of the call failed after them — quote once more and spend them, instead of
    // revoking them (one more tx) and making the caller pay for the approvals again. The second pass is bound to the
    // same provider, route, spender and amount, held to the caller's floor like the first, reviewed again when its
    // plan differs, and never re-quotes itself: one re-quote per execution.
    const mayRequote = !carried && approvalAmounts.length > 0 && !!revokeAllowance;
    const requote = async (): Promise<Swap2EngineResult> => {
      this.emitPhase("requoting");
      const handoff: CarriedAllowance = {provider: q.provider, ...(q.routeId !== undefined ? {routeId: q.routeId} : {}), ...(journal ? {journal} : {}), token: source.contract!, spender: unsigned.approvalAddress!, amount: allowanceTarget, revoke: releaseAllowance!, revokeNow: revokeAllowance!, signatureTransferOnly, adopted: false, ...(reviewed ? {reviewed} : {})};
      try {
        return await this.executeSwap2(signer, snapshot, config, run, handoff);
      } catch (error) {
        if (!handoff.adopted) await revokeApproval?.().catch(() => {});
        throw error;
      }
    };

    // The quote/build step can be separated from the actual send by an ERC-20
    // approval. Recheck rotating/halt-sensitive provider state only now.
    if (q.validUntilMs > 0 && q.validUntilMs <= Date.now()) {
      // The mined approvals outlived the quote (mainnet USDT: 50–108 s of
      // approvals against a 55 s LI.FI / 45 s Omniston TTL, SDK-128).
      if (mayRequote) return await requote();
      await revokeApproval?.().catch(() => {});
      throw new Swap2QuoteError("swap2: quote expired before source broadcast", {reason: "quote_expired"});
    }
    try {
      let providerStillEnabled = false;
      try { providerStillEnabled = provider.enabled(); } catch { /* fail closed below */ }
      if (!providerStillEnabled) throw refusal("policy_refused", `swap2: provider '${q.provider}' was disabled before source broadcast`);
      if (provider.preflightDeposit) this.emitPhase("preflight");
      await provider.preflightDeposit?.(q, unsigned);
    } catch (error) {
      await revokeApproval?.().catch(() => {});
      throw error;
    }

    // Permit2 after the approvals: the one signature this swap asks for (see above).
    const permitAfterApprovals = !!permit2 && !signedData;
    if (permitAfterApprovals) await signPermit2();

    // GASLESS typed-order execution (Omniston EVM-source): sign the EIP-712
    // payload and register it with the provider — there is no source tx.
    if (unsigned.typedData) {
      try {
        if (!signer.signTypedData) {
          throw new Error("swap2: typed-order execution needs an account with signTypedData");
        }
        if (!provider.registerSignedOrder) {
          throw new Error(`swap2: provider '${q.provider}' cannot register signed orders`);
        }
        let orderTypedData = unsigned.typedData;
        if (permit) {
          const p = JSON.parse(permit.typedData) as {domain: unknown; types: Record<string, unknown>; message: unknown};
          const {EIP712Domain: _permitDomain, ...permitTypes} = p.types;
          const permitSignature = await signer.signTypedData({domain: normalizeTypedDomain(p.domain), types: permitTypes, primaryType: "Permit", message: p.message});
          const funded = await provider.applyPermit!(q.intentId, permitSignature);
          if (!funded || funded.typedData === undefined || funded.data !== undefined || funded.serializedTx !== undefined || funded.value !== "0"
            || funded.chain !== unsigned.chain || funded.to !== unsigned.to || funded.chainId !== unsigned.chainId || funded.approvalAddress !== unsigned.approvalAddress) {
            throw new Swap2ValidationError("swap2: the order returned for the signed permit is not the reviewed order's build — refused");
          }
          // The same order, field by field; only appData (the hash that now commits to the permit hook) may differ.
          const again = assertGpv2Order(funded.typedData, funded.approvalAddress, {...gpv2Expect!, now: Math.floor(Date.now() / 1000)});
          for (const f of GPV2_ORDER_FIELDS) {
            if (f.name !== "appData" && String(again.message[f.name]).toLowerCase() !== String(gpv2!.message[f.name]).toLowerCase()) {
              throw new Swap2ValidationError(`swap2: the order returned for the signed permit changed ${f.name} — refused`);
            }
          }
          orderTypedData = funded.typedData;
        }
        const td = JSON.parse(orderTypedData) as {
          domain: unknown;
          types: Record<string, unknown>;
          primaryType?: string;
          message: unknown;
        };
        if (!td || typeof td !== "object" || !td.domain || !td.types || typeof td.types !== "object" || !td.message) {
          throw new Error("swap2: provider returned malformed typed data");
        }
        // ethers and the account infer the domain type and reject an explicit
        // EIP712Domain entry as an ambiguous primary type.
        const {EIP712Domain: _domain, ...types} = td.types;
        // Providers may send the domain chainId as a hex string ("0x89");
        // signers that build the EIP712Domain type from value types (viem)
        // would then drop chainId from the domain and produce a signature the
        // verifying contract rejects (Omniston order, 2026-10-16). Sign with a number.
        const sign = () => signer.signTypedData!({
          domain: normalizeTypedDomain(td.domain),
          types,
          ...(td.primaryType ? {primaryType: td.primaryType} : {}),
          message: td.message,
        });
        const signature = journal ? await journal.effect("order-sign", this.fromChain, sign, {ambiguous: maybeSent}) : await sign();
        const register = () => provider.registerSignedOrder!(q.intentId, signature);
        // A provider whose order id only exists once the order is placed (a CoW order UID) returns it here.
        const registered = journal ? await journal.effect("order-register", this.fromChain, register, {ambiguous: (error) => maybeSent(error) ?? {}}) : await register();
        const placedId = registered && typeof registered === "object" && typeof registered.intentId === "string" && registered.intentId ? registered.intentId : q.intentId;
        return {
          id: encodeId(q.provider, placedId),
          fees: this.toQuote(q, executionOptions).fees,
          fromTokenAmount: BigInt(q.sourceAmount),
          toTokenAmount: BigInt(q.destAmount),
          toTokenAmountMin: BigInt(q.minDestAmount),
          ...reusedResult,
        };
      } catch (error) {
        // Any failed validation/sign/registration must not leave a reusable
        // exact allowance behind. If the RPC response was lost after
        // registration, revocation safely prevents execution.
        if (journal && maybeSent(error)) throw new Swap2MaybeSentError("swap2: signed order outcome is unknown — reconcile; do not sign again", undefined, encodeId(q.provider, q.intentId), {cause: error});
        // An order whose registration answer was lost may be live with nobody following it: its allowance is revoked
        // even under revokeUnspentApproval: false — it is not an unspent allowance, it may be about to be spent.
        const revokeNow = !run.revokeUnspent && revokeApproval && maybeSent(error) ? revokeAllowance ?? carried?.revokeNow : undefined;
        await (revokeNow ?? revokeApproval)?.().catch(() => {});
        throw error;
      }
    }

    // Execute the source leg through the bound account. Non-EVM token deposits
    // MUST use the account's transfer({token,recipient,amount}); passing token metadata
    // to sendTransaction would be ignored and send native SOL/TON/TRX instead.
    let sent: {hash: string};
    if (!permit2) this.emitPhase("signing"); // a permit's "signing" (before or after the approvals) covers the send
    // Dry-run the exact call (a Permit2 call with its signature, now that the allowance is in place). Nothing is
    // broadcast yet, so a failure here is a clean one. After approvals this pass mined, a call that reverts (or a
    // permit whose deadline passed) is quoted once more on that allowance (2026-11-19, 0x on Ethereum: the dry run
    // right after the approval reverted, the engine revoked, the user paid two approvals for no swap): a node behind
    // the approval's block, a price moved past the minimum while the approval mined. Otherwise — an RPC that did not
    // answer, the re-quote pass itself, an allowance that was already there — the allowance this swap created is
    // revoked (or left, for a signature transfer).
    // An `ownGasEstimate` call then gets its limit from that dry run's estimate (`explicitGas`), and the native balance
    // is checked against the fee of exactly that limit before anything is signed.
    let ownLimit: bigint | undefined;
    if (ownGas) {
      let estimated: bigint | undefined;
      try {
        estimated = await this.dryRunCall(signer, unsigned, signedData ?? unsigned.data, permit2);
      } catch (error) {
        const reason = refusalOf(error)?.reason;
        if (mayRequote && (reason === "simulation_failed" || reason === "quote_expired")) return await requote();
        await revokeApproval?.().catch(() => {});
        throw error;
      }
      if (explicitGas && estimated !== undefined) {
        try {
          ownLimit = cappedOwnGasLimit(estimated, explicitGas);
          await this.assertOwnGasFee(signer, unsigned, signedData ?? unsigned.data, ownLimit);
        } catch (error) {
          await revokeApproval?.().catch(() => {});
          throw error;
        }
      }
    }
    try {
      const sendSource = async () => {
        if (q.validUntilMs <= Date.now()) throw new Swap2QuoteError("swap2: quote expired before source signature");
        let sent: {hash?: string};
        if (serialized) {
          const allowanceRaw = (this._config as Swap2EngineConfig).serializedNativeAllowance;
          const allowance = allowanceRaw === undefined ? DEFAULT_SERIALIZED_NATIVE_ALLOWANCE : BigInt(allowanceRaw);
          if (allowance < 0n) throw new Swap2ConfigurationError("swap2: serializedNativeAllowance must be non-negative");
          const expect: SerializedExecutionExpectation = {
            maxValueOut: ((source.contract ? 0n : BigInt(q.sourceAmount)) + allowance).toString(),
            // Only a same-chain swap lands in this account; a bridge delivers elsewhere.
            ...(params.destChain === this.fromChain ? {tokenIn: {token: params.destToken, minAmount: q.minDestAmount}} : {}),
            ...(source.contract ? {source: {token: source.contract, maxAmount: q.sourceAmount}} : {}),
            ...(params.destChain !== this.fromChain ? {bridgeOut: bridgeOutOf(params, q, executionOptions.toTokenDecimals)} : {}),
          };
          sent = await signer.sendSerializedTransaction!(unsigned.serializedTx!, expect);
        } else if (tokenId) {
          if (typeof signer.transfer !== "function") {
            throw new Swap2ExecutionError(
              `swap2: ${this.fromChain} token execution requires account.transfer({token, recipient, amount})`,
            );
          }
          sent = await signer.transfer({
            token: tokenId,
            recipient: unsigned.to,
            amount: BigInt(q.sourceAmount),
            ...((tronSource || nearSource || tonSource) && unsigned.memo ? {memo: unsigned.memo, ...(tronSource && unsigned.memoEncoding ? {memoEncoding: unsigned.memoEncoding} : {})} : {}),
          });
        } else {
          const data = signedData ?? unsigned.data;
          sent = await signer.sendTransaction({
            to: unsigned.to,
            ...(data ? {data} : {}),
            value: BigInt(unsigned.value),
            ...(unsigned.chainId !== undefined ? {chainId: unsigned.chainId} : {}),
            // A Permit2 call (and any call of an `ownGasEstimate` provider) never goes out with the quoted gas limit: a
            // limit below what the call needs would pass the dry run (which estimates) and then revert on-chain out of
            // gas — paid for, and for a Permit2 call publishing an unspent signature and leaving the allowance behind.
            // An `ownGasEstimate` provider's call carries the limit built on the dry run's estimate (`ownLimit`); without
            // one (an account that does not report its estimate, a Permit2 call of another provider) the account's own
            // estimate decides.
            ...(ownLimit !== undefined ? {gasLimit: ownLimit} : unsigned.gasLimit && !ownGas ? {gasLimit: BigInt(unsigned.gasLimit)} : {}),
            ...(cellBody !== undefined
              ? {body: cellBody}
              : unsigned.memo
                ? (tronSource ? {memo: unsigned.memo, ...(unsigned.memoEncoding ? {memoEncoding: unsigned.memoEncoding} : {})} : nearSource ? {memo: unsigned.memo} : {body: unsigned.memo})
                : {}),
          });
        }
        if (!sent.hash) {
          if (journal) throw new Swap2MaybeSentError("swap2: account did not return a source transaction hash — reconcile; do not repeat");
          throw new Swap2ExecutionError("swap2: account did not return a source transaction hash");
        }
        return {...sent, hash: sent.hash};
      };
      sent = journal ? await journal.effect("source", this.fromChain, sendSource, {hash: (r) => r.hash, ambiguous: maybeSent}) : await sendSource();
      this.emitPhase("broadcast", {hash: sent.hash});
    } catch (error) {
      // The deposit may be in the mempool: revoking would race it, and a
      // "clean" error invites a retry that sends a second deposit.
      const unknown = maybeSent(error);
      if (unknown) {
        throw new Swap2MaybeSentError(
          `swap2: the source transaction may have been broadcast (${error instanceof Error ? error.message.slice(0, 160) : String(error).slice(0, 160)}) — do not retry; ${unknown.hash ? `poll the status of ${unknown.hash}` : "check the account's recent transactions"}`,
          unknown.hash,
          unknown.hash ? encodeId(q.provider, q.intentId, unknown.hash) : undefined,
          {cause: error},
        );
      }
      await revokeApproval?.().catch(() => {});
      throw error;
    }

    if (provider.notifyDeposit) {
      await provider.notifyDeposit(q.intentId, sent.hash).catch(() => {});
    }

    const fees = this.toQuote(q, executionOptions).fees;
    return {
      id: encodeId(q.provider, q.intentId, sent.hash),
      fees,
      fromTokenAmount: BigInt(q.sourceAmount),
      toTokenAmount: BigInt(q.destAmount),
      toTokenAmountMin: BigInt(q.minDestAmount),
      ...reusedResult,
      ...(sent.hash ? {hash: sent.hash, transactions: [{hash: sent.hash, type: "source"}]} : {}),
    };
  }

  /**
   * Permit2 signature transfer: the account signs the rebuilt `PermitTransferFrom` as EIP-712 typed data and the
   * signature is appended to the calldata. Runs before the approvals when none are needed, after them otherwise
   * (`allowance`: what happens to the allowance this swap holds on failure); nothing leaves the device here.
   */
  private async signPermit2Transfer(signer: Swap2Signer, unsigned: UnsignedTx, permit2: Permit2Transfer, allowance?: string): Promise<string> {
    if (!signer.signTypedData) throw new Swap2ExecutionError("swap2: a Permit2 swap needs an account with signTypedData");
    if (permit2.deadline <= BigInt(Math.floor(Date.now() / 1000))) throw new Swap2QuoteError(`swap2: the Permit2 signature deadline passed before signing — ${allowance ? `the swap was not sent and ${allowance}` : "nothing was sent"}`, {reason: "quote_expired"});
    const signature = await signer.signTypedData({domain: permit2.domain, types: permit2.types, primaryType: permit2.primaryType, message: permit2.message});
    return appendPermit2Signature(unsigned.data!, signature);
  }

  /**
   * The exact call — a Permit2 call with its signature appended — estimated from this account before it is broadcast
   * (no gas limit passed, so the account simulates it): a signature the router would not accept, a spent nonce or a
   * price past the minimum stops here, with nothing sent (`simulation_failed`). The broadcast then never uses the
   * quoted limit. Returns the gas units the account estimated (`quoteSendTransaction`'s `gas`), when it reports them —
   * an `ownGasEstimate` call's limit is built on them. An RPC that does not answer (a dead endpoint, a timeout, a 429)
   * proves nothing about the call: it is asked once more, and then the swap is refused as `upstream_unavailable`, not as
   * a revert.
   */
  private async dryRunCall(signer: Swap2Signer, unsigned: UnsignedTx, data: string | undefined, permit2: Permit2Transfer | undefined): Promise<bigint | undefined> {
    if (permit2 && permit2.deadline <= BigInt(Math.floor(Date.now() / 1000))) throw new Swap2QuoteError("swap2: the Permit2 signature deadline passed before signing — nothing was sent", {reason: "quote_expired"});
    if (typeof signer.quoteSendTransaction !== "function") return undefined;
    const call = {to: unsigned.to, ...(data ? {data} : {}), value: BigInt(unsigned.value), ...(unsigned.chainId !== undefined ? {chainId: unsigned.chainId} : {})};
    const what = permit2 ? "signed swap" : "swap";
    const why = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 160);
    for (let attempt = 0; ; attempt++) {
      try {
        return gasUnitsOf((await signer.quoteSendTransaction(call))?.gas);
      } catch (error) {
        if (dryRunFailure(error) === "transport") {
          if (attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, DRY_RUN_RETRY_MS));
            continue;
          }
          throw new Swap2ExecutionError(`swap2: the ${what} could not be dry-run: the account's RPC did not answer (${why(error)}) — nothing was sent`, {cause: error, reason: "upstream_unavailable"});
        }
        // The revert's selector and name, when the account's error carries the revert data (an app reads it from the
        // text); the node's own message otherwise.
        const revert = revertOf(error);
        throw new Swap2ExecutionError(`swap2: the ${what} does not simulate from this account (${revert ? `reverted: ${revert}` : why(error)}) — nothing was sent`, {cause: error, reason: "simulation_failed"});
      }
    }
  }

  /**
   * EVM: refuse before the first approval when the native balance cannot pay
   * every approval, the main call and its value. Fees are the account's own
   * upper bound (`quoteSendTransaction`: gas × max fee). The main call's gas
   * comes from the quote's gas limit; without one it is estimated, which a
   * not-yet-approved call cannot do — then only approvals + value count.
   * Accounts without `getBalance`/`quoteSendTransaction` (and non-EVM chains,
   * whose accounts check their own fee at send) are not checked here.
   *
   * An `ownGasEstimate` call (`explicit`) is priced at the limit it will go out with when that can be told now: from
   * the account's estimate (`ownGasLimit`), or — while approvals are still to be mined — from the venue's own figure,
   * the lowest that limit can be. A limit above the chain's ownGasLimitMax is refused here, before any approval. The figure
   * above stays the floor. The exact limit is priced again right before the broadcast (`assertOwnGasFee`).
   */
  private async assertNativeGas(signer: Swap2Signer, unsigned: UnsignedTx, approvalAmounts: bigint[], token: string | undefined, noMainCall: boolean, explicit?: ExplicitGas): Promise<void> {
    if (!this.fromChain.startsWith("eip155:") || typeof signer.getBalance !== "function" || typeof signer.quoteSendTransaction !== "function") return;
    const chainId = unsigned.chainId !== undefined ? {chainId: unsigned.chainId} : {};
    const approvals = await Promise.all(approvalAmounts.map(async (amount) =>
      await signer.quoteSendTransaction!({to: token!, data: approveData(unsigned.approvalAddress!, amount), value: 0n, ...chainId})));
    const fees = approvals.map((q) => q.fee);
    const value = noMainCall ? 0n : BigInt(unsigned.value);
    if (!noMainCall) {
      const call = {to: unsigned.to, ...(unsigned.data ? {data: unsigned.data} : {}), value, ...chainId};
      const main = {...call, ...(unsigned.gasLimit ? {gasLimit: BigInt(unsigned.gasLimit)} : {})};
      let estimate: bigint | undefined;
      let fee = await signer.quoteSendTransaction(main).then((r) => {
        if (!unsigned.gasLimit) estimate = gasUnitsOf(r?.gas);
        return r.fee;
      }, (error) => {
        if (approvalAmounts.length) return 0n; // estimation needs the allowance the approval creates
        if (unsigned.permit2Transfer !== undefined && !unsigned.gasLimit) return 0n; // …and the signature not made yet
        throw error;
      });
      // The account's estimate, else (approvals pending) the venue's figure — only from an account that reports its
      // estimates, the only kind that is sent an explicit limit.
      const reports = estimate !== undefined || approvals.some((q) => gasUnitsOf(q?.gas) !== undefined);
      if (explicit && reports && (estimate !== undefined || explicit.venueGas !== undefined)) {
        const limit = cappedOwnGasLimit(estimate ?? 0n, explicit);
        const planned = (await signer.quoteSendTransaction({...call, gasLimit: limit})).fee;
        if (planned > fee) fee = planned;
      }
      fees.push(fee);
    }
    const need = fees.reduce((a, b) => a + b, 0n) + value;
    const balance = BigInt(await signer.getBalance());
    if (balance < need) {
      throw new Swap2InsufficientGasError(`swap2: native balance ${balance} cannot pay this swap's gas: need ${need} (${fees.length} transaction${fees.length === 1 ? "" : "s"}${value ? ` + value ${value}` : ""}) — nothing was signed`);
    }
  }

  /**
   * Right before an `ownGasEstimate` call is signed, with its limit known: the native balance must pay that limit at
   * the account's fee cap (`quoteSendTransaction` with the limit) plus the call's value. Refused otherwise
   * (`Swap2InsufficientGasError`), nothing sent. Accounts without `getBalance` check their own fee at send.
   */
  private async assertOwnGasFee(signer: Swap2Signer, unsigned: UnsignedTx, data: string | undefined, limit: bigint): Promise<void> {
    if (typeof signer.getBalance !== "function" || typeof signer.quoteSendTransaction !== "function") return;
    const value = BigInt(unsigned.value);
    const {fee} = await signer.quoteSendTransaction({to: unsigned.to, ...(data ? {data} : {}), value, ...(unsigned.chainId !== undefined ? {chainId: unsigned.chainId} : {}), gasLimit: limit});
    const need = fee + value;
    const balance = BigInt(await signer.getBalance());
    if (balance < need) {
      throw new Swap2InsufficientGasError(`swap2: native balance ${balance} cannot pay this swap at its gas limit ${limit}: need ${need} (fee ${fee}${value ? ` + value ${value}` : ""}) — the swap was not sent`);
    }
  }

  /** Read-only reconciliation. Never signs, re-quotes, repeats an approval or re-sends funds. */
  async resumeSwap2(operationId: string): Promise<Swap2ResumeResult> {
    const store = (this._config as Swap2EngineConfig).operationStore;
    if (!store) throw new Swap2ConfigurationError("swap2: resume requires operationStore");
    const operation = await loadSwap2Operation(store, operationId);
    if (!operation) throw new Swap2StatusError("swap2: operation not found");
    if (operation.sourceChain !== this.fromChain) throw new Swap2ValidationError("swap2: operation belongs to another source chain");
    const provider = this.providerFor(operation.provider);
    if (!provider) throw new Swap2StatusError("swap2: operation provider is not installed");
    const source = operation.steps.find((s) => s.kind === "source");
    const registration = operation.steps.find((s) => s.kind === "order-register");
    const recovery = operation.steps.find((s) => s.kind === "recovery");
    const unknown: Swap2ResumeResult = {operation, status: {state: "unknown"}};
    if ((!source?.hash && !registration && !recovery?.hash) || source?.state === "rejected" || registration?.state === "rejected" || recovery?.state === "rejected") return unknown;
    const parent = operation.request.recoveryParent ? decodeId(operation.request.recoveryParent) : undefined;
    if (parent && (parent.provider !== operation.provider || parent.intentId !== operation.intentId)) throw new Swap2ValidationError("swap2: recovery journal does not match its parent");
    const id = parent ? operation.request.recoveryParent! : encodeId(operation.provider, operation.intentId, source?.hash);
    try {
      const status = await provider.trackIntent({intentId: operation.intentId,
        ...(source?.hash ? {sourceTxHash: source.hash} : parent?.sourceTxHash ? {sourceTxHash: parent.sourceTxHash} : {}),
        ...(parent?.destTxHash ? {destTxHash: parent.destTxHash} : {}),
        ...(recovery?.hash ? {recoveryTxHash: recovery.hash, recoveryChain: recovery.chain, ...(recovery.actionId ? {recoveryActionId: recovery.actionId} : {})} : {}),
      });
      if (!status || !["pending", "action-required", "refund-pending", "partial", "completed", "failed", "refunded", "cancelled", "expired"].includes(status.state)) return {...unknown, id};
      const uncertain = operation.steps.some((s) => s.state === "pending" || s.state === "unknown");
      // An absent/unknown broadcast is not evidence of a failed delivery or a refund.
      if (uncertain && ["failed", "refunded", "cancelled", "expired"].includes(status.state)) return {...unknown, id};
      return {operation, id, status};
    } catch { return {...unknown, id}; }
  }

  /** Recovery discovery. Execution refreshes the selected offer and requires an explicit review. */
  async getSwap2RecoveryQuotes(id: string): Promise<readonly RecoveryQuote[]> {
    const {provider: name, ...ref} = decodeId(id);
    const provider = this.providerFor(name);
    if (!provider?.getRecoveryQuotes || !provider.enabled()) throw new Swap2UnsupportedOperationError("swap2: provider has no enabled recovery support");
    const quotes = await provider.getRecoveryQuotes(ref);
    if (!Array.isArray(quotes) || quotes.length > 32) throw new Swap2ValidationError("swap2: malformed recovery offers");
    const ids = new Set<string>();
    for (const q of quotes) {
      if (!q || !validRouteId(q.id) || ids.has(q.id) || !["claim", "retry-token", "retry-message", "drive-bus", "compose"].includes(q.kind) || typeof q.description !== "string" || !q.description || q.description.length > 1000 || !q.tx || !Number.isFinite(q.validUntilMs) || q.validUntilMs <= Date.now()) throw new Swap2ValidationError("swap2: malformed or expired recovery offer");
      ids.add(q.id);
    }
    return Object.freeze(quotes.map((q) => Object.freeze({...q, tx: Object.freeze({...q.tx})})));
  }

  /** A separately reviewed, bounded EVM recovery. Legacy claimSwap2 remains zero-value. */
  async recoverSwap2(id: string, actionId: string, account: Swap2Account, options: Swap2RecoveryOptions): Promise<{hash: string; chain: string; operationId: string}> {
    const opts = Object.freeze({...options});
    const store = (this._config as Swap2EngineConfig).operationStore;
    if (!store || typeof opts.operationId !== "string" || !opts.operationId || typeof opts.review !== "function" || typeof opts.maxNativeValue !== "bigint" || opts.maxNativeValue < 0n) throw new Swap2ConfigurationError("swap2: recovery requires storage, operationId, native value cap and review");
    const {provider: name, ...ref} = decodeId(id);
    const provider = this.providerFor(name);
    if (!provider?.verifyRecovery || !provider.recoveryTargets) throw new Swap2UnsupportedOperationError("swap2: recovery needs client-side targets and a calldata validator");
    const q = (await this.getSwap2RecoveryQuotes(id)).find((q) => q.id === actionId);
    if (!q) throw new Swap2StatusError("swap2: recovery action is no longer available");
    const tx = q.tx;
    if (!/^eip155:[1-9][0-9]*$/.test(tx.chain)) throw new Swap2UnsupportedOperationError("swap2: recovery execution currently requires EVM");
    const chainId = Number(tx.chain.slice(7));
    if (!Number.isSafeInteger(chainId) || (tx.chainId !== undefined && tx.chainId !== chainId)) throw new Swap2ValidationError("swap2: invalid recovery chainId");
    if (!/^0x[0-9a-fA-F]{40}$/.test(tx.to) || !/^0x(?:[0-9a-fA-F]{2}){4,}$/.test(tx.data ?? "") || !/^[0-9]{1,78}$/.test(tx.value) || BigInt(tx.value) > opts.maxNativeValue || BigInt(tx.value) > (1n << 256n) - 1n) throw new Swap2ValidationError("swap2: recovery target/calldata/value is invalid or exceeds the cap");
    if (tx.gasLimit !== undefined && (!/^[0-9]{1,78}$/.test(tx.gasLimit) || BigInt(tx.gasLimit) <= 0n || BigInt(tx.gasLimit) > (1n << 256n) - 1n)) throw new Swap2ValidationError("swap2: malformed recovery gas limit");
    if ([tx.serializedTx, tx.typedData, tx.bodyBoc, tx.stateInitBoc, tx.memo, tx.memoEncoding, tx.approvalAddress, tx.orderExtension].some((v) => v !== undefined)) throw new Swap2ValidationError("swap2: recovery must be plain EVM calldata");
    if (!provider.recoveryTargets(tx.chain).some((a) => a.toLowerCase() === tx.to.toLowerCase())) throw new Swap2ValidationError("swap2: unpinned recovery target");
    const call = decodeCall({to: tx.to, data: tx.data!, value: BigInt(tx.value)});
    if (call.undecodable || call.approval || call.transfer) throw new Swap2ValidationError("swap2: recovery cannot grant allowances or transfer this account's tokens");
    const signer = account as Partial<Swap2Signer>;
    if (typeof signer.sendTransaction !== "function" || typeof signer.getAddress !== "function") throw new Swap2ExecutionError("swap2: recovery needs a signing account");
    const actor = await signer.getAddress();
    const assertChain = async () => {
      const actual = await readAccountChain(signer as Swap2Signer);
      const normalized = actual == null ? "" : String(actual).replace(/^eip155:/, "");
      if (normalized !== String(chainId)) throw new Swap2ValidationError("swap2: recovery account is on the wrong chain");
    };
    await assertChain();
    const validate = async () => {
      if (!provider.enabled() || q.validUntilMs <= Date.now()) throw new Swap2StatusError("swap2: recovery is disabled or expired");
      const refusal = await provider.verifyRecovery!(ref, q, actor);
      if (refusal !== null) throw new Swap2ValidationError(`swap2: recovery refused: ${String(refusal).slice(0, 300)}`);
    };
    await validate();
    const journal = await Swap2OperationJournal.create(store, {id: opts.operationId, provider: name, intentId: ref.intentId, sourceChain: this.fromChain, sender: actor,
      request: {recoveryParent: id, actionId, kind: q.kind, chain: tx.chain, target: tx.to, value: tx.value}});
    await opts.review(q);
    await assertChain();
    if ((await signer.getAddress()).toLowerCase() !== actor.toLowerCase()) throw new Swap2ValidationError("swap2: recovery account changed during review");
    await validate();
    if (q.validUntilMs <= Date.now()) throw new Swap2StatusError("swap2: recovery expired during validation");
    const sent = await journal.effect("recovery", tx.chain, async () => {
      await assertChain();
      if (q.validUntilMs <= Date.now() || (await signer.getAddress!()).toLowerCase() !== actor.toLowerCase()) throw new Swap2StatusError("swap2: recovery expired or account changed before signature");
      const sent = await signer.sendTransaction!({to: tx.to, data: tx.data!, value: BigInt(tx.value), chainId, ...(tx.gasLimit ? {gasLimit: BigInt(tx.gasLimit)} : {})});
      if (!sent.hash) throw new Swap2MaybeSentError("swap2: recovery returned no hash — reconcile; do not repeat");
      return sent;
    }, {actionId, hash: (r) => r.hash, ambiguous: maybeSent});
    return {hash: sent.hash!, chain: tx.chain, operationId: opts.operationId};
  }

  /** Status of a swap by the id `swap2()` returned, asked from the provider that executed it. */
  override async getSwap2Status(id: string, _options?: Swap2StatusOptions): Promise<Swap2StatusResult> {
    const {provider: name, intentId, sourceTxHash, destTxHash, destTxConfirmed} = decodeId(id);
    const provider = this.providerFor(name);
    if (!provider) throw new Error(`swap2: no swap2 found for id '${id}'`);
    return mapStatus(await provider.trackIntent({intentId, ...(sourceTxHash != null ? {sourceTxHash} : {}), ...(destTxHash != null ? {destTxHash, ...(destTxConfirmed ? {destTxConfirmed} : {})} : {})}));
  }

  /**
   * Two-phase routes (CCTP-style burn-and-mint): once `getSwap2Status` reports
   * "action-required", the delivery needs a second transaction on the
   * DESTINATION chain, signed there and paid in that chain's gas. `account` is
   * the destination-chain account (the bound source account is not reused:
   * the chains differ). The provider builds the claim from the attestation; it
   * is refused when not ready, when it names another chain than the account,
   * or when it is anything but plain EVM calldata. Returns the claim hash and
   * the status id to keep polling with.
   */
  async claimSwap2(id: string, account: Swap2Account): Promise<{hash: string; chain: string; id: string}> {
    const {provider: name, intentId, sourceTxHash} = decodeId(id);
    const provider = this.providerFor(name);
    if (!provider) throw new Error(`swap2: no swap2 found for id '${id}'`);
    if (typeof provider.buildClaim !== "function") {
      throw new Swap2UnsupportedOperationError(`swap2: provider '${name}' has no claim step`);
    }
    const signerCandidate = account as Partial<Swap2Signer> | undefined;
    if (!signerCandidate || typeof signerCandidate.sendTransaction !== "function") {
      throw new Swap2ExecutionError("swap2: claimSwap2() requires a signing account on the destination chain");
    }
    const signer = signerCandidate as Swap2Signer;
    let providerEnabled = false;
    try { providerEnabled = provider.enabled(); } catch { /* fail closed below */ }
    if (!providerEnabled) throw new Error(`swap2: provider '${name}' is disabled`);
    const unsigned = await provider.buildClaim(sourceTxHash == null ? {intentId} : {intentId, sourceTxHash});
    if (!unsigned) throw new Swap2StatusError("swap2: the claim is not ready yet (attestation pending) — poll the status and retry");
    if (!unsigned.chain || !unsigned.chain.startsWith("eip155:")) {
      throw new Swap2UnsupportedOperationError(`swap2: claim execution is only implemented for EVM destinations (got '${unsigned.chain || "?"}')`);
    }
    if (!unsigned.to || !unsigned.data || !/^0x(?:[0-9a-fA-F]{2})+$/.test(unsigned.data)) {
      throw new Error("swap2: provider returned a malformed claim transaction");
    }
    if (unsigned.serializedTx !== undefined || unsigned.bodyBoc !== undefined || unsigned.typedData !== undefined || unsigned.memo !== undefined || unsigned.approvalAddress !== undefined) {
      throw new Error("swap2: claim must be plain calldata");
    }
    if (unsigned.value !== undefined && unsigned.value !== "0") throw new Error("swap2: a claim must not carry native value");
    const expectedId = unsigned.chain.slice("eip155:".length);
    if (unsigned.chainId !== undefined && String(unsigned.chainId) !== expectedId) {
      throw new Error(`swap2: claim chainId ${unsigned.chainId} does not match ${unsigned.chain}`);
    }
    // Only a contract the provider declares for this chain, and nothing that moves this account's
    // tokens or grants an allowance (the source leg's decodeCall refusals) — round 3, M24.
    if (typeof provider.claimTargets !== "function") {
      throw new Swap2UnsupportedOperationError(`swap2: provider '${name}' declares no claimTargets — a claim may only call contracts the provider names for its chain`);
    }
    const targets = provider.claimTargets(unsigned.chain).map((a) => a.toLowerCase());
    if (!targets.includes(unsigned.to.toLowerCase())) {
      throw new Swap2ValidationError(`swap2: claim target ${unsigned.to} is not a contract '${name}' declares for ${unsigned.chain} — refused`);
    }
    const claimCall = decodeCall({to: unsigned.to, data: unsigned.data, value: 0n});
    if (claimCall.undecodable) throw new Swap2ValidationError("swap2: claim calldata is not hex bytes — refused");
    if (claimCall.transfer || claimCall.approval) {
      throw new Swap2ValidationError(`swap2: claim calldata (${claimCall.method}) moves tokens or grants an allowance — refused`);
    }
    const actual = await readAccountChain(signer);
    if (actual == null) throw new Error(`swap2: destination account chain identity is unavailable for ${unsigned.chain}`);
    const actualText = typeof actual === "string" ? actual : String(actual);
    const actualId = actualText.startsWith("eip155:") ? actualText.slice("eip155:".length) : actualText;
    if (actualId !== expectedId) throw new Error(`swap2: claim is on ${unsigned.chain}, but the account is bound to ${actualText}`);
    this.emitPhase("signing");
    const sent = await signer.sendTransaction({
      to: unsigned.to,
      data: unsigned.data,
      value: 0n,
      chainId: Number(expectedId),
      ...(unsigned.gasLimit ? {gasLimit: BigInt(unsigned.gasLimit)} : {}),
    });
    if (!sent.hash) throw new Swap2ExecutionError("swap2: account did not return a claim transaction hash");
    this.emitPhase("broadcast", {hash: sent.hash});
    // A claim the account saw included and succeed is marked confirmed in the id: a provider that cannot read the
    // destination may take that as the delivery. A claim the account saw revert gets no id with its hash. Any other
    // wait failure (a timeout, the RPC), or an account without the wait, proves nothing: the hash is kept unmarked
    // and the provider's status decides.
    let confirmed = false;
    if (typeof signer.waitForTransaction === "function") {
      try {
        await signer.waitForTransaction(sent.hash);
        confirmed = true;
      } catch (e) {
        const err = e as {name?: unknown; message?: unknown; code?: unknown} | null;
        const timedOut = /timeout|timed out/i.test(String(err?.name ?? "")) || /timed out|timeout/i.test(String(err?.message ?? ""));
        const reverted = err?.code === "reverted" || (!timedOut && /\breverted\b/i.test(String(err?.message ?? "")));
        if (reverted) {
          throw new Swap2ExecutionError(`swap2: the claim transaction ${sent.hash} on ${unsigned.chain} reverted — poll the status of '${id}' and claim again if it is still action-required`, {cause: e});
        }
      }
    }
    // The id to keep polling names the claim (and that it succeeded), so the status can complete without a
    // destination RPC (round 3, M27).
    return {hash: sent.hash, chain: unsigned.chain, id: encodeId(name, intentId, sourceTxHash, sent.hash, confirmed)};
  }

  /**
   * Cancel an order that rests before it settles (CoW Protocol), by the id `swap2()` returned.
   *
   * Default: the free off-chain cancellation — the account signs an EIP-712 `OrderCancellations` message
   * for its own order and the provider hands it to the orderbook. It is best effort: an order a solver
   * already picked up may still settle, so keep polling the status. `{onchain: true}` sends the
   * transaction that invalidates the order in the contract instead (costs gas, final once mined); an
   * order placed by an on-chain transaction (a native-coin sell) can only be cancelled this way, and the
   * same transaction refunds it after it expired.
   *
   * The engine signs nothing but a cancellation of orders this account owns, for GPv2Settlement on the
   * account's chain, and sends nothing but plain calldata to a contract the provider declares
   * (`cancelTargets`). Cancelling stays available when the provider is switched off.
   */
  async cancelSwap2(id: string, account: Swap2Account, options?: {onchain?: boolean}): Promise<{mode: "offchain"; id: string} | {mode: "onchain"; hash: string; chain: string; id: string}> {
    const {provider: name, intentId, sourceTxHash} = decodeId(id);
    const provider = this.providerFor(name);
    if (!provider) throw new Error(`swap2: no swap2 found for id '${id}'`);
    if (typeof provider.buildCancel !== "function") {
      throw new Swap2UnsupportedOperationError(`swap2: provider '${name}' has no cancel step`);
    }
    const signerCandidate = account as Partial<Swap2Signer> | undefined;
    if (!signerCandidate || typeof signerCandidate.sendTransaction !== "function" || typeof signerCandidate.getAddress !== "function") {
      throw new Swap2ExecutionError("swap2: cancelSwap2() requires the signing account that placed the order");
    }
    const signer = signerCandidate as Swap2Signer;
    const self = await signer.getAddress();
    if (typeof self !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(self)) throw new Swap2ExecutionError("swap2: cancelSwap2() requires an EVM account");
    const onchain = options?.onchain === true;
    const unsigned = await provider.buildCancel(sourceTxHash == null ? {intentId} : {intentId, sourceTxHash}, {owner: self, onchain});
    if (!unsigned) throw new Swap2StatusError("swap2: nothing to cancel — the order has settled, expired or was cancelled already");
    if (!unsigned.chain || !unsigned.chain.startsWith("eip155:")) {
      throw new Swap2UnsupportedOperationError(`swap2: cancellation is only implemented for EVM orders (got '${unsigned.chain || "?"}')`);
    }
    const expectedId = unsigned.chain.slice("eip155:".length);
    if (unsigned.chainId !== undefined && String(unsigned.chainId) !== expectedId) {
      throw new Error(`swap2: cancel chainId ${unsigned.chainId} does not match ${unsigned.chain}`);
    }
    if (unsigned.serializedTx !== undefined || unsigned.bodyBoc !== undefined || unsigned.memo !== undefined || unsigned.approvalAddress !== undefined || unsigned.permit !== undefined) {
      throw new Error("swap2: a cancellation must be a typed message or plain calldata");
    }
    if (unsigned.value !== undefined && unsigned.value !== "0") throw new Error("swap2: a cancellation must not carry native value");
    const actual = await readAccountChain(signer);
    if (actual == null) throw new Error(`swap2: account chain identity is unavailable for ${unsigned.chain}`);
    const actualText = typeof actual === "string" ? actual : String(actual);
    const actualId = actualText.startsWith("eip155:") ? actualText.slice("eip155:".length) : actualText;
    if (actualId !== expectedId) throw new Error(`swap2: the order is on ${unsigned.chain}, but the account is bound to ${actualText}`);

    if (unsigned.typedData !== undefined) {
      if (onchain || unsigned.data !== undefined) throw new Error("swap2: provider returned a typed cancellation for an on-chain cancel");
      assertGpv2Cancellation(unsigned.typedData, {self, chainId: Number(expectedId)});
      if (typeof signer.signTypedData !== "function") throw new Swap2ExecutionError("swap2: off-chain cancellation needs an account with signTypedData — pass {onchain: true} to cancel by transaction");
      if (typeof provider.registerCancel !== "function") throw new Swap2UnsupportedOperationError(`swap2: provider '${name}' cannot register a cancellation`);
      const td = JSON.parse(unsigned.typedData) as {domain: unknown; types: Record<string, unknown>; message: unknown};
      const {EIP712Domain: _domain, ...types} = td.types;
      this.emitPhase("signing");
      const signature = await signer.signTypedData({domain: normalizeTypedDomain(td.domain), types, primaryType: "OrderCancellations", message: td.message});
      await provider.registerCancel(intentId, signature);
      return {mode: "offchain", id};
    }

    if (!onchain) {
      throw new Swap2UnsupportedOperationError("swap2: this order can only be cancelled by an on-chain transaction (it costs gas) — call cancelSwap2(id, account, {onchain: true})");
    }
    if (!unsigned.to || !unsigned.data || !/^0x(?:[0-9a-fA-F]{2})+$/.test(unsigned.data)) {
      throw new Error("swap2: provider returned a malformed cancel transaction");
    }
    if (typeof provider.cancelTargets !== "function") {
      throw new Swap2UnsupportedOperationError(`swap2: provider '${name}' declares no cancelTargets — a cancellation may only call contracts the provider names for its chain`);
    }
    const targets = provider.cancelTargets(unsigned.chain).map((a) => a.toLowerCase());
    if (!targets.includes(unsigned.to.toLowerCase())) {
      throw new Swap2ValidationError(`swap2: cancel target ${unsigned.to} is not a contract '${name}' declares for ${unsigned.chain} — refused`);
    }
    const call = decodeCall({to: unsigned.to, data: unsigned.data, value: 0n});
    if (call.undecodable) throw new Swap2ValidationError("swap2: cancel calldata is not hex bytes — refused");
    if (call.transfer || call.approval) {
      throw new Swap2ValidationError(`swap2: cancel calldata (${call.method}) moves tokens or grants an allowance — refused`);
    }
    this.emitPhase("signing");
    const sent = await signer.sendTransaction({
      to: unsigned.to,
      data: unsigned.data,
      value: 0n,
      chainId: Number(expectedId),
      ...(unsigned.gasLimit ? {gasLimit: BigInt(unsigned.gasLimit)} : {}),
    });
    if (!sent.hash) throw new Swap2ExecutionError("swap2: account did not return a cancel transaction hash");
    this.emitPhase("broadcast", {hash: sent.hash});
    return {mode: "onchain", hash: sent.hash, chain: unsigned.chain, id};
  }

  /** The inherited bridge() has no floor field: quote first, then bind execution
   * to that quote's minimum so the inherited convenience API stays safe. */
  override async bridge(options: BridgeOptions): Promise<BridgeResult> {
    const amount = exactPositiveAmount(options.amount, "amount");
    const swap2Options: Swap2Options = {
      fromToken: options.token,
      toToken: options.token,
      toChain: options.targetChain,
      recipient: options.recipient,
      fromTokenAmount: amount,
    };
    const quote = await this.quoteSwap2(swap2Options);
    const result = await this.swap2({...swap2Options, minAmountOut: quote.toTokenAmountMin});
    const fee = result.fees.filter((f) => f.type === "network").reduce((sum, f) => sum + f.amount, 0n);
    const bridgeFee = result.fees.filter((f) => f.type === "protocol").reduce((sum, f) => sum + f.amount, 0n);
    return {hash: result.id, fee, bridgeFee};
  }

  /** Same protection for legacy exact-in swap() calls whose min is optional. */
  override async swap(options: SwapOptions): Promise<SwapResult> {
    if (options.tokenInAmount === undefined) {
      throw new Swap2UnsupportedOperationError("swap2: exact-out swap is not supported by the engine");
    }
    const amount = exactPositiveAmount(options.tokenInAmount, "tokenInAmount");
    const swap2Options: Swap2Options = {
      fromToken: options.tokenIn,
      toToken: options.tokenOut,
      fromTokenAmount: amount,
      // `to` is optional on the legacy API: omit the key rather than passing
      // undefined, so swap2() falls back to the bound account's own address.
      ...(options.to !== undefined ? {recipient: options.to} : {}),
      ...(options.minAmountOut !== undefined ? {minAmountOut: options.minAmountOut} : {}),
    };
    const floor = options.minAmountOut ?? (await this.quoteSwap2(swap2Options)).toTokenAmountMin;
    const result = await this.swap2({...swap2Options, minAmountOut: floor});
    const fee = result.fees.reduce((sum, item) => sum + item.amount, 0n);
    return {hash: result.id, fee, tokenInAmount: result.fromTokenAmount, tokenOutAmount: result.toTokenAmount};
  }

  /** Source chains this protocol can swap from. */
  override async getSupportedChains(): Promise<Swap2SupportedChain[]> {
    if (!this.protocolEnabled()) return [];
    return CC_SOURCE_CHAINS.filter((c: CcChain) => this.chainSupported(c.caip2)).map((c) => ({
      id: c.caip2,
      name: c.label,
      type: chainType(c.caip2),
      nativeToken: c.assets[0]?.symbol ?? "",
    }));
  }

  /** Tokens of the asset catalog on the supported chains, optionally narrowed. */
  override async getSupportedTokens(options?: Swap2SupportedTokensOptions): Promise<Swap2SupportedToken[]> {
    const wantFrom = options?.fromChain != null ? toCaip2(options.fromChain, "") : undefined;
    const wantTo = options?.toChain != null ? toCaip2(options.toChain, "") : undefined;
    if (!this.protocolEnabled() || (wantFrom && wantTo && !this.pairSupported(wantFrom, wantTo))) return [];
    const out: Swap2SupportedToken[] = [];
    for (const c of CC_SOURCE_CHAINS) {
      if (!this.chainSupported(c.caip2)) continue;
      if ((wantFrom || wantTo) && c.caip2 !== wantFrom && c.caip2 !== wantTo) continue;
      for (const a of c.assets) {
        out.push({
          // What quoteSwap2 takes back: the contract, or the symbol of the native coin — never the
          // provider-specific assetId, which is "" for most catalog entries (round 3, M25).
          token: a.contract ?? a.symbol,
          chain: c.caip2,
          symbol: a.symbol,
          decimals: a.decimals,
          ...(a.contract ? {address: a.contract} : {}),
        });
      }
    }
    return out;
  }
}

function structuredCloneSafe<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => structuredCloneSafe(v)) as T;
  const out: Record<string, unknown> = {};
  // An own "__proto__" key assigned would set the copy's prototype: define it as a plain key.
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === "__proto__") Object.defineProperty(out, k, {value: structuredCloneSafe(v), writable: true, enumerable: true, configurable: true});
    else out[k] = structuredCloneSafe(v);
  }
  return out as T;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
