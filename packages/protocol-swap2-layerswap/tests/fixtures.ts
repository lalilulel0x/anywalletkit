/**
 * Test worlds for Layerswap's API. Shapes follow the v2 OpenAPI (api.layerswap.io/swagger/v2/swagger.json, read
 * 2026-12-01) and the funding guides; the network list is the live `GET /networks` of 2026-12-01 cut to what the tests
 * use. The Depository call matches a real deposit (Base, `Deposited(id = 0x…01acf916, USDC, 0x2fc6…befe, 1995000)`).
 */
import {encodeFunctionData, pad, toHex} from "viem";
import {DEPOSITORY_ABI, base58Decode} from "../src/verify.js";

export const SWAP_ID = "d0050d05-4e75-4e9c-8b89-c1c8cbee4a62";
export const SEQUENCE = 28113174; // 0x1acf916
export const RECEIVER = "0x2fc617e933a52713247ce25730f6695920b3befe";
export const DEPOSITORY = "0xe226e4825cb215abafad98fdd400583eab6a594f";

export const EVM_SENDER = "0x4444444444444444444444444444444444444444";
export const EVM_RECIPIENT = "0x6666666666666666666666666666666666666666";
export const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const ARB_USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
export const ARB_USDT0 = "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9";

export const SOL_SENDER = "8gcspcgw8NfPxmbAy9GKDLpkp7TCBVeFg4ZhhP6PDNrV";
export const SOL_SENDER_USDC_ATA = "4Zji4xBFyhgbLRHRwc9bTqE4VsTFCYdgmGLJvzPjR9kQ";
export const SOL_DEPOSIT = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1";
export const SOL_DEPOSIT_USDC_ATA = "BmeV7UWExZeSboQXYW4biUVEx2SyYDVTdWhHoQEQcUFu";
export const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export const TON_SENDER = "UQBaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWgYv";
export const TON_DEPOSIT = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";
export const TON_USDT_LS = "UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_p0p";

export const TRON_SENDER = "TN3W4H6rK2ce4vX9YnFQHwKENnHjoxb3m9";
export const TRON_DEPOSIT = "TXJgMdjVX5dKiQaUi9QobwNxtSQaFqccvd";
export const TRON_USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";

export const BTC_SENDER = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
export const BTC_DEPOSIT = "bc1q9d4ywgfnd8h43da5tpcxcn6ajv590cg6d3tg6axemvljvt2k76zs50tv4q";

