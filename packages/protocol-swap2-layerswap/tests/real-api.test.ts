import {afterEach, describe, expect, it, vi} from "vitest";
import {readFileSync} from "node:fs";
import {LayerswapSwap2Protocol} from "../src/protocol.js";

/**
 * Layerswap's own answers, recorded 2026-12-01 (fixtures/api/real-2026-12-01.json: two unfunded creates from burner
 * addresses, keyless), replayed through the whole swap2 path. Whatever the docs say, this is the shape the API
 * returns: no `source_address` echoed, the sequence number under `metadata`, a TON jetton action with
 * `amount_in_base_units: "0"` and the amount in its JSON payload, and an unsigned legacy Solana message that creates
 * the sender's own token account (idempotent, with the rent sysvar) before a plain Transfer and a v1 memo.
 */
let networksServed: unknown[] | null = null;
afterEach(() => { vi.unstubAllGlobals(); networksServed = null; });

const real = JSON.parse(readFileSync(new URL("../fixtures/api/real-2026-12-01.json", import.meta.url), "utf8")) as Record<string, any>;

interface Sent {method: string; args: Record<string, unknown>}
function replay(c: Record<string, any>, calls: Array<{method: string; url: string; body?: string}>, mutate?: (create: any) => any): typeof fetch {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({method, url, ...(typeof init?.body === "string" ? {body: init.body} : {})});
    const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {"content-type": "application/json"}});
    const path = new URL(url).pathname.replace(/^\/api\/v2/, "");
    const id = c.create.swap.id as string;
    if (path === "/networks") return json({data: networksServed ?? real.networks});
    if (path === "/swaps" && method === "POST") return json({data: mutate ? mutate(structuredClone(c.create)) : c.create});
    if (path === `/swaps/${id}`) return json({data: mutate ? mutate(structuredClone(c.read)) : c.read});
    if (path === `/swaps/${id}/deposit_speedup`) return json({data: {}});
    if (path === `/swaps/${id}/deposit_actions`) return json({data: mutate ? mutate({...structuredClone(c.create), deposit_actions: structuredClone(c.depositActions)}).deposit_actions : c.depositActions});
    return new Response("", {status: 404});
  }) as typeof fetch;
}

function account(chain: string, address: string, sent: Sent[]) {
  return {
    chain,
    getAddress: async () => address,
    sendTransaction: async (tx: Record<string, unknown>) => { sent.push({method: "sendTransaction", args: tx}); return {hash: "a".repeat(64)}; },
    transfer: async (o: Record<string, unknown>) => { sent.push({method: "transfer", args: o}); return {hash: "b".repeat(64)}; },
    sendSerializedTransaction: async (tx: string, expect: Record<string, unknown>) => { sent.push({method: "sendSerializedTransaction", args: {tx, expect}}); return {hash: "c".repeat(64)}; },
  };
}

async function run(name: string, chain: string, options: Record<string, unknown>, mutate?: (create: any) => any) {
  const c = real[name]!;
  const sent: Sent[] = [];
  const calls: Array<{method: string; url: string; body?: string}> = [];
  const p = new LayerswapSwap2Protocol(account(chain, c.request.source_address, sent), {fromChain: chain, fetchImpl: replay(c, calls, mutate), reviewExecution: () => {}});
  const result = await (p as unknown as {swap2(o: unknown): Promise<unknown>}).swap2({recipient: c.request.destination_address, ...options});
  return {c, sent, calls, result};
}

