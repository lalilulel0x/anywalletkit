// 2026-12-04 (KyberSwap on Ethereum, 19 WETH → USDC): an `ownGasEstimate` call went out with no gas limit, so the
// wallet's own estimate × 1.2 decided — 1 187 136 for a route that used 1 152 501 and ran out of gas, while the same
// pair's successful route used 2 864 620. The engine now sends such a call with an explicit limit:
//   max(the dry run's estimate, UnsignedTx.venueGas) × 1.3 + 100 000, at most OWN_GAS_LIMIT_MAX (30 000 000 on Monad; refused above),
// and the native-gas check prices that limit. Non-`ownGasEstimate` providers, and accounts that do not report the gas
// units they estimated, keep the earlier behaviour. Mocked provider and account only — no network, no keys.
import {describe, expect, it} from "vitest";
import {Swap2InsufficientGasError, refusalOf} from "../src/errors.js";
import {PERMIT2_ADDRESS} from "../src/permit2.js";
import {remoteProvider} from "../src/remote.js";
import {createSwap2Handler} from "../src/server.js";
import {SingleProviderSwap2} from "../src/swap2/single.js";
import type {Swap2ExecutionPlan} from "../src/swap2/base.js";
import type {CrossChainProvider, Quote, QuoteParams, TxRequest, UnsignedTx} from "../src/types.js";
import {OWN_GAS_HEADROOM_EXTRA, OWN_GAS_HEADROOM_PERCENT, OWN_GAS_LIMIT_MAX, VENUE_GAS_MIN, ownGasLimit, ownGasLimitMax, quoteRejection, validVenueGas} from "../src/validate.js";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base
const ROUTER = "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5";
const ME = "0x4444444444444444444444444444444444444444";
const ETH = "0x0000000000000000000000000000000000000000";
const AMOUNT = 1_000_000n;
const WEI = 10n ** 15n;
const DATA = `0xe21fd0e9${"00".repeat(96)}`;
/** Wei per gas the mock account prices at (its "fee cap"). */
const RATE = 10n;
const APPROVAL_GAS = 46_000n;

describe("ownGasLimit / validVenueGas", () => {
  it("is max(estimate, venue gas) × 1.3 + 100 000, rounded up", () => {
    expect([OWN_GAS_HEADROOM_PERCENT, OWN_GAS_HEADROOM_EXTRA, OWN_GAS_LIMIT_MAX, VENUE_GAS_MIN]).toEqual([130n, 100_000n, 10_000_000n, 21_000n]);
    expect(ownGasLimit(1_000_000n)).toBe(1_400_000n);
    expect(ownGasLimit(1_000_000n, 2_000_000n)).toBe(2_700_000n);
    // 989 280 × 1.3 = 1 286 064; 1 949 706 × 1.3 = 2 534 617.8 → 2 534 618
    expect(ownGasLimit(989_280n)).toBe(1_386_064n);
    expect(ownGasLimit(989_280n, 1_949_706n)).toBe(2_634_618n);
    expect(ownGasLimit(1n)).toBe(100_002n);
  });

  it("a venue figure below the estimate never lowers the limit", () => {
    expect(ownGasLimit(2_402_341n, 500_000n)).toBe(ownGasLimit(2_402_341n));
    expect(ownGasLimit(2_402_341n, 2_402_341n)).toBe(ownGasLimit(2_402_341n));
    expect(ownGasLimit(2_402_341n, undefined)).toBe(3_223_044n);
  });

  it("takes only decimal digits from 21 000 to 10 000 000", () => {
    for (const ok of ["21000", "330498", "1949706", "10000000"]) expect(validVenueGas(ok), ok).toBe(true);
    for (const bad of ["20999", "10000001", "0", "", "0330498", " 330498", "330498 ", "0x50b02", "3.3e5", "-330498", "330498.0", "99999999999"]) expect(validVenueGas(bad), bad).toBe(false);
    for (const bad of [330_498, 330_498n, null, undefined, {}, ["330498"]]) expect(validVenueGas(bad)).toBe(false);
  });
});

// ---- engine ---------------------------------------------------------------------------------------------------------