type Net = {name: string; type: string; chain_id: string | null; tokens: {symbol: string; contract: string | null; decimals: number}[]};
export const NETWORKS: Net[] = [
  {name: "BASE_MAINNET", type: "evm", chain_id: "8453", tokens: [{symbol: "ETH", contract: null, decimals: 18}, {symbol: "USDC", contract: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6}]},
  {name: "ARBITRUM_MAINNET", type: "evm", chain_id: "42161", tokens: [{symbol: "ETH", contract: null, decimals: 18}, {symbol: "USDC", contract: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6}, {symbol: "USDT0", contract: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", decimals: 6}]},
  {name: "SOLANA_MAINNET", type: "solana", chain_id: null, tokens: [{symbol: "SOL", contract: null, decimals: 9}, {symbol: "USDC", contract: SOL_USDC, decimals: 6}]},
  {name: "TON_MAINNET", type: "ton", chain_id: null, tokens: [{symbol: "TON", contract: null, decimals: 9}, {symbol: "USDT", contract: TON_USDT_LS, decimals: 6}]},
  {name: "TRON_MAINNET", type: "tron", chain_id: null, tokens: [{symbol: "TRX", contract: null, decimals: 6}, {symbol: "USDT", contract: TRON_USDT, decimals: 6}]},
  {name: "BITCOIN_MAINNET", type: "bitcoin", chain_id: null, tokens: [{symbol: "BTC", contract: null, decimals: 8}]},
];

export const net = (name: string) => {
  const n = NETWORKS.find((x) => x.name === name)!;
  return {name: n.name, display_name: n.name, chain_id: n.chain_id, type: n.type};
};
export const tok = (network: string, symbol: string) => {
  const t = NETWORKS.find((x) => x.name === network)!.tokens.find((x) => x.symbol === symbol)!;
  return {symbol: t.symbol, contract: t.contract, decimals: t.decimals};
};

export interface SwapSpec {
  source: [string, string];
  dest: [string, string];
  sender: string;
  recipient: string;
  amount: number;
  status?: string;
  useDepositAddress?: boolean;
}

export function swapRecord(s: SwapSpec): Record<string, unknown> {
  return {
    id: SWAP_ID,
    created_date: "2026-12-01T10:00:00Z",
    source_network: net(s.source[0]),
    source_token: tok(s.source[0], s.source[1]),
    destination_network: net(s.dest[0]),
    destination_token: tok(s.dest[0], s.dest[1]),
    requested_amount: s.amount,
    destination_address: s.recipient,
    // As the API answers (2026-12-01): no source or refund address echoed, fee splits as a list.
    integrator_fee_splits: [],
    status: s.status ?? "user_transfer_pending",
    fail_reason: null,
    use_deposit_address: s.useDepositAddress ?? false,
    metadata: {sequence_number: SEQUENCE, reference_id: null, exchange_account: null},
    transactions: [],
  };
}

export function quoteOf(receive: number, min: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {receive_amount: receive, min_receive_amount: min, total_fee: 0.01, total_fee_in_usd: 0.01, integrator_fee: 0, slippage: 0, avg_completion_time: "00:00:04.7804163", path: [{provider: "LAYERSWAP", order: 0}], ...extra};
}

export const depositId = (seq: number) => pad(toHex(BigInt(seq)), {size: 32});

export function evmAction(network: string, symbol: string, amount: bigint, opts: {receiver?: string; id?: number; to?: string; data?: string; value?: string} = {}): Record<string, unknown> {
  const t = tok(network, symbol);
  const receiver = (opts.receiver ?? RECEIVER) as `0x${string}`;
  const id = depositId(opts.id ?? SEQUENCE);
  const data = opts.data ?? (t.contract === null
    ? encodeFunctionData({abi: DEPOSITORY_ABI, functionName: "depositNative", args: [id, receiver]})
    : encodeFunctionData({abi: DEPOSITORY_ABI, functionName: "depositERC20", args: [id, t.contract as `0x${string}`, receiver, amount]}));
  return {
    step: "deposit", status: "action_required", type: "transfer", order: 0,
    to_address: opts.to ?? "0xE226E4825CB215aBaFAd98fdd400583eAb6a594f",
    amount: Number(amount), amount_in_base_units: opts.value ?? (t.contract === null ? amount.toString() : "0"),
    network: net(network), token: t, fee_token: tok(network, "ETH"), call_data: data, gas_limit: "62500", encoded_args: null,
  };
}

export function memoAction(network: string, symbol: string, to: string, amount: bigint, callData: string | null, type = "transfer"): Record<string, unknown> {
  return {step: "deposit", status: "action_required", type, order: 0, to_address: to, amount: Number(amount), amount_in_base_units: amount.toString(), network: net(network), token: tok(network, symbol), call_data: callData};
}

// ── A legacy Solana transaction, written out byte by byte ─────────────────────

const cu16 = (n: number): number[] => { const out: number[] = []; do { let b = n & 0x7f; n >>= 7; if (n) b |= 0x80; out.push(b); } while (n); return out; };
const u64 = (v: bigint): number[] => Array.from({length: 8}, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));

export interface Ix {program: string; accounts: string[]; data: number[]}

/** keys[0] signs (the fee payer). Every account the instructions name is listed once. */
export function legacyTx(signer: string, ixs: Ix[], requiredSignatures = 1, slots = requiredSignatures): string {
  const keys: string[] = [signer];
  for (const ix of ixs) for (const k of [...ix.accounts, ix.program]) if (!keys.includes(k)) keys.push(k);
  const bytes: number[] = [...cu16(slots), ...new Array(64 * slots).fill(0), requiredSignatures, 0, 0, ...cu16(keys.length)];
  for (const k of keys) {
    const key = base58Decode(k)!;
    if (key.length !== 32) throw new Error(`not a 32-byte key: ${k}`);
    bytes.push(...key);
  }
  bytes.push(...new Array(32).fill(7)); // blockhash
  bytes.push(...cu16(ixs.length));
  for (const ix of ixs) {
    bytes.push(keys.indexOf(ix.program), ...cu16(ix.accounts.length), ...ix.accounts.map((a) => keys.indexOf(a)), ...cu16(ix.data.length), ...ix.data);
  }
  return Buffer.from(Uint8Array.from(bytes)).toString("base64");
}

export const P = {
  system: "11111111111111111111111111111111",
  token: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  ata: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  computeBudget: "ComputeBudget111111111111111111111111111111",
  memo: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
};
export const memoIx = (text: string): Ix => ({program: P.memo, accounts: [], data: [...new TextEncoder().encode(text)]});
export const RENT_SYSVAR = "SysvarRent111111111111111111111111111111111";
/** ATA CreateIdempotent as Layerswap builds it: [payer, account, owner, mint, system, token, rent sysvar]. */
export const ataCreate = (owner: string, account: string, rent = true): Ix =>
  ({program: P.ata, accounts: [SOL_SENDER, account, owner, SOL_USDC, P.system, P.token, ...(rent ? [RENT_SYSVAR] : [])], data: [1]});
export const usdcTransfer = (amount: bigint, to = SOL_DEPOSIT_USDC_ATA, from = SOL_SENDER_USDC_ATA, owner = SOL_SENDER): Ix =>
  ({program: P.token, accounts: [from, to, owner], data: [3, ...u64(amount)]});
export const memoV1Ix = (text: string, signer = SOL_SENDER): Ix => ({program: "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo", accounts: [signer], data: [...new TextEncoder().encode(text)]});
export const usdcTransferChecked = (amount: bigint, to = SOL_DEPOSIT_USDC_ATA, from = SOL_SENDER_USDC_ATA, owner = SOL_SENDER): Ix =>
  ({program: P.token, accounts: [from, SOL_USDC, to, owner], data: [12, ...u64(amount), 6]});
export const solTransfer = (lamports: bigint, to = SOL_DEPOSIT, from = SOL_SENDER): Ix => ({program: P.system, accounts: [from, to], data: [2, 0, 0, 0, ...u64(lamports)]});
export const computeLimit = (): Ix => ({program: P.computeBudget, accounts: [], data: [2, 0x40, 0x0d, 0x03, 0x00]});

// ── A fetch stub serving one swap ─────────────────────────────────────────────

export interface World {
  swap: Record<string, unknown>;
  quote: Record<string, unknown>;
  actions: Record<string, unknown>[];
  /** What the read-back answers (defaults to the created swap). */
  readBack?: () => Record<string, unknown>;
  /** What deposit_actions answers at the read-back (defaults to the created actions). */
  actionsBack?: () => Record<string, unknown>[];
  calls: {method: string; url: string; body?: string}[];
  createStatus?: number;
  createBody?: unknown;
}

export function world(w: Omit<World, "calls">): World {
  return {...w, calls: []};
}

export function stub(w: World): typeof fetch {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    w.calls.push({method, url, ...(typeof init?.body === "string" ? {body: init.body} : {})});
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {"content-type": "application/json"}});
    const path = new URL(url).pathname.replace(/^\/api\/v2/, "");
    if (path === "/networks") return json({data: NETWORKS.map((n) => ({...n, tokens: n.tokens.map((t) => ({...t, price_in_usd: 1}))}))});
    if (path === "/quote") return json({data: {quote: w.quote, refuel: null, reward: null}});
    if (path === "/swaps" && method === "POST") {
      if (w.createStatus) return w.createBody === undefined ? new Response("", {status: w.createStatus}) : json(w.createBody, w.createStatus);
      return json({data: {quote: w.quote, refuel: null, reward: null, swap: w.swap, deposit_actions: w.actions}});
    }
    if (path === `/swaps/${SWAP_ID}/deposit_speedup`) return json({data: {}});
    if (path === `/swaps/${SWAP_ID}/deposit_actions`) return json({data: w.actionsBack ? w.actionsBack() : w.actions});
    if (path === `/swaps/${SWAP_ID}`) return json({data: {quote: w.quote, swap: w.readBack ? w.readBack() : w.swap, deposit_actions: w.actions}});
    return new Response("", {status: 404});
  }) as typeof fetch;
}
