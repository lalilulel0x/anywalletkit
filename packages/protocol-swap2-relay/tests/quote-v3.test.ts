// Answers read from Relay's POST /quote/v3 itself (2026-12-03, with an API key, placeholder addresses), trimmed to
// the fields the module reads (fixtures/quotes-v3/). The recorded v2 answers the other tests use are reshaped to this
// shape; these pin the shape to what Relay really sends.
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import type {QuoteParams} from "@anywalletkit/protocol-swap2-core/types";
import {forgetClearedOrders} from "../src/cleared.js";
import {RELAY_DEPOSIT_ERC20, RELAY_DEPOSIT_NATIVE, relayChain} from "../src/config.js";
import {relayProvider} from "../src/provider.js";
import {relayVerifyQuote} from "../src/verify.js";
import {ALL_V3, depositOf, loadQuoteV3, protoOf, type QuoteFixture} from "./fixtures.js";

const NATIVE = "0x0000000000000000000000000000000000000000";
/** Same token on both sides: whatever the input and the expected output differ by is Relay's fee. */
const SAME_ASSET = ["arb-usdc_base-usdc", "base-eth_arb-eth", "base-usdc_op-usdc", "linea-eth_base-eth"];

function paramsOf(f: QuoteFixture, reasons: string[]): QuoteParams {
  return {
    sourceChain: f.request.sourceChain, destChain: f.request.destChain, sourceToken: f.request.sourceToken, destToken: f.request.destToken,
    amountIn: f.request.amount, destAddress: f.request.recipient, refundAddress: f.request.depositor, dry: false,
    onRefusal: (r) => reasons.push(r),
  };
}
async function quoted(name: string) {
  const f = loadQuoteV3(name);
  vi.setSystemTime(f.request.nowMs);
  const asked: {url: string; body: Record<string, unknown>; headers: Record<string, string>}[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    asked.push({url: String(url), body: JSON.parse(init!.body as string) as Record<string, unknown>, headers: init!.headers as Record<string, string>});
    return new Response(JSON.stringify(f.response), {status: 200});
  }) as typeof fetch;
  const provider = relayProvider({fetchImpl, apiKey: "test-key-not-a-real-one"});
  const reasons: string[] = [];
  const params = paramsOf(f, reasons);
  const quote = await provider.getQuote(params);
  return {f, provider, params, quote, reasons, asked};
}

beforeEach(() => { vi.useFakeTimers({toFake: ["Date"]}); forgetClearedOrders(); });
afterEach(() => { vi.useRealTimers(); });

describe("live /quote/v3 answers", () => {
  it("cover the corridors this file is about", () => {
    expect([...ALL_V3].sort()).toEqual(["arb-arb_base-eth", "arb-usdc_base-usdc", "arb-usdc_base-usdc.appfee", "arb-usdc_base-usdc.topup", "base-eth_arb-eth", "base-usdc_op-usdc", "linea-eth_base-eth"]);
  });

  for (const name of SAME_ASSET) {
    it(`${name}: verified, built and preflighted; the request id is the answer's, the fee is swap + execution + platform`, async () => {
      const {f, provider, params, quote, reasons, asked} = await quoted(name);
      expect(reasons).toEqual([]);
      expect(asked).toHaveLength(1);
      expect(asked[0]!.url).toBe("https://api.relay.link/quote/v3");
      expect(asked[0]!.headers["x-api-key"]).toBe("test-key-not-a-real-one");
      for (const gone of ["useExternalLiquidity", "useFallbacks", "protocolVersion", "useRebalancer", "userOperationGasOverhead", "source"]) expect(asked[0]!.body).not.toHaveProperty(gone);
      expect(asked[0]!.body.includeProtocolData).toBe(true);
      expect(quote).not.toBeNull();
      expect(quote!.intentId).toBe(`relay:${f.response.requestId}`);
      expect(relayVerifyQuote(params, quote!)).toBeNull();

      const pay = protoOf(f).orderData.output.payments[0]!;
      expect(quote!.destAmount).toBe(pay.expectedAmount);
      expect(quote!.minDestAmount).toBe(pay.minimumAmount);
      const {swap, execution, platform, app, currency} = f.response.fees;
      expect(app.amount).toBe("0");
      const fee = BigInt(swap.amount) + BigInt(execution.amount) + BigInt(platform.amount);
      expect(fee).toBeGreaterThan(0n);
      expect(BigInt(f.request.amount) - BigInt(pay.expectedAmount)).toBe(fee);
      expect(quote!.fees).toEqual([{type: "protocol", amount: fee.toString(), token: currency.address.toLowerCase(), included: true, description: "Relay fee"}]);
      expect(quote!.feeUsd).toBeCloseTo(-(Number(swap.usd) + Number(execution.usd) + Number(platform.usd)), 9);
      expect(quote!.feeUsd).toBeGreaterThan(0);

      const native = f.request.sourceToken === NATIVE;
      const depository = relayChain(f.request.sourceChain)!.depository;
      // The deposit step's own gas, doubled (or the module's floor, whichever is more).
      expect(BigInt(quote!.txRequest!.gasLimit!)).toBeGreaterThanOrEqual(2n * BigInt(depositOf(f).gas!));
      const tx = await provider.buildDeposit(quote!);
      expect(tx.to).toBe(depository);
      expect(tx.data!.slice(0, 10)).toBe(native ? RELAY_DEPOSIT_NATIVE : RELAY_DEPOSIT_ERC20);
      expect(tx.data).toBe(depositOf(f).data.toLowerCase());
      expect(tx.approvalAddress).toBe(native ? undefined : depository);
      await expect(provider.preflightDeposit!(quote!, tx)).resolves.toBeUndefined();
    });
  }

  it("a route that first swaps on the source chain calls a router, not the depository (tx-target)", async () => {
    const {quote, reasons} = await quoted("arb-arb_base-eth");
    expect(quote).toBeNull();
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/\[tx-target\]$/);
  });
  it("an app fee shows in fees.app and is refused (app-fee)", async () => {
    const {f, quote, reasons} = await quoted("arb-usdc_base-usdc.appfee");
    expect(f.response.fees.app.amount).toBe("750000");
    expect(quote).toBeNull();
    expect(reasons[0]).toMatch(/\[app-fee\]$/);
  });
  it("a gas top-up shows in details.currencyGasTopup and is refused (gas-topup)", async () => {
    const {quote, reasons} = await quoted("arb-usdc_base-usdc.topup");
    expect(quote).toBeNull();
    expect(reasons[0]).toMatch(/\[gas-topup\]$/);
  });
});