const nativeTx = (over: Partial<TxRequest> = {}): TxRequest => ({to: ROUTER, data: DATA, value: WEI.toString(), chainId: 8453, ...over});
const tokenTx = (over: Partial<TxRequest> = {}): TxRequest => ({to: ROUTER, data: DATA, value: "0", chainId: 8453, approvalAddress: ROUTER, ...over});

function provider(request: TxRequest, over: Partial<CrossChainProvider> = {}, build?: (q: Quote) => UnsignedTx): CrossChainProvider {
  return {
    name: "venue", enabled: () => true, supportsRoute: () => true, supportsSameChain: true,
    getQuote: async (params) => ({
      provider: "venue", intentId: "intent", depositAddress: "", depositMemo: null, txRequest: request,
      sourceAmount: params.amountIn, destAmount: "2500000", minDestAmount: "2487500", feeUsd: 0, etaSeconds: 15, reliability: 1, validUntilMs: Date.now() + 30_000,
    }),
    buildDeposit: async (q) => build ? build(q) : ({chain: "", to: q.txRequest!.to!, value: q.txRequest!.value ?? "0", ...(({to: _to, value: _value, ...rest}) => rest)(q.txRequest!)}),
    trackIntent: async () => ({state: "pending"}),
    ...over,
  };
}
const nativeSale = {fromToken: "ETH", toToken: USDC, toChain: 8453, recipient: ME, fromTokenAmount: WEI, minAmountOut: 2_487_500n};
const tokenSale = {fromToken: "USDC", toToken: ETH, toChain: 8453, recipient: ME, fromTokenAmount: AMOUNT, minAmountOut: 2_487_500n};

type Call = {to?: string; data?: string; value?: bigint; gasLimit?: bigint};
interface Log { sent: Call[]; quoted: Call[] }
interface AccountOptions {
  chainId?: number;
  /** Gas units the account's estimate of the router call reports; undefined: an account that reports none. */
  estimate?: bigint;
  balance?: bigint;
  /** The allowance the router call needs; until an approval is sent, estimating the router call reverts. */
  needsApproval?: boolean;
  /** Whether quotes carry `gas` at all (default: when `estimate` is set). */
  reports?: boolean;
  signTypedData?: boolean;
}
/**
 * A wallet-evm-like account: `quoteSendTransaction` answers `{fee: gas × RATE, gas}` — gas = the call's own gasLimit,
 * else its estimate — or `{fee}` alone for an account that does not report units.
 */
function account(log: Log, o: AccountOptions = {}) {
  const reports = o.reports ?? o.estimate !== undefined;
  let approved = !o.needsApproval;
  return {
    getAddress: async () => ME,
    getChainId: async () => o.chainId ?? 8453,
    getBalance: async () => o.balance ?? 10n ** 18n,
    getAllowance: async () => 0n,
    quoteSendTransaction: async (t: Call) => {
      log.quoted.push(t);
      const router = t.to === ROUTER;
      if (router && t.gasLimit === undefined && !approved) throw Object.assign(new Error("execution reverted: TRANSFER_FROM_FAILED"), {code: 3});
      const gas = t.gasLimit ?? (router ? (o.estimate ?? 500_000n) : APPROVAL_GAS);
      return reports ? {fee: gas * RATE, gas} : {fee: gas * RATE};
    },
    sendTransaction: async (t: Call) => {
      log.sent.push(t);
      if (t.to !== ROUTER) approved = true;
      return {hash: `0x${log.sent.length}`};
    },
    waitForTransaction: async () => {},
    ...(o.signTypedData ? {signTypedData: async () => `0x${"cd".repeat(65)}`} : {}),
  };
}
const fresh = (): Log => ({sent: [], quoted: []});
function protocol(p: CrossChainProvider, acc: unknown, review?: (plan: Swap2ExecutionPlan) => unknown, fromChain = "eip155:8453") {
  class P extends SingleProviderSwap2 {
    protected readonly provider = p;
    protected chainSupported(): boolean { return true; }
  }
  return new P(acc as never, {fromChain, ...(review ? {reviewExecution: review as never} : {})});
}
const routerSends = (log: Log) => log.sent.filter((s) => s.to === ROUTER);
const APPROVE = (spender: string, amount: bigint) => `0x095ea7b3${spender.slice(2).toLowerCase().padStart(64, "0")}${amount.toString(16).padStart(64, "0")}`;

