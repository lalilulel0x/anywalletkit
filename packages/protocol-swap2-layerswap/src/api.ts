import {anySignal, redactUrls, timeoutSignal, tonRawAddress} from "@anywalletkit/protocol-swap2-core/util";
import {httpRefusal, type Swap2RefusalInfo, type Swap2RefusalReason} from "@anywalletkit/protocol-swap2-core/errors";
import {LAYERSWAP_NON_EVM, evmChainId} from "./config.js";

/**
 * Layerswap's v2 API as this module reads it: JSON envelopes `{data}` / `{error: {code, message}}`, and HTTP 400 with
 * an EMPTY body for a request that fails model binding (a bad enum, wrong casing) — both handled. Amounts in requests
 * and answers are JSON numbers; the exact ones are only `deposit_actions[].amount_in_base_units` (strings), so every
 * amount this module sends is written as an exact decimal literal and every amount it signs is the base-unit string.
 */

const MAX_BODY = 1024 * 1024;
/**
 * `GET /networks` alone may be larger: 2.66 MB on 2026-12-01 (63 networks, hundreds of tokens on each big EVM chain since
 * Layerswap added DEX hops). The provider reads it once per 15-minute cache window and keeps only names, chain ids and token symbols, contracts and decimals.
 */
export const MAX_NETWORKS_BODY = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

/** Layerswap's error codes (docs.layerswap.io/api/errors, plus the ones seen live 2026-12-01) → why there is no quote. */
export const LAYERSWAP_ERROR_REASONS: Readonly<Record<string, Swap2RefusalReason>> = Object.freeze(Object.assign(Object.create(null) as Record<string, Swap2RefusalReason>, {
  ROUTE_NOT_FOUND_ERROR: "unsupported_pair",
  VALIDATION_ERROR: "unsupported_pair",
  UNSUPPORTED_GASLESS_SOURCE: "unsupported_pair",
  LESS_THAN_MIN_ERROR: "amount_too_small",
  GREATER_THAN_MAX_ERROR: "amount_too_large",
  INVALID_ADDRESS_ERROR: "recipient_mismatch",
  UNACTIVATED_ADDRESS_ERROR: "recipient_mismatch",
  REFUND_ADDRESS_MISSING: "policy_refused",
  DUPLICATE_REFERENCE_ID: "policy_refused",
  PRICE_IMPACT_TOO_HIGH: "price_check_failed",
  API_KEY_FORBIDDEN: "key_rejected",
  UNEXPECTED_ERROR: "upstream_unavailable",
  NOT_FOUND: "upstream_unavailable",
}));

export interface LayerswapAnswer {
  ok: boolean;
  status: number;
  /** The parsed body, or null for an empty / non-JSON one. */
  body: {data?: unknown; error?: {code?: unknown; message?: unknown}} | null;
  retryAfter: string | null;
}

