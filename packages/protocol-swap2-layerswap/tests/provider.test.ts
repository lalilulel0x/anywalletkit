import {describe, expect, it} from "vitest";
import type {Quote, QuoteParams} from "@anywalletkit/protocol-swap2-core/types";
import {layerswapProvider, etaSeconds, slippageText} from "../src/provider.js";
import {LAYERSWAP_DEPOSITORY} from "../src/config.js";
import {
  ARB_USDC, ARB_USDT0, BASE_USDC, BTC_DEPOSIT, BTC_SENDER, EVM_RECIPIENT, EVM_SENDER, SEQUENCE, SOL_DEPOSIT, SOL_SENDER, SWAP_ID,
  TON_DEPOSIT, TON_SENDER, TRON_DEPOSIT, TRON_SENDER, computeLimit, evmAction, legacyTx, memoAction, memoIx, quoteOf, stub, swapRecord,
  usdcTransferChecked, world, type World,
} from "./fixtures.js";

const base = (over: Partial<QuoteParams> = {}): QuoteParams => ({
  sourceChain: "eip155:8453", sourceToken: "USDC", destChain: "eip155:42161", destToken: ARB_USDC, amountIn: "25000000",
  destAddress: EVM_RECIPIENT, sender: EVM_SENDER, refundAddress: EVM_SENDER, dry: false, ...over,
});

function evmWorld(over: Partial<World> = {}): World {
  return world({
    swap: swapRecord({source: ["BASE_MAINNET", "USDC"], dest: ["ARBITRUM_MAINNET", "USDC"], sender: EVM_SENDER, recipient: EVM_RECIPIENT, amount: 25}),
    quote: quoteOf(24.99, 24.99),
    actions: [evmAction("BASE_MAINNET", "USDC", 25_000_000n)],
    ...over,
  });
}

async function quoted(w: World, params: QuoteParams = base()) {
  const p = layerswapProvider({fetchImpl: stub(w)});
  const refusals: {text: string; reason?: string}[] = [];
  const q = await p.getQuote({...params, onRefusal: (text, info) => refusals.push({text, ...(info?.reason ? {reason: info.reason} : {})})});
  return {p, q, refusals};
}

describe("helpers", () => {
  it("reads .NET durations and writes slippage one bp tighter", () => {
    expect(etaSeconds("00:00:04.7804163")).toBe(5);
    expect(etaSeconds("00:16:25.8345500")).toBe(986);
    expect(etaSeconds("1.02:00:00")).toBe(93_600);
    expect(etaSeconds("soon")).toBeNull();
    expect(slippageText(50)).toBe("0.0049");
    expect(slippageText(0)).toBe("0");
  });
});

describe("display quote", () => {
  it("prices with GET /quote, creates nothing, names tokens by Layerswap's symbol", async () => {
    const w = evmWorld();
    const {q} = await quoted(w, base({dry: true, slippageBps: 100}));
    expect(q).toMatchObject({provider: "layerswap", depositAddress: "", destAmount: "24990000", minDestAmount: "24990000", destDecimals: 6, etaSeconds: 5});
    expect(q!.intentId.startsWith("dry:")).toBe(true);
    const call = w.calls.find((c) => c.url.includes("/quote"))!;
    const u = new URL(call.url);
    expect(Object.fromEntries(u.searchParams)).toEqual({source_network: "BASE_MAINNET", source_token: "USDC", destination_network: "ARBITRUM_MAINNET", destination_token: "USDC", amount: "25", use_depository: "true", slippage: "0.0099"});
    expect(w.calls.some((c) => c.method === "POST")).toBe(false);
  });
  it("refuses a route this module does not serve without a request", async () => {
    const w = evmWorld();
    const {q, refusals} = await quoted(w, base({sourceChain: "eip155:14", sourceToken: "FLR", dry: true}));
    expect(q).toBeNull();
    expect(refusals[0]!.reason).toBe("unsupported_pair");
    expect(w.calls).toHaveLength(0);
  });
});