describe("an ownGasEstimate call goes out with max(estimate, venue gas) × 1.3 + 100 000", () => {
  it("from the account's estimate alone", async () => {
    const log = fresh();
    let plan: Swap2ExecutionPlan | undefined;
    await protocol(provider(nativeTx(), {ownGasEstimate: true}), account(log, {estimate: 989_280n}), (p) => { plan = p; }).swap2(nativeSale);
    expect(routerSends(log)).toEqual([expect.objectContaining({to: ROUTER, data: DATA, value: WEI, gasLimit: 1_386_064n})]);
    // The review comes before the dry run: the plan shows no limit for such a call, as before.
    expect((plan!.source as {gasLimit?: bigint}).gasLimit).toBeUndefined();
  });

  it("with the venue's figure as a floor when it is higher", async () => {
    const log = fresh();
    await protocol(provider(nativeTx({venueGas: "1949706"}), {ownGasEstimate: true}), account(log, {estimate: 989_280n})).swap2(nativeSale);
    expect(routerSends(log)[0]!.gasLimit).toBe(2_634_618n);
  });

  it("a venue figure below the estimate never lowers it", async () => {
    const log = fresh();
    await protocol(provider(nativeTx({venueGas: "500000"}), {ownGasEstimate: true}), account(log, {estimate: 2_402_341n})).swap2(nativeSale);
    expect(routerSends(log)[0]!.gasLimit).toBe(3_223_044n);
  });

  it("a missing or malformed venue figure falls back to the estimate", async () => {
    for (const venueGas of [undefined, "abc", "20999", "10000001", "0x1dcd65", " 2000000", "02000000", 2_000_000 as unknown as string]) {
      const log = fresh();
      const tx = venueGas === undefined ? nativeTx() : nativeTx({venueGas});
      expect(quoteRejection({provider: "venue", intentId: "i", depositAddress: "", depositMemo: null, txRequest: tx, sourceAmount: WEI.toString(), destAmount: "2500000", minDestAmount: "2487500", feeUsd: 0, etaSeconds: 1, reliability: 1, validUntilMs: Date.now() + 10_000},
        {sourceChain: "eip155:8453", sourceToken: "ETH", destChain: "eip155:8453", destToken: USDC, amountIn: WEI.toString(), destAddress: ME, refundAddress: ME}, "venue"), String(venueGas)).toBeNull();
      await protocol(provider(tx, {ownGasEstimate: true}), account(log, {estimate: 1_000_000n})).swap2(nativeSale);
      expect(routerSends(log)[0]!.gasLimit, String(venueGas)).toBe(1_400_000n);
    }
  });

  it("above OWN_GAS_LIMIT_MAX it is refused (policy_refused), nothing sent", async () => {
    for (const [estimate, venueGas, limit] of [[7_600_000n, undefined, 9_980_000n], [7_700_000n, undefined, 10_110_000n], [1_000_000n, "9000000", 11_800_000n]] as const) {
      const log = fresh();
      const run = protocol(provider(nativeTx(venueGas ? {venueGas} : {}), {ownGasEstimate: true}), account(log, {estimate})).swap2(nativeSale);
      if (limit <= OWN_GAS_LIMIT_MAX) {
        await run;
        expect(routerSends(log)[0]!.gasLimit).toBe(limit);
        continue;
      }
      const err = await run.catch((e: unknown) => e);
      expect(refusalOf(err)?.reason).toBe("policy_refused");
      expect((err as Error).message).toContain(`a gas limit of ${limit}`);
      expect((err as Error).message).toContain("above the 10000000 this engine sends");
      expect(log.sent).toEqual([]);
    }
  });

  it("Monad's ceiling is its own 30 000 000: a swap above 10 000 000 still goes out there, and is refused above 30 000 000", async () => {
    expect([ownGasLimitMax("eip155:143"), ownGasLimitMax("eip155:8453"), ownGasLimitMax("eip155:1")]).toEqual([30_000_000n, OWN_GAS_LIMIT_MAX, OWN_GAS_LIMIT_MAX]);
    const ok = fresh();
    await protocol(provider(nativeTx({chainId: 143}), {ownGasEstimate: true}), account(ok, {estimate: 8_000_000n, chainId: 143}), undefined, "eip155:143").swap2({...nativeSale, fromToken: "MON", toChain: 143});
    expect(routerSends(ok)[0]!.gasLimit).toBe(10_500_000n);
    const over = fresh();
    const err = await protocol(provider(nativeTx({chainId: 143}), {ownGasEstimate: true}), account(over, {estimate: 24_000_000n, chainId: 143}), undefined, "eip155:143").swap2({...nativeSale, fromToken: "MON", toChain: 143}).catch((e: unknown) => e);
    expect(refusalOf(err)?.reason).toBe("policy_refused");
    expect((err as Error).message).toContain("above the 30000000 this engine sends on this chain");
    expect(over.sent).toEqual([]);
  });

  it("refused above the cap after the approval, the approval is revoked", async () => {
    const log = fresh();
    const err = await protocol(provider(tokenTx(), {ownGasEstimate: true}), account(log, {estimate: 8_000_000n, needsApproval: true})).swap2(tokenSale).catch((e: unknown) => e);
    expect(refusalOf(err)?.reason).toBe("policy_refused");
    expect(log.sent.map((s) => s.data)).toEqual([APPROVE(ROUTER, AMOUNT), APPROVE(ROUTER, 0n)]);
  });
});

