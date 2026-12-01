import {describe, expect, it} from "vitest";
import {encodeFunctionData} from "viem";
import {refusalOf} from "@anywalletkit/protocol-swap2-core/errors";
import {LAYERSWAP_DEPOSITORY, LAYERSWAP_RECEIVERS} from "../src/config.js";
import {decimalToUnits, unitsToDecimal} from "../src/api.js";
import {
  DEPOSITORY_ABI, LayerswapRefusal, associatedTokenAccount, base64Encode, parseLegacyTransaction, checkBitcoinDeposit, checkEvmDeposit, checkSolanaDeposit, checkSwapRecord,
  checkTonDeposit, checkTronDeposit, depositId, pickAction, type LayerswapRequest,
} from "../src/verify.js";
import {readFileSync} from "node:fs";
import {base64Bytes} from "@anywalletkit/protocol-swap2-core/util";
import {
  RENT_SYSVAR, ataCreate, legacyTx as buildTx, memoV1Ix, usdcTransfer,
} from "./fixtures.js";
import {
  ARB_USDC, BASE_USDC, BTC_DEPOSIT, BTC_SENDER, EVM_RECIPIENT, EVM_SENDER, P, RECEIVER, SEQUENCE, SOL_DEPOSIT, SOL_DEPOSIT_USDC_ATA,
  SOL_SENDER, SOL_SENDER_USDC_ATA, SOL_USDC, TON_DEPOSIT, TON_SENDER, TRON_DEPOSIT, TRON_SENDER, TRON_USDT, computeLimit, evmAction,
  legacyTx, memoAction, memoIx, solTransfer, swapRecord, usdcTransferChecked,
} from "./fixtures.js";

const refused = (fn: () => unknown, check: string, reason?: string) => {
  try { fn(); } catch (e) {
    expect(e).toBeInstanceOf(LayerswapRefusal);
    expect((e as LayerswapRefusal).check).toBe(check);
    if (reason) expect(refusalOf(e)?.reason).toBe(reason);
    return;
  }
  throw new Error(`expected a refusal (${check})`);
};

const baseUsdc: LayerswapRequest = {
  sourceChain: "eip155:8453", destChain: "eip155:42161", sourceContract: BASE_USDC, sourceDecimals: 6, destContract: ARB_USDC,
  amount: 25_000_000n, sender: EVM_SENDER, recipient: EVM_RECIPIENT, funding: "depository",
};
const baseSwap = swapRecord({source: ["BASE_MAINNET", "USDC"], dest: ["ARBITRUM_MAINNET", "USDC"], sender: EVM_SENDER, recipient: EVM_RECIPIENT, amount: 25});

describe("amounts", () => {
  it("writes base units as exact decimal literals, never exponents", () => {
    expect(unitsToDecimal(25_000_000n, 6)).toBe("25");
    expect(unitsToDecimal(1n, 6)).toBe("0.000001");
    expect(unitsToDecimal(123_456_789_012_345_678n, 18)).toBe("0.123456789012345678");
    expect(unitsToDecimal(10n ** 26n, 18)).toBe("100000000");
  });
  it("reads Layerswap's floats down to base units", () => {
    expect(decimalToUnits(99.991906, 6)).toBe(99_991_906n);
    expect(decimalToUnits(1e-7, 18)).toBe(100_000_000_000n);
    expect(decimalToUnits(0.09998758, 18)).toBe(99_987_580_000_000_000n);
    expect(decimalToUnits(1.23456789, 6)).toBe(1_234_567n);
    for (const bad of [-1, Number.NaN, Infinity, "1", null]) expect(decimalToUnits(bad, 6)).toBeNull();
  });
});