describe("execution quote: EVM through the Depository", () => {
  it("creates the swap with an exact amount literal, the sender as refund address, and returns the pinned call", async () => {
    const w = evmWorld();
    const {q} = await quoted(w, base({amountIn: "1", slippageBps: 50}));
    // 1 base unit = 0.000001 USDC, written as a literal (no exponent, no float).
    const created = w.calls.find((c) => c.method === "POST")!;
    expect(created.body).toContain('"amount":0.000001');
    expect(JSON.parse(created.body!)).toMatchObject({source_network: "BASE_MAINNET", destination_network: "ARBITRUM_MAINNET", source_address: EVM_SENDER, refund_address: EVM_SENDER, destination_address: EVM_RECIPIENT, use_depository: true, refuel: false, slippage: "0.0049"});
    // The action in this world is for 25 USDC, not 1 base unit: refused.
    expect(q).toBeNull();
  });
  it("builds and preflights the quoted Depository call after reading the swap back", async () => {
    const w = evmWorld();
    const {p, q} = await quoted(w);
    expect(q!.intentId).toBe(`layerswap:${SWAP_ID}`);
    expect(q!.txRequest).toMatchObject({to: LAYERSWAP_DEPOSITORY, value: "0", chainId: 8453, approvalAddress: LAYERSWAP_DEPOSITORY, gasLimit: "160000"});
    const tx = await p.buildDeposit(q!);
    expect(tx).toMatchObject({chain: "eip155:8453", to: LAYERSWAP_DEPOSITORY, data: q!.txRequest!.data, value: "0", approvalAddress: LAYERSWAP_DEPOSITORY});
    await p.preflightDeposit!(q!, tx);
    // One deposit per swap.
    await expect(p.preflightDeposit!(q!, tx)).rejects.toThrow(/already cleared/);
  });
  it("refuses a created swap that pays another recipient", async () => {
    const w = evmWorld();
    w.swap = {...w.swap, destination_address: "0x7777777777777777777777777777777777777777"};
    const {q, refusals} = await quoted(w);
    expect(q).toBeNull();
    expect(refusals[0]!.reason).toBe("recipient_mismatch");
  });
  it("refuses at build when the read-back no longer matches or the swap moved on", async () => {
    const w = evmWorld();
    const {p, q} = await quoted(w);
    w.readBack = () => ({...w.swap, destination_address: "0x7777777777777777777777777777777777777777"});
    await expect(p.buildDeposit(q!)).rejects.toThrow(/another address/);
    w.readBack = () => ({...w.swap, status: "expired"});
    await expect(p.buildDeposit(q!)).rejects.toThrow(/no longer waiting/);
  });
  it("refuses an integrator fee or a gas top-up it did not ask for", async () => {
    expect((await quoted(evmWorld({quote: quoteOf(24.9, 24.9, {integrator_fee: 0.1})}))).q).toBeNull();
    expect((await quoted(evmWorld({quote: quoteOf(24.9, 24.9, {refuel_in_source: 0.5})}))).q).toBeNull();
  });
  it("classifies Layerswap's errors, empty 400s included", async () => {
    const cases: [number, unknown, string][] = [
      [404, {error: {code: "ROUTE_NOT_FOUND_ERROR", message: "Route not found"}}, "unsupported_pair"],
      [400, {error: {code: "LESS_THAN_MIN_ERROR", message: "min"}}, "amount_too_small"],
      [400, {error: {code: "GREATER_THAN_MAX_ERROR", message: "max"}}, "amount_too_large"],
      [403, {error: {code: "API_KEY_FORBIDDEN", message: "Api key forbidden"}}, "key_rejected"],
      [400, {error: {code: "INVALID_ADDRESS_ERROR", message: "bad"}}, "recipient_mismatch"],
      [400, undefined, "unsupported_pair"],
      [500, {error: {code: "UNEXPECTED_ERROR", message: "x"}}, "upstream_unavailable"],
    ];
    for (const [status, body, reason] of cases) {
      const {q, refusals} = await quoted(evmWorld({createStatus: status, createBody: body}));
      expect(q).toBeNull();
      expect(refusals[0]!.reason, JSON.stringify(body)).toBe(reason);
    }
  });
  it("never creates a swap without the recipient or the sender, nor refunds elsewhere", async () => {
    for (const over of [{destAddress: ""}, {sender: undefined, refundAddress: undefined}, {refundAddress: "0x7777777777777777777777777777777777777777"}] as Partial<QuoteParams>[]) {
      const w = evmWorld();
      const {q} = await quoted(w, base(over));
      expect(q).toBeNull();
      expect(w.calls.some((c) => c.method === "POST")).toBe(false);
    }
  });
});