describe("the fee check prices that limit", () => {
  it("before anything is signed: a balance that pays the estimate (even × 1.2) but not the limit is refused", async () => {
    const log = fresh();
    const estimate = 1_000_000n;
    const balance = WEI + estimate * RATE * 12n / 10n; // enough for the wallet's own 1.2 headroom, not for 1 400 000
    const err = await protocol(provider(nativeTx(), {ownGasEstimate: true}), account(log, {estimate, balance})).swap2(nativeSale).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Swap2InsufficientGasError);
    expect((err as Error).message).toContain(`need ${WEI + 1_400_000n * RATE}`);
    expect(log.sent).toEqual([]);
    expect(log.quoted).toContainEqual(expect.objectContaining({to: ROUTER, gasLimit: 1_400_000n}));
  });

  it("exactly enough for the limit goes out", async () => {
    const log = fresh();
    await protocol(provider(nativeTx(), {ownGasEstimate: true}), account(log, {estimate: 1_000_000n, balance: WEI + 1_400_000n * RATE})).swap2(nativeSale);
    expect(routerSends(log)[0]!.gasLimit).toBe(1_400_000n);
  });

  it("right before the broadcast, after the approval: the limit from the dry run is priced, refused and revoked when short", async () => {
    const log = fresh();
    // Before the approval the call cannot be estimated (no allowance) and there is no venue figure: only the approval
    // counts. After it, the dry run's estimate gives the limit, and the balance no longer covers it.
    const balance = APPROVAL_GAS * RATE * 3n + 1_000_000n * RATE;
    const err = await protocol(provider(tokenTx(), {ownGasEstimate: true}), account(log, {estimate: 1_000_000n, needsApproval: true, balance})).swap2(tokenSale).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Swap2InsufficientGasError);
    expect((err as Error).message).toBe(`swap2: native balance ${balance} cannot pay this swap at its gas limit 1400000: need ${1_400_000n * RATE} (fee ${1_400_000n * RATE}) — the swap was not sent`);
    expect(log.sent.map((s) => s.data)).toEqual([APPROVE(ROUTER, AMOUNT), APPROVE(ROUTER, 0n)]);
    expect(routerSends(log)).toEqual([]);
  });

  it("before the approval, the venue's figure is the lowest the limit can be: short of it, nothing is approved", async () => {
    const log = fresh();
    const floor = 2_000_000n * 13n / 10n + 100_000n; // 2 700 000
    const balance = APPROVAL_GAS * RATE + floor * RATE - 1n;
    const err = await protocol(provider(tokenTx({venueGas: "2000000"}), {ownGasEstimate: true}), account(log, {estimate: 1_000_000n, needsApproval: true, balance})).swap2(tokenSale).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Swap2InsufficientGasError);
    expect((err as Error).message).toMatch(/— nothing was signed$/);
    expect(log.sent).toEqual([]);
    expect(log.quoted).toContainEqual(expect.objectContaining({to: ROUTER, gasLimit: floor}));
  });

  it("with the balance for it, a token sale approves, then sends with the limit", async () => {
    const log = fresh();
    await protocol(provider(tokenTx({venueGas: "2000000"}), {ownGasEstimate: true}), account(log, {estimate: 1_000_000n, needsApproval: true})).swap2(tokenSale);
    expect(log.sent.map((s) => s.data)).toEqual([APPROVE(ROUTER, AMOUNT), DATA]);
    expect(routerSends(log)[0]!.gasLimit).toBe(2_700_000n);
  });
});

