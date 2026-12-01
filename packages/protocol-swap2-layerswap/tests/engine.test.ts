import {afterEach, describe, expect, it, vi} from "vitest";
import {LayerswapSwap2Protocol} from "../src/protocol.js";
import {
  ARB_USDT0, BASE_USDC, BTC_DEPOSIT, BTC_SENDER, EVM_RECIPIENT, SEQUENCE, SOL_DEPOSIT, SOL_SENDER, SOL_USDC, SWAP_ID, TON_DEPOSIT, TON_SENDER,
  TRON_DEPOSIT, TRON_SENDER, TRON_USDT, computeLimit, legacyTx, memoAction, memoIx, quoteOf, stub, swapRecord, usdcTransferChecked, world,
  type World,
} from "./fixtures.js";

/**
 * The whole swap2 path on the non-EVM sources: quote → review → build → preflight → the account's own send, through
 * the engine, with an account that records what it is asked to send. Nothing here talks to a chain.
 */
afterEach(() => vi.unstubAllGlobals());

interface Sent {method: string; args: Record<string, unknown>}
function account(chain: string, address: string, sent: Sent[]) {
  return {
    chain,
    getAddress: async () => address,
    sendTransaction: async (tx: Record<string, unknown>) => { sent.push({method: "sendTransaction", args: tx}); return {hash: "a".repeat(64)}; },
    transfer: async (o: Record<string, unknown>) => { sent.push({method: "transfer", args: o}); return {hash: "b".repeat(64)}; },
    sendSerializedTransaction: async (tx: string, expect: Record<string, unknown>) => { sent.push({method: "sendSerializedTransaction", args: {tx, expect}}); return {hash: "c".repeat(64)}; },
  };
}

async function run(w: World, chain: string, address: string, options: Record<string, unknown>) {
  const sent: Sent[] = [];
  const reviewed: unknown[] = [];
  const p = new LayerswapSwap2Protocol(account(chain, address, sent), {fromChain: chain, fetchImpl: stub(w), reviewExecution: (plan: unknown) => { reviewed.push(plan); }});
  const result = await (p as unknown as {swap2(o: unknown): Promise<{hash?: string; id?: string}>}).swap2(options);
  return {sent, reviewed, result};
}