describe("swap record", () => {
  it("accepts the swap asked for", () => {
    const r = checkSwapRecord(baseUsdc, baseSwap);
    expect(r.sequence).toBe(BigInt(SEQUENCE));
    expect(r.status).toBe("user_transfer_pending");
  });
  it("takes a record without a source address (the API echoes none) or with this account's", () => {
    expect(checkSwapRecord(baseUsdc, baseSwap).sequence).toBe(BigInt(SEQUENCE));
    expect(checkSwapRecord(baseUsdc, {...baseSwap, source_address: null}).sequence).toBe(BigInt(SEQUENCE));
    expect(checkSwapRecord(baseUsdc, {...baseSwap, source_address: EVM_SENDER.toUpperCase().replace("0X", "0x")}).sequence).toBe(BigInt(SEQUENCE));
  });

  it("refuses another recipient, network, token, sender or funding", () => {
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, destination_address: "0x7777777777777777777777777777777777777777"}), "swap-recipient", "recipient_mismatch");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, destination_network: {name: "OPTIMISM_MAINNET", chain_id: "10"}}), "swap-destination", "vault_mismatch");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, source_network: {name: "ETHEREUM_MAINNET", chain_id: "1"}}), "swap-source", "vault_mismatch");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, destination_token: {contract: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9"}}), "swap-destination-token");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, source_token: {contract: null}}), "swap-source-token");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, source_address: "0x7777777777777777777777777777777777777777"}), "swap-sender");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, use_deposit_address: true}), "swap-funding");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, metadata: {}}), "swap-record", "upstream_unavailable");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, id: "1"}), "swap-record", "upstream_unavailable");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, integrator_fee_splits: [{address: EVM_RECIPIENT, percentage: 0.5}]}), "swap-fee");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, integrator_fee_splits: "0.5"}), "swap-fee");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, requested_amount: 0.000001}), "swap-amount");
    refused(() => checkSwapRecord(baseUsdc, {...baseSwap, requested_amount: "25"}), "swap-amount");
  });
  it("compares addresses in their chain's form (EVM case, TON bounceable or not)", () => {
    expect(() => checkSwapRecord(baseUsdc, {...baseSwap, destination_address: EVM_RECIPIENT.toUpperCase().replace("0X", "0x")})).not.toThrow();
  });
});

describe("actions", () => {
  it("takes the one action required and ignores Layerswap's approval step", () => {
    const a = pickAction([{step: "approve", status: "action_required", type: "transfer", to_address: BASE_USDC}, evmAction("BASE_MAINNET", "USDC", 25_000_000n)]);
    expect(a.toAddress.toLowerCase()).toBe(LAYERSWAP_DEPOSITORY);
  });
  it("refuses signing steps, two deposits, or none", () => {
    refused(() => pickAction([{...evmAction("BASE_MAINNET", "USDC", 1n), type: "sign", typed_data: {}}]), "actions");
    refused(() => pickAction([evmAction("BASE_MAINNET", "USDC", 1n), evmAction("BASE_MAINNET", "USDC", 1n)]), "actions");
    refused(() => pickAction([]), "actions", "upstream_unavailable");
    refused(() => pickAction([{...evmAction("BASE_MAINNET", "USDC", 1n), status: "completed"}]), "actions");
  });
});

describe("EVM: the pinned Depository", () => {
  const swap = checkSwapRecord(baseUsdc, baseSwap);
  it("rebuilds depositERC20 byte for byte and approves the Depository for exactly the input", () => {
    const d = checkEvmDeposit(baseUsdc, swap, pickAction([evmAction("BASE_MAINNET", "USDC", 25_000_000n)]));
    expect(d.to).toBe(LAYERSWAP_DEPOSITORY);
    expect(d.approvalAddress).toBe(LAYERSWAP_DEPOSITORY);
    expect(d.value).toBe(0n);
    expect(d.chainId).toBe(8453);
    expect(LAYERSWAP_RECEIVERS).toContain(d.receiver);
    expect(d.data.slice(10, 74)).toBe(depositId(BigInt(SEQUENCE)).slice(2));
  });
  it("rebuilds depositNative with the input as its value", () => {
    const req = {...baseUsdc, sourceContract: null, sourceDecimals: 18, amount: 10n ** 16n};
    const sw = checkSwapRecord(req, swapRecord({source: ["BASE_MAINNET", "ETH"], dest: ["ARBITRUM_MAINNET", "USDC"], sender: EVM_SENDER, recipient: EVM_RECIPIENT, amount: 0.01}));
    const d = checkEvmDeposit(req, sw, pickAction([evmAction("BASE_MAINNET", "ETH", 10n ** 16n)]));
    expect(d.value).toBe(10n ** 16n);
    expect(d.approvalAddress).toBeUndefined();
  });
  it("refuses another target, receiver, swap id, amount, token or attached value", () => {
    const act = (o: Parameters<typeof evmAction>[3]) => pickAction([evmAction("BASE_MAINNET", "USDC", 25_000_000n, o)]);
    refused(() => checkEvmDeposit(baseUsdc, swap, act({to: "0x8f00775A2f77BE88770E2be1A9143AA31D44B038"})), "evm-target");
    refused(() => checkEvmDeposit(baseUsdc, swap, act({receiver: "0x5dA5C2a98e26FD28914b91212b1232D58eb9bbab"})), "evm-receiver");
    refused(() => checkEvmDeposit(baseUsdc, swap, act({id: SEQUENCE + 1})), "evm-calldata");
    const more = encodeFunctionData({abi: DEPOSITORY_ABI, functionName: "depositERC20", args: [depositId(BigInt(SEQUENCE)), BASE_USDC, RECEIVER, 26_000_000n]});
    refused(() => checkEvmDeposit(baseUsdc, swap, act({data: more})), "evm-calldata");
    const other = encodeFunctionData({abi: DEPOSITORY_ABI, functionName: "depositERC20", args: [depositId(BigInt(SEQUENCE)), "0x4200000000000000000000000000000000000006", RECEIVER, 25_000_000n]});
    refused(() => checkEvmDeposit(baseUsdc, swap, act({data: other})), "evm-calldata");
    refused(() => checkEvmDeposit(baseUsdc, swap, act({value: "1"})), "evm-value");
    refused(() => checkEvmDeposit(baseUsdc, swap, act({data: "0xa9059cbb"})), "evm-calldata");
  });
  it("refuses a deposit on another network or of another token", () => {
    refused(() => checkEvmDeposit(baseUsdc, swap, pickAction([{...evmAction("BASE_MAINNET", "USDC", 25_000_000n), network: {name: "ARBITRUM_MAINNET", chain_id: "42161"}}])), "action-network", "vault_mismatch");
    refused(() => checkEvmDeposit(baseUsdc, swap, pickAction([evmAction("BASE_MAINNET", "ETH", 25_000_000n)])), "action-token");
  });
});