describe("execution quote: Solana, TON, Tron, Bitcoin", () => {
  it("Solana: the checked prepared transaction, with a shorter life", async () => {
    const tx = legacyTx(SOL_SENDER, [computeLimit(), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]);
    const w = world({
      swap: swapRecord({source: ["SOLANA_MAINNET", "USDC"], dest: ["BASE_MAINNET", "USDC"], sender: SOL_SENDER, recipient: EVM_RECIPIENT, amount: 25}),
      quote: quoteOf(24.9, 24.9), actions: [memoAction("SOLANA_MAINNET", "USDC", SOL_DEPOSIT, 25_000_000n, tx)],
    });
    const {p, q} = await quoted(w, base({sourceChain: "solana:mainnet", destChain: "eip155:8453", destToken: BASE_USDC, sender: SOL_SENDER, refundAddress: SOL_SENDER}));
    expect(q!.txRequest).toEqual({value: "0", serializedTx: tx});
    expect(q!.validUntilMs - Date.now()).toBeLessThanOrEqual(40_000);
    const built = await p.buildDeposit(q!);
    expect(built).toEqual({chain: "solana:mainnet", to: "", value: "0", serializedTx: tx});
    expect(JSON.parse(w.calls.find((c) => c.method === "POST")!.body!)).not.toHaveProperty("use_deposit_address");
  });
  it("TON: the deposit address and the swap's comment", async () => {
    const w = world({
      swap: swapRecord({source: ["TON_MAINNET", "USDT"], dest: ["ARBITRUM_MAINNET", "USDT0"], sender: TON_SENDER, recipient: EVM_RECIPIENT, amount: 25}),
      quote: quoteOf(24.98, 24.98), actions: [memoAction("TON_MAINNET", "USDT", TON_DEPOSIT, 25_000_000n, JSON.stringify({amount: "25000000", asset: "USDT", comment: "28113174"}))],
    });
    const {p, q} = await quoted(w, base({sourceChain: "ton:-239", sourceToken: "USDT", destToken: ARB_USDT0, sender: TON_SENDER, refundAddress: TON_SENDER}));
    expect(q).toMatchObject({depositAddress: TON_DEPOSIT, depositMemo: "28113174"});
    expect(await p.buildDeposit(q!)).toEqual({chain: "ton:-239", to: TON_DEPOSIT, value: "25000000", memo: "28113174"});
    await p.preflightDeposit!(q!, {chain: "ton:-239", to: TON_DEPOSIT, value: "25000000", memo: "28113174"});
  });
  it("Tron: the deposit address and the memo", async () => {
    const w = world({
      swap: swapRecord({source: ["TRON_MAINNET", "USDT"], dest: ["ARBITRUM_MAINNET", "USDT0"], sender: TRON_SENDER, recipient: EVM_RECIPIENT, amount: 25}),
      quote: quoteOf(24.6, 24.6), actions: [memoAction("TRON_MAINNET", "USDT", TRON_DEPOSIT, 25_000_000n, "28113174")],
    });
    const {p, q} = await quoted(w, base({sourceChain: "tron:728126428", sourceToken: "USDT", destToken: ARB_USDT0, sender: TRON_SENDER, refundAddress: TRON_SENDER}));
    expect(await p.buildDeposit(q!)).toEqual({chain: "tron:728126428", to: TRON_DEPOSIT, value: "25000000", memo: "28113174"});
  });
  it("Bitcoin: a deposit address, created with use_deposit_address", async () => {
    const w = world({
      swap: swapRecord({source: ["BITCOIN_MAINNET", "BTC"], dest: ["BASE_MAINNET", "ETH"], sender: BTC_SENDER, recipient: EVM_RECIPIENT, amount: 0.001, useDepositAddress: true}),
      quote: quoteOf(0.0357, 0.0348, {slippage: 0.025}), actions: [memoAction("BITCOIN_MAINNET", "BTC", BTC_DEPOSIT, 100_000n, null, "manual_transfer")],
    });
    const {p, q} = await quoted(w, base({sourceChain: "bitcoin:mainnet", sourceToken: "BTC", destChain: "eip155:8453", destToken: "0x0000000000000000000000000000000000000000", amountIn: "100000", sender: BTC_SENDER, refundAddress: BTC_SENDER}));
    expect(JSON.parse(w.calls.find((c) => c.method === "POST")!.body!)).toMatchObject({use_deposit_address: true, amount: 0.001});
    expect(await p.buildDeposit(q!)).toEqual({chain: "bitcoin:mainnet", to: BTC_DEPOSIT, value: "100000"});
  });
});

