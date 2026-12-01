import {afterEach, describe, expect, it, vi} from "vitest";
import {readFileSync} from "node:fs";
import {decodeFunctionData, parseAbi} from "viem";
import {LayerswapSwap2Protocol} from "../src/protocol.js";
import {LAYERSWAP_DEPOSITORY} from "../src/config.js";

/**
 * Three FUNDED runs of 2026-12-01 (fixtures/api/real-funded-2026-12-01.json), each completed on Arbitrum: Base USDC
 * through the Depository, Solana USDC and TON USDT through the wallet flow. Replayed through the engine, the module
 * must hand the account exactly what Layerswap prepared. The wallet's addresses (and the Solana sender's token account),
 * swap ids, sequence numbers, times and blockhashes are stand-ins, consistent within each run; nothing else is changed.
 */
afterEach(() => vi.unstubAllGlobals());

const funded = JSON.parse(readFileSync(new URL("../fixtures/api/real-funded-2026-12-01.json", import.meta.url), "utf8")) as Record<string, any>;
const networks = (JSON.parse(readFileSync(new URL("../fixtures/api/real-2026-12-01.json", import.meta.url), "utf8")) as Record<string, any>).networks;

interface Sent {method: string; args: any}
function replay(c: Record<string, any>): typeof fetch {
  const id = c.create.swap.id as string;
  return (async (input: string | URL, init?: RequestInit) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {"content-type": "application/json"}});
    const path = new URL(String(input)).pathname.replace(/^\/api\/v2/, "");
    if (path === "/networks") return json({data: networks});
    if (path === "/swaps" && init?.method === "POST") return json({data: c.create});
    if (path === `/swaps/${id}`) return json({data: c.read});
    if (path === `/swaps/${id}/deposit_actions`) return json({data: c.depositActions});
    if (path === `/swaps/${id}/deposit_speedup`) return json({data: {}});
    return new Response("", {status: 404});
  }) as typeof fetch;
}

function account(chain: string, address: string, sent: Sent[]) {
  return {
    chain,
    getAddress: async () => address,
    getChainId: () => Number(chain.split(":")[1]),
    getAllowance: async () => 0n,
    sendTransaction: async (tx: any) => { sent.push({method: "sendTransaction", args: tx}); return {hash: `0x${String(sent.length).repeat(64)}`}; },
    waitForTransaction: async () => ({status: "success"}),
    transfer: async (o: any) => { sent.push({method: "transfer", args: o}); return {hash: "b".repeat(64)}; },
    sendSerializedTransaction: async (tx: string, expect: any) => { sent.push({method: "sendSerializedTransaction", args: {tx, expect}}); return {hash: "c".repeat(64)}; },
  };
}

async function run(name: string, chain: string, options: Record<string, unknown>) {
  const c = funded[name]!;
  const sent: Sent[] = [];
  const p = new LayerswapSwap2Protocol(account(chain, c.request.source_address, sent), {fromChain: chain, fetchImpl: replay(c), reviewExecution: () => {}});
  await (p as unknown as {swap2(o: unknown): Promise<unknown>}).swap2({recipient: c.request.destination_address, ...options});
  return {c, sent};
}

const ARB_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const DEPOSITORY_ABI = parseAbi(["function depositERC20(bytes32 id, address token, address receiver, uint256 amount)"]);

describe("funded runs of 2026-12-01, replayed", () => {
  it("Base USDC → Arbitrum: an exact approval, then the very depositERC20 call Layerswap prepared", async () => {
    const {c, sent} = await run("base-depository-usdc", "eip155:8453", {fromToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", toToken: ARB_USDC, toChain: "eip155:42161", fromTokenAmount: 100_000n, minAmountOut: 92_938n});
    const action = c.depositActions[0];
    // Seen live: a `transfer` action to the Depository with amount_in_base_units "0" (the value), the ERC-20 call in call_data.
    expect(action).toMatchObject({type: "transfer", amount_in_base_units: "0"});
    expect(action.to_address.toLowerCase()).toBe(LAYERSWAP_DEPOSITORY.toLowerCase());
    const deposit = sent.filter((s) => s.method === "sendTransaction").at(-1)!.args;
    expect(String(deposit.to).toLowerCase()).toBe(LAYERSWAP_DEPOSITORY.toLowerCase());
    expect(String(deposit.data).toLowerCase()).toBe(action.call_data.toLowerCase());
    expect(BigInt(deposit.value ?? 0n)).toBe(0n);
    const {args} = decodeFunctionData({abi: DEPOSITORY_ABI, data: deposit.data});
    expect(BigInt(args[0])).toBe(BigInt(c.create.swap.metadata.sequence_number));
    expect(args[3]).toBe(100_000n);
  });

  it("Solana USDC → Arbitrum: the prepared message behind one empty signature slot", async () => {
    const {c, sent} = await run("solana-wallet-usdc", "solana:mainnet", {fromToken: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", toToken: ARB_USDC, toChain: "eip155:42161", fromTokenAmount: 100_000n, minAmountOut: 92_939n});
    expect(sent).toHaveLength(1);
    // Seen live: every deposit_actions read answers the same message with a fresh blockhash (32 bytes differ). The
    // quoted one, from the create, is the one signed; the read-backs are held to it everywhere but the blockhash.
    const quoted = Buffer.from(c.create.deposit_actions[0].call_data, "base64");
    const reread = Buffer.from(c.depositActions[0].call_data, "base64");
    expect(quoted.equals(reread)).toBe(false);
    const out = Buffer.from(sent[0]!.args.tx, "base64");
    expect(out.subarray(65).equals(quoted.subarray(1 + 64 * quoted[0]!))).toBe(true);
    expect(sent[0]!.args.expect).toMatchObject({source: {maxAmount: "100000"}, bridgeOut: {destChain: "eip155:42161", recipient: c.request.destination_address}});
  });

  it("TON USDT → Arbitrum USDT0: a jetton transfer with the swap's number as the comment", async () => {
    const {c, sent} = await run("ton-wallet-usdt", "ton:-239", {fromToken: "USDT", toToken: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", toChain: "eip155:42161", fromTokenAmount: 200_000n, minAmountOut: 133_567n});
    expect(sent).toHaveLength(1);
    expect(sent[0]!.args).toMatchObject({recipient: c.depositActions[0].to_address, amount: 200_000n, memo: String(c.create.swap.metadata.sequence_number)});
  });

  it("all three were delivered", () => {
    for (const k of ["base-depository-usdc", "solana-wallet-usdc", "ton-wallet-usdt"]) expect(funded[k].outcome.final).toBe("completed");
  });
});