export interface LayerswapClientConfig {
  baseUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

export function clip(text: string, max = 240): string {
  const t = redactUrls(text).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

export function layerswapClient(config: LayerswapClientConfig, defaultBase: string) {
  const base = (config.baseUrl ?? defaultBase).replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) throw new Error("layerswap: baseUrl must use http or https");
  if (config.apiKey !== undefined && (typeof config.apiKey !== "string" || !/^[\x21-\x7e]{1,256}$/.test(config.apiKey))) {
    throw new Error("layerswap: apiKey must be a printable string");
  }
  const doFetch: typeof fetch = (input, init) => (config.fetchImpl ?? fetch)(input, init);
  const headers = (json: boolean): Record<string, string> => ({
    accept: "application/json",
    ...(json ? {"content-type": "application/json"} : {}),
    ...(config.apiKey ? {"X-LS-APIKEY": config.apiKey} : {}),
  });

  async function call(method: "GET" | "POST", path: string, opts: {query?: Record<string, string>; body?: string; signal?: AbortSignal; timeoutMs?: number; maxBody?: number} = {}): Promise<LayerswapAnswer> {
    const qs = opts.query ? `?${new URLSearchParams(opts.query).toString()}` : "";
    const timeout = timeoutSignal(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const res = await doFetch(`${base}${path}${qs}`, {
      method,
      headers: headers(opts.body !== undefined),
      ...(opts.body !== undefined ? {body: opts.body} : {}),
      signal: opts.signal ? anySignal([opts.signal, timeout]) : timeout,
    });
    const text = await res.text();
    if (text.length > (opts.maxBody ?? MAX_BODY)) throw new Error("layerswap: response too large");
    let body: LayerswapAnswer["body"] = null;
    if (text.trim() !== "") {
      try {
        const parsed = JSON.parse(text) as unknown;
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as LayerswapAnswer["body"];
      } catch { body = null; }
    }
    return {ok: res.ok, status: res.status, body, retryAfter: res.headers?.get?.("retry-after") ?? null};
  }

  return {
    base,
    get: (path: string, query?: Record<string, string>, signal?: AbortSignal, timeoutMs?: number, maxBody?: number) =>
      call("GET", path, {...(query ? {query} : {}), ...(signal ? {signal} : {}), ...(timeoutMs ? {timeoutMs} : {}), ...(maxBody ? {maxBody} : {})}),
    post: (path: string, body: string, signal?: AbortSignal, timeoutMs?: number) =>
      call("POST", path, {body, ...(signal ? {signal} : {}), ...(timeoutMs ? {timeoutMs} : {})}),
  };
}

export type LayerswapClient = ReturnType<typeof layerswapClient>;

/**
 * Why an answer is not a usable one: a 429 with its wait first, then Layerswap's own code, then the status. An empty
 * 400 is a request the API could not bind (a parameter it does not take for this route): `unsupported_pair`.
 */
export function answerRefusal(a: LayerswapAnswer): {text: string; info: Swap2RefusalInfo} {
  const code = typeof a.body?.error?.code === "string" ? a.body.error.code : "";
  const message = typeof a.body?.error?.message === "string" ? clip(a.body.error.message) : "";
  const byStatus = httpRefusal(a.status, a.retryAfter);
  const text = code ? `${clip(code, 60)}${message ? `: ${message}` : ""}` : a.body === null ? `HTTP ${a.status} with no body` : `HTTP ${a.status}`;
  if (byStatus?.reason === "rate_limited") return {text, info: byStatus};
  const byCode = code && Object.prototype.hasOwnProperty.call(LAYERSWAP_ERROR_REASONS, code) ? LAYERSWAP_ERROR_REASONS[code]! : undefined;
  if (byCode) return {text, info: byCode === "upstream_unavailable" || byCode === "key_rejected" ? {reason: byCode, httpStatus: a.status} : {reason: byCode}};
  if (a.status === 400 && a.body === null) return {text, info: {reason: "unsupported_pair"}};
  if (byStatus) return {text, info: byStatus};
  return {text, info: a.body?.error ? {reason: "no_route"} : {reason: "upstream_unavailable", httpStatus: a.status}};
}

// ── Amounts ─────────────────────────────────────────────────────────────────

/** Base units → an exact decimal literal ("1.5", "0.000001", "25"); never exponent notation. */
export function unitsToDecimal(units: bigint, decimals: number): string {
  if (units < 0n) throw new Error("layerswap: negative amount");
  const digits = units.toString(10).padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const frac = decimals > 0 ? digits.slice(digits.length - decimals).replace(/0+$/, "") : "";
  return frac ? `${whole}.${frac}` : whole;
}

/**
 * A JSON number from Layerswap (a float) → base units, rounded DOWN, so an amount shown or held as a minimum is never
 * more than Layerswap said. Null for anything that is not a finite, non-negative number.
 */
export function decimalToUnits(value: unknown, decimals: number): bigint | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1e30) return null;
  let text = String(value);
  if (/e/i.test(text)) text = value.toFixed(Math.min(100, Math.max(decimals, 20)));
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) return null;
  const frac = (m[2] ?? "").slice(0, decimals).padEnd(decimals, "0");
  return BigInt(m[1]! + frac);
}

