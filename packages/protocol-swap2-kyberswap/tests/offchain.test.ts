// RFQ makers and limit orders: which sources each setting asks for, what a route through them changes in the quote
// (lifetime, providerData.offchain, the build's own output), and how a swap whose maker quote or order no longer
// fills is refused. Default settings keep 0.2.0's request byte for byte.
import {afterEach, describe, expect, it, vi} from "vitest";
import type {Swap2RefusalInfo} from "@anywalletkit/protocol-swap2-core/errors";
import {refusalOf} from "@anywalletkit/protocol-swap2-core/errors";
import {KYBER_LIMIT_ORDER_TTL_MS, KYBER_RFQ_TTL_MS, kyberswapProvider} from "../src/provider.js";
import {KYBER_RFQ_SOURCES, kyberMinimum, kyberSourceKind} from "../src/router.js";
import {RPC, USDC, WETH, params, stub, type Stub} from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

const OUT = 400_000_000_000_000_000n;
const LO_HOP = {pool: "limit_order_pool_0x42_0x83_0xcab2", exchange: "kyberswap-limit-order-v2", poolType: "limit-order"};
const RFQ_HOP = {pool: "pmm_19_0x0b3e_0x8335", exchange: "pmm-19/uniswapv3", poolType: "orderbook"};
const POOL_HOP = {pool: "0xpool", exchange: "uniswapv3", poolType: "uniswapv3"};
const withHops = (...hops: Record<string, unknown>[]): NonNullable<Stub["tamperSummary"]> => (s) => ({...s, route: [hops]});

async function run(config: Record<string, unknown>, o: Stub = {}, p: Record<string, unknown> = {}) {
  const calls: NonNullable<Stub["calls"]> = [];
  vi.stubGlobal("fetch", stub({...o, calls}));
  const refusals: {why: string; info?: Swap2RefusalInfo}[] = [];
  const provider = kyberswapProvider({rpcUrls: RPC, ...config});
  const q = await provider.getQuote({...params(p), onRefusal: (why: string, info?: Swap2RefusalInfo) => refusals.push({why, ...(info ? {info} : {})})} as never);
  const routes = calls.filter((c) => c.url.includes("/api/v1/routes")).map((c) => new URL(c.url));
  return {q, provider, calls, routes, refusals, why: refusals.map((r) => r.why).join("; "), reason: refusals[0]?.info?.reason};
}

describe("source filters", () => {
  it("default: excludeRFQSources=true and nothing else, the 0.2.0 request byte for byte", async () => {
    const {routes} = await run({});
    expect(routes[0]!.search).toBe(`?tokenIn=${USDC}&tokenOut=${WETH}&amountIn=1000000000&gasInclude=true&excludeRFQSources=true`);
  });

  it("default with excludedSources: the 0.2.0 order of parameters", async () => {
    const {routes} = await run({excludedSources: ["curve", "dodo"]});
    expect(routes[0]!.search).toBe(`?tokenIn=${USDC}&tokenOut=${WETH}&amountIn=1000000000&gasInclude=true&excludeRFQSources=true&excludedSources=curve%2Cdodo`);
  });

  it("the deprecated excludeRfqSources: false still asks for everything (as in 0.2.0)", async () => {
    const {routes} = await run({excludeRfqSources: false});
    expect(routes[0]!.search).toBe(`?tokenIn=${USDC}&tokenOut=${WETH}&amountIn=1000000000&gasInclude=true`);
  });

  it('rfq: "exclude", limitOrders: "include": the chain\'s RFQ sources excluded by name, limit orders allowed', async () => {
    const {routes} = await run({limitOrders: "include"});
    expect(routes[0]!.searchParams.has("excludeRFQSources")).toBe(false);
    expect(routes[0]!.searchParams.get("excludedSources")!.split(",")).toEqual(KYBER_RFQ_SOURCES[8453]);
  });

  it('rfq: "include", limitOrders: "exclude": only the limit-order source excluded', async () => {
    const {routes} = await run({rfq: "include", excludedSources: ["curve"]});
    expect(routes[0]!.searchParams.has("excludeRFQSources")).toBe(false);
    expect(routes[0]!.searchParams.get("excludedSources")).toBe("kyberswap-limit-order-v2,curve");
  });

  it("both included: no source filter but the app's own", async () => {
    const {routes} = await run({rfq: "include", limitOrders: "include", excludedSources: ["curve"]});
    expect(routes[0]!.searchParams.has("excludeRFQSources")).toBe(false);
    expect(routes[0]!.searchParams.get("excludedSources")).toBe("curve");
  });

  it("rfq / limitOrders override the deprecated flag for their own sources", async () => {
    const {routes} = await run({excludeRfqSources: false, limitOrders: "exclude"});
    expect(routes[0]!.searchParams.get("excludedSources")).toBe("kyberswap-limit-order-v2");
  });

  it("the execution quote asks /routes with the same filters as the dry one, so review and build draw on the same liquidity", async () => {
    const config = {limitOrders: "include"};
    const dry = await run(config);
    const exec = await run(config, {}, {dry: false});
    expect(exec.routes[0]!.search).toBe(dry.routes[0]!.search);
  });

  it("a setting other than exclude / include is a configuration error", () => {
    expect(() => kyberswapProvider({rfq: "yes" as never})).toThrow(TypeError);
    expect(() => kyberswapProvider({limitOrders: true as never})).toThrow(/limitOrders/);
  });
});