describe("what stays as it was", () => {
  it("a provider without ownGasEstimate sends its quoted limit; a venue figure on it is ignored", async () => {
    const log = fresh();
    let plan: Swap2ExecutionPlan | undefined;
    await protocol(provider(nativeTx({gasLimit: "300000", venueGas: "2000000"})), account(log, {estimate: 1_000_000n}), (p) => { plan = p; }).swap2(nativeSale);
    expect(routerSends(log)[0]!.gasLimit).toBe(300_000n);
    expect((plan!.source as {gasLimit?: bigint}).gasLimit).toBe(300_000n);
    // no dry run: every quote of the router call carried the quoted limit
    expect(log.quoted.filter((q) => q.to === ROUTER).every((q) => q.gasLimit === 300_000n)).toBe(true);
  });

  it("a provider without ownGasEstimate and no quoted limit sends none", async () => {
    const log = fresh();
    await protocol(provider(nativeTx({venueGas: "2000000"})), account(log, {estimate: 1_000_000n})).swap2(nativeSale);
    expect(routerSends(log)[0]!.gasLimit).toBeUndefined();
  });

  it("an account that does not report its estimate keeps the earlier behaviour: dry run, no limit (never the venue's alone)", async () => {
    const log = fresh();
    await protocol(provider(nativeTx({venueGas: "2000000", gasLimit: "250000"}), {ownGasEstimate: true}), account(log, {reports: false})).swap2(nativeSale);
    expect(routerSends(log)).toHaveLength(1);
    expect(routerSends(log)[0]!.gasLimit).toBeUndefined();
    expect(log.quoted.filter((q) => q.to === ROUTER && q.gasLimit === undefined)).toHaveLength(1); // the dry run
  });

  it("a Permit2 call of a provider without ownGasEstimate keeps the account's own estimate", async () => {
    const now = Math.floor(Date.now() / 1000);
    const permit = JSON.stringify({
      domain: {name: "Permit2", chainId: 8453, verifyingContract: PERMIT2_ADDRESS},
      types: {
        PermitTransferFrom: [{name: "permitted", type: "TokenPermissions"}, {name: "spender", type: "address"}, {name: "nonce", type: "uint256"}, {name: "deadline", type: "uint256"}],
        TokenPermissions: [{name: "token", type: "address"}, {name: "amount", type: "uint256"}],
      },
      primaryType: "PermitTransferFrom",
      message: {permitted: {token: USDC.toLowerCase(), amount: AMOUNT.toString()}, spender: ROUTER, nonce: "7", deadline: String(now + 300)},
    });
    const log = fresh();
    await protocol(provider({to: ROUTER, data: DATA, value: "0", chainId: 8453, gasLimit: "400000", approvalAddress: PERMIT2_ADDRESS, permit2Transfer: permit, venueGas: "2000000"}),
      account(log, {estimate: 1_000_000n, signTypedData: true})).swap2(tokenSale);
    expect(routerSends(log)).toHaveLength(1);
    expect(routerSends(log)[0]!.gasLimit).toBeUndefined();
  });

  it("the build must carry the quote's venue figure unchanged", async () => {
    const log = fresh();
    const build = (q: Quote): UnsignedTx => ({chain: "", to: ROUTER, value: q.txRequest!.value!, data: DATA, chainId: 8453, venueGas: "9000000"});
    const err = await protocol(provider(nativeTx({venueGas: "2000000"}), {ownGasEstimate: true}, build), account(log, {estimate: 1_000_000n})).swap2(nativeSale).catch((e: unknown) => e);
    expect((err as Error).message).toBe("swap2: provider build does not match the validated quote transaction");
    const added = await protocol(provider(nativeTx(), {ownGasEstimate: true}, build), account(fresh(), {estimate: 1_000_000n})).swap2(nativeSale).catch((e: unknown) => e);
    expect((added as Error).message).toBe("swap2: provider build does not match the validated quote transaction");
    expect(log.sent).toEqual([]);
  });
});

