// Real KyberSwap answers for routes through limit orders / RFQ makers (fixtures/offchain, recorded 2026-11-30; how,
// in each file's note): GET /routes exactly as the module asks for that setting, POST /route/build of the
// route, and the one built call simulated at delays after the quote. Replayed here: the module asks byte for byte
// what was recorded, the route passes the calldata check and kyberVerifyQuote unchanged, and the same call replayed as
// it answered once the order had gone (121 s after the quote) is refused before signing, never executed.
import {readdirSync, readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {afterEach, describe, expect, it, vi} from "vitest";
import {refusalOf, type Swap2RefusalInfo} from "@anywalletkit/protocol-swap2-core/errors";
import type {QuoteParams} from "@anywalletkit/protocol-swap2-core/types";
import {KYBER_LIMIT_ORDER_TTL_MS, KYBER_RFQ_TTL_MS, kyberswapProvider} from "../src/provider.js";
import {KYBER_NATIVE, kyberSourceKind, kyberVerifyQuote} from "../src/router.js";

afterEach(() => vi.unstubAllGlobals());

interface Simulation {afterQuoteS: number; status: string; error?: string | null; returnData?: string}
interface Recording {
  name: string;
  request: {chainId: number; tokenIn: string; tokenOut: string; amountIn: string; sender: string; recipient: string; slippageBps: number; rfq: "exclude" | "include"; limitOrders: "exclude" | "include"; query: string};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  routes: {code: number; data: {routeSummary: Record<string, any>; routerAddress: string}};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  build: {status: number; code: number; message?: string; data?: Record<string, any>};
  simulations: Simulation[];
}

const dir = fileURLToPath(new URL("../fixtures/offchain/", import.meta.url));
const RECORDINGS: Recording[] = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => ({name: f.slice(0, -5), ...(JSON.parse(readFileSync(`${dir}${f}`, "utf8")) as Omit<Recording, "name">)}));
const ZERO = "0x0000000000000000000000000000000000000000";
const token = (t: string) => (t.toLowerCase() === KYBER_NATIVE.toLowerCase() ? ZERO : t);
const BIG = `0x${(10n ** 40n).toString(16).padStart(64, "0")}`;

/** The user's 50 bps: the module asks KyberSwap for 49, as recorded. Unlisted tokens carry their decimals. */
const paramsOf = (r: Recording, dry: boolean): QuoteParams => ({
  sourceChain: `eip155:${r.request.chainId}`, destChain: `eip155:${r.request.chainId}`, sourceToken: token(r.request.tokenIn), sourceDecimals: 18, destToken: token(r.request.tokenOut),
  amountIn: r.request.amountIn, destAddress: r.request.recipient, refundAddress: r.request.sender, sender: r.request.sender, slippageBps: 50, dry,
}) as QuoteParams;

/**
 * The recorded API answers; the wallet holds the input and has approved it (as after the approval). The router call
 * succeeds, or — `gone` — answers as the recorded simulation `gone` did.
 */
function replay(r: Recording, queries: string[], gone?: Simulation): typeof fetch {
  return vi.fn(async (url: string, init: {body?: string} = {}) => {
    const u = String(url);
    if (u.includes("/api/v1/routes")) {
      queries.push(new URL(u).search.slice(1));
      return new Response(JSON.stringify(r.routes));
    }
    if (u.includes("/api/v1/route/build")) {
      const {status, ...body} = r.build;
      return new Response(JSON.stringify(body), {status});
    }
    const call = JSON.parse(init.body ?? "{}") as {method?: string; params?: [{to?: string; data?: string}]};
    if (call.method === "eth_getBalance") return new Response(JSON.stringify({jsonrpc: "2.0", id: 1, result: BIG}));
    if (call.method === "eth_call") {
      const data = call.params?.[0]?.data ?? "";
      if (/^0x(70a08231|dd62ed3e)/.test(data)) return new Response(JSON.stringify({jsonrpc: "2.0", id: 1, result: BIG}));
      if (gone) return new Response(JSON.stringify({jsonrpc: "2.0", id: 1, error: {code: 3, message: gone.error ?? "execution reverted", data: gone.returnData ?? "0x"}}));
      return new Response(JSON.stringify({jsonrpc: "2.0", id: 1, result: "0x"}));
    }
    return new Response("{}", {status: 404});
  }) as unknown as typeof fetch;
}