const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const solana = {fromToken: SOL_USDC, toToken: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", toChain: "eip155:8453", fromTokenAmount: 25_000_000n, minAmountOut: 24_700_000n};
const ton = {fromToken: "USDT", toToken: "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9", toChain: "eip155:42161", fromTokenAmount: 25_000_000n, minAmountOut: 24_700_000n};

describe("Layerswap's recorded answers through the engine", () => {
  it("Solana USDC → Base USDC: Layerswap's unsigned message passes and is handed to the account as is", async () => {
    const {c, sent, calls} = await run("solana-wallet-usdc", "solana:mainnet", solana);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe("sendSerializedTransaction");
    // The same message behind one empty signature slot (Layerswap sends none; the wallet's decoder wants one).
    const raw = Buffer.from(c.create.deposit_actions[0].call_data, "base64");
    const out = Buffer.from(sent[0]!.args.tx as string, "base64");
    expect(out[0]).toBe(1);
    expect(out.subarray(1, 65).every((b) => b === 0)).toBe(true);
    expect(out.subarray(65).equals(raw.subarray(1))).toBe(true);
    // Read back before the build and the signature from deposit_actions for this sender.
    expect(calls.filter((x) => x.url.includes(`/deposit_actions?source_address=${c.request.source_address}`))).toHaveLength(2);
    expect(sent[0]!.args.expect).toMatchObject({source: {token: SOL_USDC, maxAmount: "25000000"}});
    const create = JSON.parse(calls.find((x) => x.method === "POST" && x.url.endsWith("/swaps"))!.body!);
    expect(create).toMatchObject({source_network: "SOLANA_MAINNET", source_token: "USDC", destination_network: "BASE_MAINNET", destination_token: "USDC", source_address: c.request.source_address, refund_address: c.request.source_address, refuel: false});
    expect(create.reference_id).toBeUndefined();
  });

  it("TON USDT → Arbitrum USDT0: a jetton transfer of the payload's amount with the swap's comment", async () => {
    const {c, sent} = await run("ton-wallet-usdt", "ton:-239", ton);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe("transfer");
    expect(sent[0]!.args).toMatchObject({recipient: c.create.deposit_actions[0].to_address, amount: 25_000_000n, memo: String(c.create.swap.metadata.sequence_number)});
  });

  it("refuses the recorded Solana message when its memo names another swap", async () => {
    await expect(run("solana-wallet-usdc", "solana:mainnet", solana, (d) => { d.swap.metadata.sequence_number += 1; return d; })).rejects.toThrow(/memo/);
  });

  it("refuses the recorded TON payload when its jetton amount is not the input", async () => {
    await expect(run("ton-wallet-usdt", "ton:-239", ton, (d) => {
      d.deposit_actions[0].call_data = d.deposit_actions[0].call_data.replace('"25000000"', '"2500000"');
      return d;
    })).rejects.toThrow(/amount/);
  });

  it("refuses when Layerswap's record pays another recipient", async () => {
    await expect(run("ton-wallet-usdt", "ton:-239", ton, (d) => { d.swap.destination_address = "0x7777777777777777777777777777777777777777"; return d; })).rejects.toThrow(/another address/);
  });

  it("refuses a record that names another source address when it does name one", async () => {
    await expect(run("ton-wallet-usdt", "ton:-239", ton, (d) => { d.swap.source_address = "UQBaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWgYv"; return d; })).rejects.toThrow(/source/);
  });

  // The live list was 2.66 MB on 2026-12-01 (hundreds of tokens per big EVM chain), past the 1 MB every other answer is
  // held to: the first funded run stopped there, before anything was created.
  const padded = (bytes: number) => {
    const filler = {symbol: "PAD", display_asset: "PAD", contract: "0x" + "ab".repeat(20), decimals: 18, logo: "x".repeat(400)};
    const n = Math.ceil(bytes / JSON.stringify(filler).length);
    return [...real.networks, {name: "PADDING_MAINNET", type: "evm", chain_id: "999999", tokens: Array.from({length: n}, () => filler)}];
  };

  it("takes a network list the size Layerswap serves now (> 1 MB)", async () => {
    networksServed = padded(2_800_000);
    const {sent} = await run("solana-wallet-usdc", "solana:mainnet", solana);
    expect(sent).toHaveLength(1);
  });

  it("still refuses a network list past its own cap", async () => {
    networksServed = padded(8_500_000);
    await expect(run("solana-wallet-usdc", "solana:mainnet", solana)).rejects.toThrow(/too large|no route/);
  });

  it("refuses an integrator fee split it did not ask for", async () => {
    await expect(run("ton-wallet-usdt", "ton:-239", ton, (d) => { d.quote.integrator_fee_splits = [{address: "0x1", percentage: 1}]; return d; })).rejects.toThrow(/integrator fee/);
  });
});