const solReq: LayerswapRequest = {
  sourceChain: "solana:mainnet", destChain: "eip155:8453", sourceContract: SOL_USDC, sourceDecimals: 6, destContract: BASE_USDC,
  amount: 25_000_000n, sender: SOL_SENDER, recipient: EVM_RECIPIENT, funding: "wallet",
};
const solSwap = checkSwapRecord(solReq, swapRecord({source: ["SOLANA_MAINNET", "USDC"], dest: ["BASE_MAINNET", "USDC"], sender: SOL_SENDER, recipient: EVM_RECIPIENT, amount: 25}));
const solAction = (tx: string) => pickAction([memoAction("SOLANA_MAINNET", "USDC", SOL_DEPOSIT, 25_000_000n, tx)]);

describe("Solana: the prepared transfer, read instruction by instruction", () => {
  it("derives associated token accounts as the token program does", () => {
    expect(associatedTokenAccount(SOL_SENDER, SOL_USDC, P.token)).toBe(SOL_SENDER_USDC_ATA);
    expect(associatedTokenAccount(SOL_DEPOSIT, SOL_USDC, P.token)).toBe(SOL_DEPOSIT_USDC_ATA);
  });
  it("accepts one transferChecked of exactly the input to the deposit address's account, with the swap's memo", () => {
    const tx = legacyTx(SOL_SENDER, [computeLimit(), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]);
    const d = checkSolanaDeposit(solReq, solSwap, solAction(tx));
    expect(d.serializedTx).toBe(tx);
    expect(d.value).toBe(0n);
  });
  it("accepts a SOL transfer with the input as lamports", () => {
    const req = {...solReq, sourceContract: null, sourceDecimals: 9, amount: 10n ** 9n};
    const sw = checkSwapRecord(req, swapRecord({source: ["SOLANA_MAINNET", "SOL"], dest: ["BASE_MAINNET", "USDC"], sender: SOL_SENDER, recipient: EVM_RECIPIENT, amount: 1}));
    const tx = legacyTx(SOL_SENDER, [solTransfer(10n ** 9n), memoIx(String(SEQUENCE))]);
    expect(checkSolanaDeposit(req, sw, pickAction([memoAction("SOLANA_MAINNET", "SOL", SOL_DEPOSIT, 10n ** 9n, tx)])).value).toBe(10n ** 9n);
  });
  it("refuses another memo, amount, destination, signer, a second transfer or a foreign program", () => {
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [usdcTransferChecked(25_000_000n), memoIx("1")]))), "solana-memo");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [usdcTransferChecked(25_000_000n)]))), "solana-memo");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [usdcTransferChecked(26_000_000n), memoIx(String(SEQUENCE))]))), "solana-amount");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [usdcTransferChecked(25_000_000n, SOL_SENDER_USDC_ATA, SOL_DEPOSIT_USDC_ATA), memoIx(String(SEQUENCE))]))), "solana-token");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [usdcTransferChecked(25_000_000n, "So11111111111111111111111111111111111111112"), memoIx(String(SEQUENCE))]))), "solana-transfer");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [usdcTransferChecked(12_500_000n), usdcTransferChecked(12_500_000n), memoIx(String(SEQUENCE))]))), "solana-amount");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_DEPOSIT, [usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]))), "solana-signer");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE)), {program: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", accounts: [], data: [1]}]))), "solana-program");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [usdcTransferChecked(25_000_000n), solTransfer(1n), memoIx(String(SEQUENCE))]))), "solana-system");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction("AAAA")), "solana-tx");
    // A memo that decodes to the sequence but is not its bytes (a leading BOM) is not this swap's memo on chain.
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [usdcTransferChecked(25_000_000n), {program: P.memo, accounts: [], data: [0xef, 0xbb, 0xbf, ...new TextEncoder().encode(String(SEQUENCE))]}]))), "solana-memo");
  });
  it("bounds the compute budget: one limit up to 400k units, one price up to 5M micro-lamports", () => {
    const price = (p: bigint) => ({program: P.computeBudget, accounts: [], data: [3, ...Array.from({length: 8}, (_, i) => Number((p >> BigInt(8 * i)) & 0xffn))]});
    const limit = (u: number) => ({program: P.computeBudget, accounts: [], data: [2, u & 0xff, (u >> 8) & 0xff, (u >> 16) & 0xff, (u >>> 24) & 0xff]});
    const ok = legacyTx(SOL_SENDER, [limit(200_000), price(1_000_000n), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]);
    expect(checkSolanaDeposit(solReq, solSwap, solAction(ok)).serializedTx).toBe(ok);
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [limit(1_400_000), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]))), "solana-compute");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [price((1n << 64n) - 1n), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]))), "solana-compute");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [price(1n), price(2n), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]))), "solana-compute");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [{program: P.computeBudget, accounts: [], data: [1, 0, 0, 0, 0]}, usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]))), "solana-compute");
  });
  it("creates the deposit address's token account only under the transfer's token program", () => {
    const create = (program: string) => ({program: P.ata, accounts: [SOL_SENDER, associatedTokenAccount(SOL_DEPOSIT, SOL_USDC, program)!, SOL_DEPOSIT, SOL_USDC, P.system, program], data: [1]});
    const ok = legacyTx(SOL_SENDER, [create(P.token), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]);
    expect(checkSolanaDeposit(solReq, solSwap, solAction(ok)).serializedTx).toBe(ok);
    // Any other program as the "token program" would own the rent the user pays.
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [create("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]))), "solana-ata");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [create(P.ata), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]))), "solana-ata");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [create(P.token), create(P.token), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]))), "solana-ata");
    refused(() => checkSolanaDeposit(solReq, solSwap, solAction(legacyTx(SOL_SENDER, [create("TokenzQdBNbLqP5VEhdkAS6EPFLC1PazqiGFRk8ZVvo"), usdcTransferChecked(25_000_000n), memoIx(String(SEQUENCE))]))), "solana-ata");
  });
});