async function quoteOf(r: Recording, dry: boolean, config: Record<string, unknown> = {rfq: r.request.rfq, limitOrders: r.request.limitOrders}) {
  const queries: string[] = [];
  vi.stubGlobal("fetch", replay(r, queries));
  const refusals: {why: string; info?: Swap2RefusalInfo}[] = [];
  const provider = kyberswapProvider({rpcUrls: {[r.request.chainId]: ["https://rpc.test"]}, ...config});
  const p = paramsOf(r, dry);
  const q = await provider.getQuote({...p, onRefusal: (why: string, info?: Swap2RefusalInfo) => refusals.push({why, ...(info ? {info} : {})})} as never);
  return {q, p, provider, queries, why: refusals.map((x) => x.why).join("; "), reason: refusals[0]?.info?.reason};
}

const kindsOf = (r: Recording) => new Set(r.routes.data.routeSummary.route.flat().map((h: {exchange?: string; poolType?: string}) => kyberSourceKind(r.request.chainId, h.exchange, h.poolType)));

describe("recorded routes through limit orders and RFQ makers", () => {
  it("there are recordings, each a route with off-chain liquidity", () => {
    expect(RECORDINGS.length).toBeGreaterThan(0);
    for (const r of RECORDINGS) expect(kindsOf(r).has("rfq") || kindsOf(r).has("limit-order")).toBe(true);
  });

  for (const r of RECORDINGS) {
    describe(r.name, () => {
      const kind = [...(kindsOf(r).has("rfq") ? ["rfq"] : []), ...(kindsOf(r).has("limit-order") ? ["limit-order"] : [])].join(",");

      it("the module asks GET /routes byte for byte as recorded for its setting, dry and for execution alike", async () => {
        const dry = await quoteOf(r, true);
        const exec = await quoteOf(r, false);
        expect(dry.queries).toEqual([r.request.query]);
        expect(exec.queries).toEqual([r.request.query]);
      });

      it("default settings ask what 0.2.0 asked (excludeRFQSources=true), never the recorded filter", async () => {
        const {queries} = await quoteOf(r, true, {});
        expect(queries[0]).toBe(`tokenIn=${r.request.tokenIn}&tokenOut=${r.request.tokenOut}&amountIn=${r.request.amountIn}&gasInclude=true&excludeRFQSources=true`);
      });

      if (r.build.code === 0) {
        it(`execution quote: built, passes the calldata check and kyberVerifyQuote, marked "${kind}" and timed for it`, async () => {
          const t = Date.now();
          const {q, p, why, provider} = await quoteOf(r, false);
          expect(why).toBe("");
          expect(q!.txRequest?.data).toBe(r.build.data!.data);
          expect(kyberVerifyQuote(p, q!)).toBeNull();
          expect(q!.providerData?.offchain).toBe(kind);
          const cap = Math.min(...(kind.includes("rfq") ? [KYBER_RFQ_TTL_MS] : []), ...(kind.includes("limit-order") ? [KYBER_LIMIT_ORDER_TTL_MS] : []));
          expect(q!.validUntilMs).toBeLessThanOrEqual(Date.now() + cap);
          expect(q!.validUntilMs).toBeGreaterThanOrEqual(t + Math.min(cap, 30_000) - 1_000);
          // the build's own output, never more than the route's
          expect(BigInt(q!.destAmount)).toBeLessThanOrEqual(BigInt(r.routes.data.routeSummary.amountOut));
          const tx = await provider.buildDeposit!(q!);
          expect(tx.data).toBe(r.build.data!.data);
          // preflight passes while the call still runs, as recorded right after the quote
          expect(r.simulations[0]!.status).toBe("0x1");
          await expect(provider.preflightDeposit!(q!, tx)).resolves.toBeUndefined();
        });

        const gone = r.simulations.find((s) => s.status !== "0x1");
        if (gone) {
          it(`the same call once its ${kind} had gone (${gone.afterQuoteS} s after the quote: "${gone.error}") is refused before signing: quote_expired`, async () => {
            const {q, provider} = await quoteOf(r, false);
            const tx = await provider.buildDeposit!(q!);
            vi.stubGlobal("fetch", replay(r, [], gone));
            const e = await provider.preflightDeposit!(q!, tx).then(() => null, (x: unknown) => x as Error);
            expect(e).not.toBeNull();
            expect(refusalOf(e)?.reason).toBe("quote_expired");
            expect(e!.message).toMatch(/no longer fills .*Nothing was sent; refresh the quote/);
          });
        }
      } else {
        it(`a failed build (${r.build.code} ${r.build.message}) is a refusal, never a transaction`, async () => {
          const {q, why} = await quoteOf(r, false);
          expect(q).toBeNull();
          expect(why).toMatch(/^kyberswap: build: /);
        });
      }
    });
  }
});