/** An exact base-unit string from the API ("0", "1500000"); null otherwise. */
export function baseUnits(value: unknown): bigint | null {
  return typeof value === "string" && /^(?:0|[1-9]\d{0,77})$/.test(value) ? BigInt(value) : null;
}

// ── Networks and tokens ─────────────────────────────────────────────────────

export interface LayerswapToken {
  symbol: string;
  contract: string | null;
  decimals: number;
}

export interface LayerswapNetwork {
  name: string;
  type: string;
  chainId: string | null;
  tokens: LayerswapToken[];
}

/** `GET /networks` → the networks this module can name, tokens with a symbol and whole decimals only. */
export function parseNetworks(data: unknown): LayerswapNetwork[] {
  if (!Array.isArray(data)) throw new Error("layerswap: /networks did not answer a list");
  const out: LayerswapNetwork[] = [];
  for (const n of data as Array<Record<string, unknown>>) {
    if (!n || typeof n !== "object" || typeof n.name !== "string" || typeof n.type !== "string") continue;
    const tokens: LayerswapToken[] = [];
    for (const t of Array.isArray(n.tokens) ? (n.tokens as Array<Record<string, unknown>>) : []) {
      if (!t || typeof t.symbol !== "string" || !/^[\x21-\x7e]{1,40}$/.test(t.symbol)) continue;
      if (typeof t.decimals !== "number" || !Number.isInteger(t.decimals) || t.decimals < 0 || t.decimals > 36) continue;
      if (t.contract !== null && t.contract !== undefined && typeof t.contract !== "string") continue;
      tokens.push({symbol: t.symbol, contract: typeof t.contract === "string" && t.contract !== "" ? t.contract : null, decimals: t.decimals});
    }
    out.push({name: n.name, type: n.type, chainId: n.chain_id === null || n.chain_id === undefined ? null : String(n.chain_id), tokens});
  }
  return out;
}

/** The Layerswap network for one of our chains. */
export function networkFor(caip2: string, networks: readonly LayerswapNetwork[]): LayerswapNetwork | undefined {
  const id = evmChainId(caip2);
  if (id !== null) return networks.find((n) => n.type === "evm" && n.chainId === String(id));
  const name = Object.prototype.hasOwnProperty.call(LAYERSWAP_NON_EVM, caip2) ? LAYERSWAP_NON_EVM[caip2] : undefined;
  return name ? networks.find((n) => n.name === name) : undefined;
}

/** A token contract in the form two spellings of it compare equal in (EVM lowercase, TON raw), or null for native. */
export function tokenKey(caip2: string, contract: string | null | undefined): string | null {
  if (contract === null || contract === undefined || contract === "" || /^0x0{40}$/i.test(contract)) return null;
  if (caip2.startsWith("eip155:")) return contract.toLowerCase();
  if (caip2.startsWith("ton:")) return tonRawAddress(contract) ?? `?${contract}`;
  return contract;
}

/** Our token (its contract, or null for the chain's native coin) on Layerswap's list for that network. */
export function tokenOn(caip2: string, network: LayerswapNetwork, contract: string | null): LayerswapToken | undefined {
  const want = tokenKey(caip2, contract);
  return network.tokens.find((t) => tokenKey(caip2, t.contract) === want);
}

/** An address in the form two spellings of it compare equal in, per chain family. */
export function addressKey(caip2: string, address: unknown): string | null {
  if (typeof address !== "string" || address.trim() === "") return null;
  const a = address.trim();
  if (caip2.startsWith("eip155:")) return /^0x[0-9a-fA-F]{40}$/.test(a) ? a.toLowerCase() : null;
  if (caip2.startsWith("ton:")) return tonRawAddress(a);
  return a;
}
