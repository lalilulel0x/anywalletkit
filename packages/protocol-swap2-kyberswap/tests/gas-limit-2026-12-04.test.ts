// 2026-12-04 (Ethereum, 19 WETH → USDC): a KyberSwap swap went out with the wallet's own estimate × 1.2 and ran out
// of gas. The build's `gas` is now carried as the swap's `venueGas` — a floor for the limit the engine sends
// (max(the account's estimate, it) × 1.3 + 100 000), never a ceiling — and stands in for the quote's `gasEstimate`
// when the route stated none. Stubbed API, RPC and account only — no network, no keys.
import {afterEach, describe, expect, it, vi} from "vitest";
import {createMockAccount} from "@anywalletkit/conformance";
import {remoteProvider} from "@anywalletkit/protocol-swap2-core/remote";
import type {Swap2RefusalInfo} from "@anywalletkit/protocol-swap2-core/errors";
import {kyberswapProvider} from "../src/provider.js";
import {KyberswapSwap2Protocol} from "../src/protocol.js";
import {KYBER_ROUTER_V2, kyberPins} from "../src/router.js";
import {ME, RPC, USDC, WETH, params, stub, type Stub} from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

async function quote(o: Stub = {}, p: Record<string, unknown> = {dry: false, sender: ME}) {
  vi.stubGlobal("fetch", stub(o));
  const refusals: {why: string; info?: Swap2RefusalInfo}[] = [];
  const q = await kyberswapProvider({rpcUrls: RPC}).getQuote({...params(p), onRefusal: (why: string, info?: Swap2RefusalInfo) => refusals.push({why, ...(info ? {info} : {})})} as never);
  return {q, why: refusals.map((r) => r.why).join("; ")};
}
const withBuildGas = (gas: unknown): Stub => ({tamperBuild: (b) => ({...b, gas})});

describe("the execution quote carries the build's gas as venueGas", () => {
  it("on the transaction, and the build hands it to the engine unchanged", async () => {
    const {q} = await quote(withBuildGas("1949706"));
    expect(q!.txRequest).toMatchObject({to: KYBER_ROUTER_V2, venueGas: "1949706", approvalAddress: KYBER_ROUTER_V2});
    expect(q!.txRequest!.gasLimit).toBeUndefined();
    // The route's own figure stays the quote's gasEstimate (330 498 in the stub).
    expect(q).toMatchObject({gasEstimate: "330498", gasEstimateSource: "venue"});
    expect(await kyberswapProvider({rpcUrls: RPC}).buildDeposit(q!)).toMatchObject({to: KYBER_ROUTER_V2, venueGas: "1949706"});
  });

  it("takes a decimal string from 21 000 to 10 000 000", async () => {
    for (const gas of ["21000", "330498", "10000000"]) expect((await quote(withBuildGas(gas))).q!.txRequest!.venueGas).toBe(gas);
  });

  it("a missing or malformed build gas is left out, and the quote stands", async () => {
    for (const gas of [undefined, null, "abc", "999", "20999", "10000001", "0x1dcd65", "01949706", " 1949706", 1_949_706, ""]) {
      const {q, why} = await quote(withBuildGas(gas));
      expect(q, `${String(gas)}: ${why}`).not.toBeNull();
      expect(q!.txRequest, String(gas)).not.toHaveProperty("venueGas");
      expect(await kyberswapProvider({rpcUrls: RPC}).buildDeposit(q!)).not.toHaveProperty("venueGas");
    }
  });

  it("is the quote's gasEstimate when the route states none", async () => {
    const noRouteGas: Stub = {tamperSummary: (s) => ({...s, gas: "0"}), tamperBuild: (b) => ({...b, gas: "1949706"})};
    const {q} = await quote(noRouteGas);
    expect(q).toMatchObject({gasEstimate: "1949706", gasEstimateSource: "venue"});
    // A dry quote has no build: still none.
    const dry = await quote(noRouteGas, {});
    expect(dry.q!.gasEstimate).toBeUndefined();
    expect(dry.q!.gasEstimateSource).toBeUndefined();
  });

  it("a remote stub with kyberPins declares ownGasEstimate", () => {
    expect(kyberPins.ownGasEstimate).toBe(true);
    expect(remoteProvider({name: "kyberswap", baseUrl: "https://backend.example/api/v2/swap2", ...kyberPins}).ownGasEstimate).toBe(true);
  });
});

describe("the engine sends the swap with max(estimate, build gas) × 1.3 + 100 000", () => {
  async function swap(buildGas: unknown, estimate: bigint | undefined, sale: "token" | "native" = "token") {
    vi.stubGlobal("fetch", stub({...withBuildGas(buildGas), ...(sale === "native" ? {out: 3_000_000_000n} : {})}));
    const account = createMockAccount({address: ME, chain: "eip155:8453", balance: 10n ** 30n, ...(estimate !== undefined ? {gas: estimate} : {})});
    const p = new KyberswapSwap2Protocol(account, {fromChain: "eip155:8453", rpcUrls: RPC});
    await p.swap2(sale === "token"
      ? {fromToken: "USDC", toToken: WETH, toChain: 8453, recipient: ME, fromTokenAmount: 1_000_000_000n, minAmountOut: 390_000_000_000_000_000n}
      : {fromToken: "ETH", toToken: USDC, toChain: 8453, recipient: ME, fromTokenAmount: 10n ** 18n, minAmountOut: 2_900_000_000n});
    const swapTx = (account.sent as {to?: string; gasLimit?: bigint}[]).filter((t) => t.to === KYBER_ROUTER_V2);
    expect(swapTx).toHaveLength(1);
    return swapTx[0]!.gasLimit;
  }

  it("the build's gas above the account's estimate is the floor (preflightDeposit still passes)", async () => {
    expect(await swap("1949706", 989_280n)).toBe(2_634_618n);
    expect(await swap("1949706", 989_280n, "native")).toBe(2_634_618n);
  });

  it("a build gas below the estimate never lowers it", async () => {
    expect(await swap("330498", 1_000_000n)).toBe(1_400_000n);
  });

  it("missing or malformed build gas: the estimate alone", async () => {
    expect(await swap(undefined, 1_000_000n)).toBe(1_400_000n);
    expect(await swap("garbage", 1_000_000n)).toBe(1_400_000n);
  });

  it("an account that does not report its estimate: no limit, as before", async () => {
    expect(await swap("1949706", undefined)).toBeUndefined();
  });
});