describe("TON, Tron and Bitcoin deposits", () => {
  const tonReq: LayerswapRequest = {...solReq, sourceChain: "ton:-239", sourceContract: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", sender: TON_SENDER};
  const tonSwap = checkSwapRecord(tonReq, swapRecord({source: ["TON_MAINNET", "USDT"], dest: ["BASE_MAINNET", "USDC"], sender: TON_SENDER, recipient: EVM_RECIPIENT, amount: 25}));
  const tonPayload = (amount: string, comment = String(SEQUENCE)) => JSON.stringify({amount, asset: "USDT", comment});
  it("TON: the jetton amount in the payload must be the input, and the comment this swap's sequence number", () => {
    const d = checkTonDeposit(tonReq, tonSwap, pickAction([memoAction("TON_MAINNET", "USDT", TON_DEPOSIT, 25_000_000n, tonPayload("25000000"))]));
    expect(d).toEqual({to: TON_DEPOSIT, value: 25_000_000n, memo: String(SEQUENCE)});
    refused(() => checkTonDeposit(tonReq, tonSwap, pickAction([memoAction("TON_MAINNET", "USDT", TON_DEPOSIT, 25_000_000n, tonPayload("26000000"))])), "ton-amount");
    // Another swap's comment would credit the deposit to that swap on Layerswap's shared address.
    refused(() => checkTonDeposit(tonReq, tonSwap, pickAction([memoAction("TON_MAINNET", "USDT", TON_DEPOSIT, 25_000_000n, tonPayload("25000000", "99999999"))])), "ton-comment");
    refused(() => checkTonDeposit(tonReq, tonSwap, pickAction([memoAction("TON_MAINNET", "USDT", TON_DEPOSIT, 25_000_000n, "not json")])), "ton-payload", "upstream_unavailable");
  });
  const tronReq: LayerswapRequest = {...solReq, sourceChain: "tron:728126428", sourceContract: TRON_USDT, sender: TRON_SENDER};
  const tronSwap = checkSwapRecord(tronReq, swapRecord({source: ["TRON_MAINNET", "USDT"], dest: ["BASE_MAINNET", "USDC"], sender: TRON_SENDER, recipient: EVM_RECIPIENT, amount: 25}));
  it("Tron: a TRC-20 transfer of the input with this swap's sequence number as the memo", () => {
    expect(checkTronDeposit(tronReq, tronSwap, pickAction([memoAction("TRON_MAINNET", "USDT", TRON_DEPOSIT, 25_000_000n, String(SEQUENCE))]))).toEqual({to: TRON_DEPOSIT, value: 25_000_000n, memo: String(SEQUENCE)});
    refused(() => checkTronDeposit(tronReq, tronSwap, pickAction([memoAction("TRON_MAINNET", "USDT", TRON_DEPOSIT, 25_000_001n, String(SEQUENCE))])), "tron-amount");
    refused(() => checkTronDeposit(tronReq, tronSwap, pickAction([memoAction("TRON_MAINNET", "USDT", TRON_DEPOSIT, 25_000_000n, "12345")])), "tron-memo");
    refused(() => checkTronDeposit(tronReq, tronSwap, pickAction([memoAction("TRON_MAINNET", "USDT", TRON_DEPOSIT, 25_000_000n, null)])), "tron-memo");
    refused(() => checkTronDeposit(tronReq, tronSwap, pickAction([memoAction("TRON_MAINNET", "USDT", "0x6666666666666666666666666666666666666666", 25_000_000n, String(SEQUENCE))])), "tron-target", "upstream_unavailable");
  });
  const btcReq: LayerswapRequest = {...solReq, sourceChain: "bitcoin:mainnet", sourceContract: null, sourceDecimals: 8, amount: 100_000n, sender: BTC_SENDER, funding: "deposit_address"};
  it("Bitcoin: the input to the swap's deposit address, no memo output", () => {
    expect(checkBitcoinDeposit(btcReq, pickAction([memoAction("BITCOIN_MAINNET", "BTC", BTC_DEPOSIT, 100_000n, null, "manual_transfer")]))).toEqual({to: BTC_DEPOSIT, value: 100_000n});
    refused(() => checkBitcoinDeposit(btcReq, pickAction([memoAction("BITCOIN_MAINNET", "BTC", BTC_DEPOSIT, 100_000n, "123;", "transfer")])), "btc-action");
    refused(() => checkBitcoinDeposit(btcReq, pickAction([memoAction("BITCOIN_MAINNET", "BTC", BTC_DEPOSIT, 99_999n, null, "manual_transfer")])), "btc-amount");
    refused(() => checkBitcoinDeposit(btcReq, pickAction([memoAction("BITCOIN_MAINNET", "BTC", "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx", 100_000n, null, "manual_transfer")])), "btc-target", "upstream_unavailable");
  });
});

describe("Solana: Layerswap's own message (recorded 2026-12-01)", () => {
  const real = JSON.parse(readFileSync(new URL("../fixtures/api/real-2026-12-01.json", import.meta.url), "utf8"));
  const c = real["solana-wallet-usdc"];
  const req: LayerswapRequest = {
    sourceChain: "solana:mainnet", destChain: "eip155:8453", sourceContract: SOL_USDC, sourceDecimals: 6, destContract: BASE_USDC,
    amount: 25_000_000n, sender: c.request.source_address, recipient: c.request.destination_address, funding: "wallet",
  };
  const swap = checkSwapRecord(req, c.create.swap);

  it("passes, and goes to the wallet behind one empty signature slot with the message bytes unchanged", () => {
    const raw = base64Bytes(c.create.deposit_actions[0].call_data)!;
    expect(raw[0]).toBe(0); // no signature slots as sent
    const s = checkSolanaDeposit(req, swap, pickAction(c.create.deposit_actions));
    const out = base64Bytes(s.serializedTx)!;
    expect(out[0]).toBe(1);
    expect(out.subarray(1, 65).every((b) => b === 0)).toBe(true);
    expect(Buffer.from(out.subarray(65)).equals(Buffer.from(raw.subarray(1)))).toBe(true);
    expect(parseLegacyTransaction(out)?.numSignatures).toBe(1);
    expect(s.depositTo).toBe(c.create.deposit_actions[0].to_address);
    // Read again at preflight: the slotted form passes as is.
    expect(checkSolanaDeposit(req, swap, {...pickAction(c.create.deposit_actions), callData: s.serializedTx}).serializedTx).toBe(s.serializedTx);
  });

  it("base64Encode round-trips every padding length", () => {
    for (const n of [0, 1, 2, 3, 4, 5, 64, 65, 371]) {
      const b = Uint8Array.from({length: n}, (_, i) => (i * 37 + 11) & 0xff);
      expect(base64Encode(b)).toBe(Buffer.from(b).toString("base64"));
    }
  });

  const seq = String(SEQUENCE);
  const solReq2: LayerswapRequest = {...req, sender: SOL_SENDER};
  const sw2 = checkSwapRecord(solReq2, swapRecord({source: ["SOLANA_MAINNET", "USDC"], dest: ["BASE_MAINNET", "USDC"], sender: SOL_SENDER, recipient: c.request.destination_address, amount: 25}));
  const act = (tx: string) => pickAction([memoAction("SOLANA_MAINNET", "USDC", SOL_DEPOSIT, 25_000_000n, tx)]);

  it("takes the shape it builds: own account created (with the rent sysvar), plain Transfer, v1 memo signed by the sender", () => {
    const tx = buildTx(SOL_SENDER, [ataCreate(SOL_SENDER, SOL_SENDER_USDC_ATA), usdcTransfer(25_000_000n), memoV1Ix(seq)], 1, 0);
    expect(checkSolanaDeposit(solReq2, sw2, act(tx)).depositTo).toBe(SOL_DEPOSIT);
    const six = buildTx(SOL_SENDER, [ataCreate(SOL_DEPOSIT, SOL_DEPOSIT_USDC_ATA, false), usdcTransfer(25_000_000n), memoV1Ix(seq)], 1, 0);
    expect(checkSolanaDeposit(solReq2, sw2, act(six)).depositTo).toBe(SOL_DEPOSIT);
  });

  it("refuses a created account of anyone else, a 7th account that is not the rent sysvar, or other signers' slots", () => {
    const stranger = "4Zji4xBFyhgbLRHRwc9bTqE4VsTFCYdgmGLJvzPjR9kQ";
    const strangerAta = associatedTokenAccount(stranger, SOL_USDC, P.token)!;
    refused(() => checkSolanaDeposit(solReq2, sw2, act(buildTx(SOL_SENDER, [ataCreate(stranger, strangerAta), usdcTransfer(25_000_000n), memoV1Ix(seq)], 1, 0))), "solana-ata");
    const bad7 = ataCreate(SOL_SENDER, SOL_SENDER_USDC_ATA);
    bad7.accounts[6] = stranger;
    refused(() => checkSolanaDeposit(solReq2, sw2, act(buildTx(SOL_SENDER, [bad7, usdcTransfer(25_000_000n), memoV1Ix(seq)], 1, 0))), "solana-ata");
    refused(() => checkSolanaDeposit(solReq2, sw2, act(buildTx(SOL_SENDER, [ataCreate(SOL_SENDER, SOL_SENDER_USDC_ATA), ataCreate(SOL_SENDER, SOL_SENDER_USDC_ATA), usdcTransfer(25_000_000n), memoV1Ix(seq)], 1, 0))), "solana-ata");
    refused(() => checkSolanaDeposit(solReq2, sw2, act(buildTx(SOL_SENDER, [usdcTransfer(25_000_000n), memoV1Ix(seq)], 1, 2))), "solana-signer");
    refused(() => checkSolanaDeposit(solReq2, sw2, act(buildTx(SOL_SENDER, [usdcTransfer(24_999_999n), memoV1Ix(seq)], 1, 0))), "solana-amount");
    refused(() => checkSolanaDeposit(solReq2, sw2, act(buildTx(SOL_SENDER, [usdcTransfer(25_000_000n, strangerAta), memoV1Ix(seq)], 1, 0))), "solana-transfer");
    expect(RENT_SYSVAR).toBe("SysvarRent111111111111111111111111111111111");
  });
});
