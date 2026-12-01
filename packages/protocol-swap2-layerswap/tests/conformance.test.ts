import {readdirSync, readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {decodeFunctionData} from "viem";
import {describeProtocolBehaviour, describeProtocolModule} from "@anywalletkit/conformance";
import type {ActivityFixtureJson} from "@anywalletkit/conformance";
import {LayerswapSwap2Protocol} from "../src/protocol.js";
import {DEPOSITORY_ABI, depositId} from "../src/verify.js";
import {ARB_USDC, BASE_USDC, DEPOSITORY, EVM_RECIPIENT, EVM_SENDER, RECEIVER, SEQUENCE, evmAction, quoteOf, stub, swapRecord, world} from "./fixtures.js";

// Recorded real transactions (fixtures/activity/*.json); `negative-*` must come back null.
const fixturesDir = fileURLToPath(new URL("../fixtures/activity/", import.meta.url));
const loadFixtures = (pick: (file: string) => boolean): ActivityFixtureJson[] =>
  readdirSync(fixturesDir).filter((f) => f.endsWith(".json") && pick(f)).sort().map((f) => JSON.parse(readFileSync(fixturesDir + f, "utf8")) as ActivityFixtureJson);
const activity = {fixtures: loadFixtures((f) => !f.startsWith("negative-")), negatives: loadFixtures((f) => f.startsWith("negative-"))};

describeProtocolModule("protocol-swap2-layerswap", {
  type: "swap2",
  activity,
  Protocol: LayerswapSwap2Protocol,
  config: {fromChain: "eip155:8453", skipAccountChainCheck: true},
  samples: {getSupportedChains: []}, mustResolve: ["getSupportedChains"],
});

// The fixture's own reading of the Depository call: the swap it names and who it forwards to. The receiver is
// Layerswap's solver (declared as the deposit address); the user's recipient is held by the swap record, not here.
const pays = (source: {kind: string; data?: string}): string[] => {
  const call = decodeFunctionData({abi: DEPOSITORY_ABI, data: (source.data ?? "0x") as `0x${string}`});
  if (call.args[0] !== depositId(BigInt(SEQUENCE))) throw new Error("the deposit names another swap");
  return [String(call.functionName === "depositNative" ? call.args[1] : call.args[2])];
};

const usdc = world({
  swap: swapRecord({source: ["BASE_MAINNET", "USDC"], dest: ["ARBITRUM_MAINNET", "USDC"], sender: EVM_SENDER, recipient: EVM_RECIPIENT, amount: 25}),
  quote: quoteOf(24.99, 24.99),
  actions: [evmAction("BASE_MAINNET", "USDC", 25_000_000n)],
});
const eth = world({
  swap: swapRecord({source: ["BASE_MAINNET", "ETH"], dest: ["ARBITRUM_MAINNET", "ETH"], sender: EVM_SENDER, recipient: EVM_RECIPIENT, amount: 0.01}),
  quote: quoteOf(0.00999, 0.00999),
  actions: [evmAction("BASE_MAINNET", "ETH", 10_000_000_000_000_000n)],
});

describeProtocolBehaviour("protocol-swap2-layerswap", {
  type: "swap2",
  Protocol: LayerswapSwap2Protocol,
  config: {fromChain: "eip155:8453"},
  fixtures: [
    {
      name: "USDC Base → USDC Arbitrum (exact approval to the pinned Depository, depositERC20 naming the swap)",
      options: {fromToken: "USDC", toToken: ARB_USDC, toChain: 42161, recipient: EVM_RECIPIENT, fromTokenAmount: 25_000_000n, minAmountOut: 24_990_000n},
      fetch: stub(usdc), account: {address: EVM_SENDER, chain: "eip155:8453"}, own: [EVM_RECIPIENT],
      sourceToken: BASE_USDC, spender: DEPOSITORY, callTargets: [DEPOSITORY], depositAddress: RECEIVER, decode: pays,
    },
    {
      name: "ETH Base → ETH Arbitrum (depositNative with the input as value, no approval)",
      options: {fromToken: "ETH", toToken: "0x0000000000000000000000000000000000000000", toChain: 42161, recipient: EVM_RECIPIENT, fromTokenAmount: 10_000_000_000_000_000n, minAmountOut: 9_990_000_000_000_000n},
      fetch: stub(eth), account: {address: EVM_SENDER, chain: "eip155:8453"}, own: [EVM_RECIPIENT],
      callTargets: [DEPOSITORY], depositAddress: RECEIVER, decode: pays,
    },
  ],
});