describe("kyberSourceKind", () => {
  it("reads poolType first, then the source id before a fallback name", () => {
    expect(kyberSourceKind(1, "kyberswap-limit-order-v2", "limit-order")).toBe("limit-order");
    expect(kyberSourceKind(1, "kyberswap-limit-order-v2")).toBe("limit-order");
    expect(kyberSourceKind(8453, "pmm-19/uniswapv3", "orderbook")).toBe("rfq");
    expect(kyberSourceKind(8453, "bebop/kipseli-prop", "bebop")).toBe("rfq");
    expect(kyberSourceKind(1, "pmm-99")).toBe("rfq"); // not listed yet, RFQ by its id
    expect(kyberSourceKind(1, "clear-rfq")).toBe("rfq");
    expect(kyberSourceKind(8453, "metric-propamm/aero-cl", "metric-propamm")).toBe("pool");
    expect(kyberSourceKind(1, "uniswap-v4", "uniswap-v4")).toBe("pool");
    expect(kyberSourceKind(1, undefined)).toBe("pool");
  });
});

describe("a route through a limit order or an RFQ maker", () => {
  it("pool-only route: no offchain mark, the module's own lifetime", async () => {
    const t = Date.now();
    const {q} = await run({limitOrders: "include", quoteTtlMs: 45_000}, {tamperSummary: withHops(POOL_HOP)});
    expect(q!.providerData?.offchain).toBeUndefined();
    expect(q!.validUntilMs).toBeGreaterThanOrEqual(t + 45_000);
  });

  it("limit order: marked in providerData, lives no longer than KYBER_LIMIT_ORDER_TTL_MS", async () => {
    const t = Date.now();
    const {q} = await run({limitOrders: "include", quoteTtlMs: 120_000}, {tamperSummary: withHops(LO_HOP, POOL_HOP)});
    expect(q!.providerData?.offchain).toBe("limit-order");
    expect(q!.validUntilMs).toBeLessThanOrEqual(Date.now() + KYBER_LIMIT_ORDER_TTL_MS);
    expect(q!.validUntilMs).toBeGreaterThanOrEqual(t + Math.min(KYBER_LIMIT_ORDER_TTL_MS, 120_000));
  });

  it("RFQ maker: marked, lives no longer than KYBER_RFQ_TTL_MS; both kinds named together", async () => {
    const rfq = await run({rfq: "include", quoteTtlMs: 120_000}, {tamperSummary: withHops(RFQ_HOP)});
    expect(rfq.q!.providerData?.offchain).toBe("rfq");
    expect(rfq.q!.validUntilMs).toBeLessThanOrEqual(Date.now() + KYBER_RFQ_TTL_MS);
    const both = await run({rfq: "include", limitOrders: "include"}, {tamperSummary: withHops(RFQ_HOP, LO_HOP)});
    expect(both.q!.providerData?.offchain).toBe("rfq,limit-order");
  });

  it("a shorter quoteTtlMs still wins", async () => {
    const {q} = await run({limitOrders: "include", quoteTtlMs: 5_000}, {tamperSummary: withHops(LO_HOP)});
    expect(q!.validUntilMs).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  it("execution quote: built, checked and simulated like any other route (the calldata check is unchanged)", async () => {
    const {q, why} = await run({limitOrders: "include"}, {tamperSummary: withHops(LO_HOP, POOL_HOP)}, {dry: false});
    expect(why).toBe("");
    expect(q!.txRequest?.data).toMatch(/^0xe21fd0e9/);
    expect(q!.providerData).toMatchObject({offchain: "limit-order", simulated: "swap"});
  });

  it("the build pays less than the route (the maker fell back to its pool): the quote shows the build's output", async () => {
    const lower = OUT - OUT / 1000n; // 10 bps under: still above the 49 bps minimum
    const {q} = await run({rfq: "include"}, {tamperSummary: withHops(RFQ_HOP), tamperBuild: (b) => ({...b, amountOut: lower.toString()})}, {dry: false});
    expect(q!.destAmount).toBe(lower.toString());
    expect(BigInt(q!.minDestAmount)).toBeGreaterThanOrEqual(kyberMinimum(OUT, 49));
  });

  it("the build pays under the quote's minimum: refused, price_check_failed, nothing built into a quote", async () => {
    const under = kyberMinimum(OUT, 49) - 1n;
    const {q, why, reason} = await run({rfq: "include"}, {tamperSummary: withHops(RFQ_HOP), tamperBuild: (b) => ({...b, amountOut: under.toString()})}, {dry: false});
    expect(q).toBeNull();
    expect(reason).toBe("price_check_failed");
    expect(why).toMatch(/market maker's quote came in under the minimum/);
  });

  it("a pool-only route keeps the route's output even when the build states another (0.2.0 behaviour)", async () => {
    const {q} = await run({}, {tamperBuild: (b) => ({...b, amountOut: "1"})}, {dry: false});
    expect(q!.destAmount).toBe(OUT.toString());
  });
});

describe("preflight: the maker quote or the order no longer fills", () => {
  async function preflight(config: Record<string, unknown>, hops: Record<string, unknown>[], ethCall: NonNullable<Stub["ethCall"]>) {
    const {q, provider} = await run(config, {tamperSummary: withHops(...hops)}, {dry: false});
    vi.stubGlobal("fetch", stub({ethCall}));
    const tx = await provider.buildDeposit!(q!);
    return provider.preflightDeposit!(q!, tx).then(() => null, (e: unknown) => e as Error);
  }

  it("RFQ route reverting (not the minimum): quote_expired, named, nothing sent", async () => {
    const e = await preflight({rfq: "include"}, [RFQ_HOP], "revert-other");
    expect(refusalOf(e)?.reason).toBe("quote_expired");
    expect(e!.message).toMatch(/market maker's quote in this route no longer fills .*Nothing was sent; refresh the quote/);
  });

  it("limit-order route reverting: quote_expired, the limit order named", async () => {
    const e = await preflight({limitOrders: "include"}, [LO_HOP, POOL_HOP], "revert-other");
    expect(refusalOf(e)?.reason).toBe("quote_expired");
    expect(e!.message).toMatch(/limit order in this route no longer fills/);
  });

  it("the router's minimum check stays price_check_failed on an RFQ route", async () => {
    const e = await preflight({rfq: "include"}, [RFQ_HOP], "revert-min");
    expect(refusalOf(e)?.reason).toBe("price_check_failed");
  });

  it("an RFQ route that still fills passes", async () => {
    expect(await preflight({rfq: "include"}, [RFQ_HOP], "ok")).toBeNull();
  });

  it("a pool-only route reverting stays simulation_failed (unchanged)", async () => {
    const e = await preflight({}, [POOL_HOP], "revert-other");
    expect(refusalOf(e)?.reason).toBe("simulation_failed");
  });
});
