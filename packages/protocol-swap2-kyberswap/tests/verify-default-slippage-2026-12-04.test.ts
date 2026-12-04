// kyberVerifyQuote — the app's check of a (remote) KyberSwap quote — holds the minimum to the provider's default
// slippage when the request names none. Without it, a backend's minimum of one unit with matching calldata passed.
import {describe, expect, it} from "vitest";
import type {Quote, QuoteParams} from "@anywalletkit/protocol-swap2-core/types";
import {KYBER_DEFAULT_SLIPPAGE_BPS, kyberMinimum, kyberVerifyQuote} from "../src/router.js";

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ME = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OUT = 2_500_000_000n;
const params = (over: Partial<QuoteParams> = {}): QuoteParams => ({
  sourceChain: "eip155:8453", destChain: "eip155:8453", sourceToken: "ETH", destToken: USDC,
  amountIn: "1000000000000000000", destAddress: ME, refundAddress: ME, dry: true, ...over,
});
const quote = (min: bigint): Quote => ({
  provider: "kyberswap", intentId: "kyberswap:dry", depositAddress: "", depositMemo: null,
  sourceAmount: "1000000000000000000", destAmount: OUT.toString(), minDestAmount: min.toString(),
  feeUsd: 0, etaSeconds: 30, reliability: 1, validUntilMs: Date.now() + 30_000,
});

describe("kyberVerifyQuote without a requested slippage", () => {
  it("the default is the provider's 50 bps", () => {
    expect(KYBER_DEFAULT_SLIPPAGE_BPS).toBe(50);
  });
  it("refuses a minimum below the default floor (a backend's one unit)", () => {
    expect(kyberVerifyQuote(params(), quote(1n))).toMatch(/more slippage than requested/);
    expect(kyberVerifyQuote(params(), quote(kyberMinimum(OUT, 50) - 1n))).toMatch(/more slippage than requested/);
  });
  it("accepts a minimum at the default floor", () => {
    expect(kyberVerifyQuote(params(), quote(kyberMinimum(OUT, 50)))).toBeNull();
  });
  it("a requested slippage still wins over the default", () => {
    expect(kyberVerifyQuote(params({slippageBps: 100}), quote(kyberMinimum(OUT, 100)))).toBeNull();
    expect(kyberVerifyQuote(params({slippageBps: 10}), quote(kyberMinimum(OUT, 50)))).toMatch(/more slippage than requested/);
  });
  it("refuses a slippage that is not an integer in 0…9999", () => {
    for (const slippageBps of [1.5, -1, 10_000]) expect(kyberVerifyQuote(params({slippageBps}), quote(OUT)), String(slippageBps)).toMatch(/invalid slippage/);
  });
});