describe("the remote path carries the venue figure and the flag", () => {
  const SECRET = "test-seal-secret-that-is-at-least-32-bytes-long";
  const PARAMS: QuoteParams = {sourceChain: "eip155:8453", sourceToken: "ETH", destChain: "eip155:8453", destToken: USDC, amountIn: WEI.toString(), destAddress: ME, refundAddress: ME};
  function serve(venueGas: unknown) {
    const seen: {built?: Quote; preflight?: UnsignedTx} = {};
    const backend: CrossChainProvider = {
      ...provider(nativeTx({venueGas: venueGas as string}), {ownGasEstimate: true}),
      buildDeposit: async (q) => { seen.built = q; return {chain: "", to: ROUTER, value: WEI.toString(), data: DATA, chainId: 8453, ...(q.txRequest!.venueGas !== undefined ? {venueGas: q.txRequest!.venueGas} : {})}; },
      preflightDeposit: async (_q, tx) => { seen.preflight = tx; },
    };
    const handle = createSwap2Handler({providers: [backend], sealSecret: SECRET, guard: () => {}});
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const res = await handle(String(url).split("/").pop()!, JSON.parse(String(init.body)), "u");
      return new Response(JSON.stringify(res.body), {status: res.status, headers: {"content-type": "application/json"}});
    }) as unknown as typeof fetch;
    return {seen, fetchImpl};
  }

  it("a valid venueGas is sealed with the quote, reaches the backend's build and comes back in it", async () => {
    const {seen, fetchImpl} = serve("1949706");
    const stub = remoteProvider({name: "venue", baseUrl: "https://api.example.test/swap2", fetchImpl});
    const q = await stub.getQuote(PARAMS);
    expect(q?.txRequest?.venueGas).toBe("1949706");
    const tx = await stub.buildDeposit(q!);
    expect(seen.built?.txRequest?.venueGas).toBe("1949706");
    expect(tx.venueGas).toBe("1949706");
    await stub.preflightDeposit!(q!, tx);
    expect(seen.preflight?.venueGas).toBe("1949706");
  });

  it("a malformed one is dropped, not refused", async () => {
    for (const bad of ["12", "0x1dcd65", "99999999999", 2_000_000]) {
      const {seen, fetchImpl} = serve(bad);
      const stub = remoteProvider({name: "venue", baseUrl: "https://api.example.test/swap2", fetchImpl});
      const q = await stub.getQuote(PARAMS);
      expect(q, String(bad)).not.toBeNull();
      expect(q!.txRequest).not.toHaveProperty("venueGas");
      expect((await stub.buildDeposit(q!)).venueGas).toBeUndefined();
      expect(seen.built!.txRequest).not.toHaveProperty("venueGas");
    }
  });

  it("remoteProvider declares ownGasEstimate only when asked (kyberPins does)", () => {
    expect(remoteProvider({name: "venue", baseUrl: "https://api.example.test/swap2", ownGasEstimate: true}).ownGasEstimate).toBe(true);
    expect(remoteProvider({name: "venue", baseUrl: "https://api.example.test/swap2"}).ownGasEstimate).toBeUndefined();
    expect(remoteProvider({name: "venue", baseUrl: "https://api.example.test/swap2", ownGasEstimate: false}).ownGasEstimate).toBeUndefined();
  });
});