describe("engine: non-EVM sources", () => {
  it("TON USDT → Arbitrum USDT0: a jetton transfer to the deposit address with the swap's comment", async () => {
    const w = world({
      swap: swapRecord({source: ["TON_MAINNET", "USDT"], dest: ["ARBITRUM_MAINNET", "USDT0"], sender: TON_SENDER, recipient: EVM_RECIPIENT, amount: 25}),
      quote: quoteOf(24.98, 24.98),
      actions: [memoAction("TON_MAINNET", "USDT", TON_DEPOSIT, 25_000_000n, JSON.stringify({amount: "25000000", asset: "USDT", comment: String(SEQUENCE)}))],
    });
    const {sent, reviewed} = await run(w, "ton:-239", TON_SENDER, {fromToken: "USDT", toToken: ARB_USDT0, toChain: "eip155:42161", recipient: EVM_RECIPIENT, fromTokenAmount: 25_000_000n, minAmountOut: 24_980_000n});
    expect(reviewed).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe("transfer");
    expect(sent[0]!.args).toMatchObject({recipient: TON_DEPOSIT, amount: 25_000_000n, memo: String(SEQUENCE)});
    expect(w.calls.some((c) => c.url.endsWith(`/swaps/${SWAP_ID}/deposit_speedup`))).toBe(true);
  });

  it("Tron USDT → Arbitrum USDT0: a TRC-20 transfer with the memo", async () => {
    const w = world({
      swap: swapRecord({source: ["TRON_MAINNET", "USDT"], dest: ["ARBITRUM_MAINNET", "USDT0"], sender: TRON_SENDER, recipient: EVM_RECIPIENT, amount: 25}),
      quote: quoteOf(24.6, 24.6),
      actions: [memoAction("TRON_MAINNET", "USDT", TRON_DEPOSIT, 25_000_000n, String(SEQUENCE))],
    });
    const {sent} = await run(w, "tron:728126428", TRON_SENDER, {fromToken: "USDT", toToken: ARB_USDT0, toChain: "eip155:42161", recipient: EVM_RECIPIENT, fromTokenAmount: 25_000_000n, minAmountOut: 24_600_000n});
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({method: "transfer", args: {token: TRON_USDT, recipient: TRON_DEPOSIT, amount: 25_000_000n, memo: String(SEQUENCE)}});
  });

  it("Bitcoin → Base ETH: a send of exactly the input to the swap's deposit address", async () => {
    const w = world({
      swap: swapRecord({source: ["BITCOIN_MAINNET", "BTC"], dest: ["BASE_MAINNET", "ETH"], sender: BTC_SENDER, recipient: EVM_RECIPIENT, amount: 0.001, useDepositAddress: true}),
      quote: quoteOf(0.0357, 0.0348),
      actions: [memoAction("BITCOIN_MAINNET", "BTC", BTC_DEPOSIT, 100_000n, null, "manual_transfer")],
    });
    const {sent} = await run(w, "bitcoin:mainnet", BTC_SENDER, {fromToken: "BTC", toToken: "0x0000000000000000000000000000000000000000", toChain: "eip155:8453", recipient: EVM_RECIPIENT, fromTokenAmount: 100_000n, minAmountOut: 34_800_000_000_000_000n});
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe("sendTransaction");
    expect(sent[0]!.args).toMatchObject({to: BTC_DEPOSIT, value: 100_000n});
    expect(sent[0]!.args.memo).toBeUndefined();
  });

  it("Solana USDC → Base USDC: Layerswap's checked transaction, held to the input by the account", async () => {
    const tx = legacyTx(SOL_SENDER, [computeLimit(), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]);
    const w = world({
      swap: swapRecord({source: ["SOLANA_MAINNET", "USDC"], dest: ["BASE_MAINNET", "USDC"], sender: SOL_SENDER, recipient: EVM_RECIPIENT, amount: 25}),
      quote: quoteOf(24.9, 24.9),
      actions: [memoAction("SOLANA_MAINNET", "USDC", SOL_DEPOSIT, 25_000_000n, tx)],
    });
    const {sent} = await run(w, "solana:mainnet", SOL_SENDER, {fromToken: "USDC", toToken: BASE_USDC, toChain: "eip155:8453", recipient: EVM_RECIPIENT, fromTokenAmount: 25_000_000n, minAmountOut: 24_900_000n});
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe("sendSerializedTransaction");
    expect(sent[0]!.args.tx).toBe(tx);
    // The account holds the transaction to the input: at most 25 USDC leaves, and only the engine's fee allowance in SOL.
    expect(sent[0]!.args.expect).toMatchObject({source: {token: SOL_USDC, maxAmount: "25000000"}});
  });

  it("refuses before any send when the swap pays someone else by the time it is signed", async () => {
    const w = world({
      swap: swapRecord({source: ["TRON_MAINNET", "USDT"], dest: ["ARBITRUM_MAINNET", "USDT0"], sender: TRON_SENDER, recipient: EVM_RECIPIENT, amount: 25}),
      quote: quoteOf(24.6, 24.6),
      actions: [memoAction("TRON_MAINNET", "USDT", TRON_DEPOSIT, 25_000_000n, String(SEQUENCE))],
    });
    let reads = 0;
    w.readBack = () => (++reads >= 2 ? {...w.swap, destination_address: "0x7777777777777777777777777777777777777777"} : w.swap);
    await expect(run(w, "tron:728126428", TRON_SENDER, {fromToken: "USDT", toToken: ARB_USDT0, toChain: "eip155:42161", recipient: EVM_RECIPIENT, fromTokenAmount: 25_000_000n, minAmountOut: 24_600_000n}))
      .rejects.toThrow(/another address/);
  });
});