describe("status", () => {
  const track = async (swap: Record<string, unknown>, sourceTxHash?: string) => {
    const w = evmWorld();
    w.readBack = () => swap;
    const p = layerswapProvider({fetchImpl: stub(w)});
    return {status: await p.trackIntent({intentId: `layerswap:${SWAP_ID}`, ...(sourceTxHash ? {sourceTxHash} : {})}), w};
  };
  const s = swapRecord({source: ["BASE_MAINNET", "USDC"], dest: ["ARBITRUM_MAINNET", "USDC"], sender: EVM_SENDER, recipient: EVM_RECIPIENT, amount: 25});
  it("maps the lifecycle and names the payout", async () => {
    expect((await track(s)).status).toEqual({state: "pending"});
    expect((await track({...s, status: "ls_transfer_pending"})).status).toEqual({state: "pending", depositReceived: true});
    expect((await track({...s, status: "completed", transactions: [{type: "input", transaction_hash: "0xaaaaaaaaaa"}, {type: "output", transaction_hash: "0xbbbbbbbbbb"}]})).status).toEqual({state: "completed", depositReceived: true, destTxHash: "0xbbbbbbbbbb"});
    expect((await track({...s, status: "pending_refund"})).status.state).toBe("refund-pending");
    expect((await track({...s, status: "refunded"})).status.state).toBe("refunded");
    expect((await track({...s, status: "failed"})).status.state).toBe("failed");
    expect((await track({...s, status: "expired"})).status).toEqual({state: "expired"});
  });
  it("hands the source hash over again while the deposit is unmatched", async () => {
    const {w} = await track(s, "0x1234567890abcdef");
    const speed = w.calls.find((c) => c.url.endsWith("/deposit_speedup"))!;
    expect(JSON.parse(speed.body!)).toEqual({transaction_id: "0x1234567890abcdef"});
  });
  it("a malformed intent id is failed, not fetched", async () => {
    const p = layerswapProvider({fetchImpl: stub(evmWorld())});
    expect(await p.trackIntent({intentId: "layerswap:../../x"})).toEqual({state: "failed"});
  });
});

describe("quote integrity", () => {
  it("a quote from another instance is never built", async () => {
    const {q} = await quoted(evmWorld());
    const other = layerswapProvider({fetchImpl: stub(evmWorld())});
    await expect(other.buildDeposit(q as Quote)).rejects.toThrow(/not issued by this provider/);
  });
});

describe("review fixes (2026-12-01)", () => {
  it("re-checks the deposit right before the signature: a memo changed after the build is refused", async () => {
    const w = world({
      swap: swapRecord({source: ["TRON_MAINNET", "USDT"], dest: ["ARBITRUM_MAINNET", "USDT0"], sender: TRON_SENDER, recipient: EVM_RECIPIENT, amount: 25}),
      quote: quoteOf(24.6, 24.6), actions: [memoAction("TRON_MAINNET", "USDT", TRON_DEPOSIT, 25_000_000n, String(SEQUENCE))],
    });
    const {p, q} = await quoted(w, base({sourceChain: "tron:728126428", sourceToken: "USDT", destToken: ARB_USDT0, sender: TRON_SENDER, refundAddress: TRON_SENDER}));
    const tx = await p.buildDeposit(q!);
    w.actions = [memoAction("TRON_MAINNET", "USDT", "TXJgMdjVX5dKiQaUi9QobwNxtSQaFqccvA", 25_000_000n, String(SEQUENCE))];
    await expect(p.preflightDeposit!(q!, tx)).rejects.toThrow(/changed since the quote/);
  });
  it("refuses a built transaction that is not the swap's deposit", async () => {
    const {p, q} = await quoted(evmWorld());
    const tx = await p.buildDeposit(q!);
    await expect(p.preflightDeposit!(q!, {...tx, data: `${tx.data}00`})).rejects.toThrow(/not the swap's deposit/);
  });
  it("refuses more significant digits than Layerswap's doubles keep, before any request", async () => {
    const w = evmWorld();
    const {q, refusals} = await quoted(w, base({sourceToken: "ETH", amountIn: "123456789012345678"}));
    expect(q).toBeNull();
    expect(refusals[0]!.text).toMatch(/15 significant digits/);
    expect(w.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });
  it("estimates the Depository call's gas on the account, not from the quote", () => {
    expect(layerswapProvider().ownGasEstimate).toBe(true);
  });
});

describe("remote pins", () => {
  it("verifyQuote passes the module's own quotes and refuses a tampered receiver or memo", async () => {
    const {layerswapPins} = await import("../src/pins.js");
    const params = base();
    const {q} = await quoted(evmWorld(), params);
    expect(layerswapPins.verifyQuote!(params, q!)).toBeNull();
    const data = q!.txRequest!.data!;
    const tampered = {...q!, txRequest: {...q!.txRequest!, data: data.replace("2fc617e933a52713247ce25730f6695920b3befe", "5da5c2a98e26fd28914b91212b1232d58eb9bbab")}};
    const why = layerswapPins.verifyQuote!(params, tampered);
    expect(why).toMatch(/pinned Layerswap receiver/);
    expect(layerswapPins.reasonOf!(why!)?.reason).toBe("policy_refused");
    expect(layerswapPins.verifyQuote!(base({amountIn: "26000000"}), q!)).toMatch(/depositERC20/);

    const tronParams = base({sourceChain: "tron:728126428", sourceToken: "USDT", destToken: ARB_USDT0, sender: TRON_SENDER, refundAddress: TRON_SENDER});
    const w = world({
      swap: swapRecord({source: ["TRON_MAINNET", "USDT"], dest: ["ARBITRUM_MAINNET", "USDT0"], sender: TRON_SENDER, recipient: EVM_RECIPIENT, amount: 25}),
      quote: quoteOf(24.6, 24.6), actions: [memoAction("TRON_MAINNET", "USDT", TRON_DEPOSIT, 25_000_000n, String(SEQUENCE))],
    });
    const tq = (await quoted(w, tronParams)).q!;
    expect(layerswapPins.verifyQuote!(tronParams, tq)).toBeNull();
    expect(layerswapPins.verifyQuote!(tronParams, {...tq, depositMemo: "1"})).toMatch(/does not name this swap/);
    expect(layerswapPins.callTargets("eip155:8453")).toEqual([LAYERSWAP_DEPOSITORY]);
    expect(layerswapPins.callTargets("tron:728126428")).toEqual([]);
  });
});
