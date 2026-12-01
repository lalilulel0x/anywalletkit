import {decodeFunctionData, encodeFunctionData, pad, toHex} from "viem";
import {ed25519} from "@noble/curves/ed25519.js";
import {sha256} from "@noble/hashes/sha2.js";
import {base64Bytes} from "@anywalletkit/protocol-swap2-core/util";
import type {Swap2RefusalReason} from "@anywalletkit/protocol-swap2-core/errors";
import {withReason} from "@anywalletkit/protocol-swap2-core/errors";
import {LAYERSWAP_DEPOSITORY, LAYERSWAP_RECEIVERS, evmChainId, sameNetwork, type LayerswapFunding} from "./config.js";
import {addressKey, baseUnits, tokenKey, unitsToDecimal} from "./api.js";

/**
 * Everything a Layerswap answer is held to before a deposit is built or signed. Layerswap's deposit names the swap
 * (its sequence number) and nothing else — not the recipient, not the destination, not the minimum — so the only
 * guard on those is the swap record itself: read back and compared with the request, field by field, before every
 * build. On the source leg the deposit is rebuilt from this side's values wherever the chain allows (EVM: the
 * Depository call byte for byte; Solana: every instruction read), so the answer can only add what is checked here.
 */

/** A refusal this module raises: a named check and the reason class the engine reports. */
export class LayerswapRefusal extends Error {
  constructor(readonly check: string, message: string, reason: Swap2RefusalReason) {
    super(`layerswap: ${message}`);
    this.name = "LayerswapRefusal";
    withReason(this, reason);
  }
}

function fail(check: string, message: string, reason: Swap2RefusalReason = "policy_refused"): never {
  throw new LayerswapRefusal(check, message, reason);
}

/** What was asked — kept on this side and compared with every answer. */
export interface LayerswapRequest {
  sourceChain: string;
  destChain: string;
  /** Source token contract / mint / jetton master; null for the native coin. */
  sourceContract: string | null;
  sourceDecimals: number;
  destContract: string | null;
  amount: bigint;
  /** The account that funds the deposit (and the refund address). */
  sender: string;
  recipient: string;
  funding: LayerswapFunding;
}

// ── The swap record ─────────────────────────────────────────────────────────

export interface LayerswapSwapRecord {
  id: string;
  sequence: bigint;
  status: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `swap` of a create / details answer, held to the request: networks, tokens, recipient, sender, amount,
 * funding flag; its id and sequence number well-formed. The amount is held exactly on the deposit action.
 */
export function checkSwapRecord(request: LayerswapRequest, swap: unknown): LayerswapSwapRecord {
  if (swap === null || typeof swap !== "object") fail("swap-record", "the answer carries no swap", "upstream_unavailable");
  const s = swap as Record<string, unknown>;
  const id = typeof s.id === "string" ? s.id : "";
  if (!UUID.test(id)) fail("swap-record", "the swap has no id", "upstream_unavailable");
  const seqRaw = (s.metadata as {sequence_number?: unknown} | null | undefined)?.sequence_number;
  if (typeof seqRaw !== "number" || !Number.isSafeInteger(seqRaw) || seqRaw <= 0) fail("swap-record", "the swap has no sequence number", "upstream_unavailable");
  if (!sameNetwork(request.sourceChain, s.source_network as never)) fail("swap-source", `the swap leaves from ${describe(s.source_network)}, not ${request.sourceChain}`, "vault_mismatch");
  if (!sameNetwork(request.destChain, s.destination_network as never)) fail("swap-destination", `the swap pays out on ${describe(s.destination_network)}, not ${request.destChain}`, "vault_mismatch");
  const srcToken = (s.source_token ?? null) as {contract?: unknown} | null;
  const dstToken = (s.destination_token ?? null) as {contract?: unknown} | null;
  if (!srcToken || tokenKey(request.sourceChain, srcToken.contract as string | null) !== tokenKey(request.sourceChain, request.sourceContract)) {
    fail("swap-source-token", "the swap takes another source token than the one asked", "policy_refused");
  }
  if (!dstToken || tokenKey(request.destChain, dstToken.contract as string | null) !== tokenKey(request.destChain, request.destContract)) {
    fail("swap-destination-token", "the swap pays out another token than the one asked", "policy_refused");
  }
  const recipient = addressKey(request.destChain, s.destination_address);
  if (!recipient || recipient !== addressKey(request.destChain, request.recipient)) {
    fail("swap-recipient", "the swap pays out to another address than the recipient asked", "recipient_mismatch");
  }
  // The record does not echo the source or refund address it was given (seen 2026-12-01); the deposit itself is this
  // account's own transfer or its own signature, checked per family. A record that does name a source address must
  // name this account.
  if (s.source_address !== undefined && s.source_address !== null && addressKey(request.sourceChain, s.source_address) !== addressKey(request.sourceChain, request.sender)) {
    fail("swap-sender", "the swap is recorded for another source address", "policy_refused");
  }
  if (Array.isArray(s.integrator_fee_splits) ? s.integrator_fee_splits.length > 0 : s.integrator_fee_splits !== undefined && s.integrator_fee_splits !== null) {
    fail("swap-fee", "the swap carries an integrator fee this module did not ask for", "policy_refused");
  }
  // The amount is held exactly on the deposit; the record's (a JSON double) must still be the input.
  const asked = Number(unitsToDecimal(request.amount, request.sourceDecimals));
  if (typeof s.requested_amount !== "number" || !(Math.abs(s.requested_amount - asked) <= Math.abs(asked) * 1e-9)) {
    fail("swap-amount", "the swap is recorded for another amount than the input", "policy_refused");
  }
  if ((s.use_deposit_address === true) !== (request.funding === "deposit_address")) {
    fail("swap-funding", "the swap was created for another funding method", "policy_refused");
  }
  const status = typeof s.status === "string" ? s.status : "";
  return {id: id.toLowerCase(), sequence: BigInt(seqRaw as number), status};
}

function describe(network: unknown): string {
  const n = network as {name?: unknown; chain_id?: unknown} | null;
  return clipName(n?.name ?? n?.chain_id ?? "an unnamed network");
}
function clipName(v: unknown): string {
  return String(v).replace(/[^\x20-\x7e]/g, "?").slice(0, 60);
}

// ── Deposit actions ─────────────────────────────────────────────────────────

export interface LayerswapAction {
  type: string;
  step: string;
  toAddress: string;
  amountInBaseUnits: bigint | null;
  callData: string | null;
  gasLimit: bigint | null;
  network: {name?: unknown; chain_id?: unknown} | null;
  tokenContract: string | null;
}

/**
 * The one action this account must perform. The workflow lists every step with its status; only an
 * `action_required` item carries transaction fields. An approval step Layerswap lists is not used (the engine
 * approves exactly the input to the pinned Depository); a signing step (gasless, Permit2) is never taken.
 */
export function pickAction(actions: unknown): LayerswapAction {
  if (!Array.isArray(actions) || actions.length === 0 || actions.length > 8) fail("actions", "the swap has no deposit action", "upstream_unavailable");
  const steps = (actions as Array<Record<string, unknown>>).filter((a) => a && typeof a === "object" && !/approve/i.test(String(a.step ?? "")));
  const open = (want: (status: unknown) => boolean) => steps.filter((a) => want(a.status));
  // The step this account must take: the one action_required; else (an approval step listed as the required one) the
  // pending deposit — the engine approves the Depository itself. Never a completed or failed step.
  let usable = open((st) => st === undefined || st === null || st === "action_required");
  if (usable.length === 0) usable = open((st) => st === "pending");
  if (usable.length !== 1) fail("actions", usable.length === 0 ? "the swap asks for no deposit this account can make" : "the swap asks for more than one deposit transaction", "unsupported_pair");
  const a = usable[0]!;
  const type = typeof a.type === "string" ? a.type : "";
  if (type !== "transfer" && type !== "manual_transfer") fail("actions", `the swap asks for a "${clipName(type)}" action, only a transfer is made`, "unsupported_pair");
  if (a.typed_data !== undefined && a.typed_data !== null) fail("actions", "the deposit action carries typed data to sign", "policy_refused");
  if (typeof a.to_address !== "string" || a.to_address.trim() === "") fail("actions", "the deposit action names no address", "upstream_unavailable");
  const gas = typeof a.gas_limit === "string" && /^[1-9]\d{0,9}$/.test(a.gas_limit) ? BigInt(a.gas_limit) : null;
  const token = a.token as {contract?: unknown} | null | undefined;
  return {
    type,
    step: typeof a.step === "string" ? a.step : "",
    toAddress: (a.to_address as string).trim(),
    amountInBaseUnits: baseUnits(a.amount_in_base_units),
    callData: typeof a.call_data === "string" && a.call_data !== "" ? a.call_data : null,
    gasLimit: gas,
    network: (a.network ?? null) as LayerswapAction["network"],
    tokenContract: typeof token?.contract === "string" && token.contract !== "" ? token.contract : null,
  };
}

/** What every family checks first: the action's network and token are the request's. */
function commonAction(request: LayerswapRequest, a: LayerswapAction): void {
  if (!sameNetwork(request.sourceChain, a.network)) fail("action-network", `the deposit is on ${describe(a.network)}, not ${request.sourceChain}`, "vault_mismatch");
  if (tokenKey(request.sourceChain, a.tokenContract) !== tokenKey(request.sourceChain, request.sourceContract)) {
    fail("action-token", "the deposit moves another token than the swap's input", "policy_refused");
  }
}

// ── EVM: the pinned Depository ──────────────────────────────────────────────

export const DEPOSITORY_ABI = [
  {type: "function", name: "depositNative", stateMutability: "payable", inputs: [{name: "id", type: "bytes32"}, {name: "receiver", type: "address"}], outputs: []},
  {type: "function", name: "depositERC20", stateMutability: "nonpayable", inputs: [{name: "id", type: "bytes32"}, {name: "token", type: "address"}, {name: "receiver", type: "address"}, {name: "amount", type: "uint256"}], outputs: []},
] as const;

export interface EvmDeposit {
  to: string;
  data: `0x${string}`;
  value: bigint;
  chainId: number;
  /** ERC-20 input: the spender to approve for exactly the input — the Depository. */
  approvalAddress?: string;
  receiver: string;
  gasLimit: bigint | null;
}

/** The swap id as the Depository carries it: the sequence number, big-endian in 32 bytes. */
export function depositId(sequence: bigint): `0x${string}` {
  return pad(toHex(sequence), {size: 32});
}

/**
 * The Depository call, rebuilt here from the request, the swap's sequence number and a pinned receiver, and required
 * to equal Layerswap's byte for byte; the target and the approval spender are the pinned Depository.
 */
export function checkEvmDeposit(request: LayerswapRequest, swap: LayerswapSwapRecord, a: LayerswapAction): EvmDeposit {
  commonAction(request, a);
  const chainId = evmChainId(request.sourceChain);
  if (chainId === null) fail("evm-chain", `${request.sourceChain} is not an EVM chain`, "vault_mismatch");
  if (a.type !== "transfer") fail("evm-action", "an EVM deposit must be the Depository call", "unsupported_pair");
  if (a.toAddress.toLowerCase() !== LAYERSWAP_DEPOSITORY) fail("evm-target", `the deposit calls ${clipName(a.toAddress)}, not the pinned Depository`, "policy_refused");
  const data = a.callData;
  if (!data || !/^0x[0-9a-fA-F]+$/.test(data)) fail("evm-calldata", "the deposit carries no calldata", "upstream_unavailable");
  let decoded: {functionName: string; args: readonly unknown[]};
  try {
    decoded = decodeFunctionData({abi: DEPOSITORY_ABI, data: data as `0x${string}`}) as never;
  } catch {
    return fail("evm-calldata", "the deposit is not a Depository deposit call", "policy_refused");
  }
  const receiver = String(decoded.args[decoded.functionName === "depositNative" ? 1 : 2] ?? "").toLowerCase();
  if (!LAYERSWAP_RECEIVERS.includes(receiver)) fail("evm-receiver", `the deposit forwards to ${clipName(receiver)}, not a pinned Layerswap receiver`, "policy_refused");
  const id = depositId(swap.sequence);
  const native = request.sourceContract === null;
  const expected = native
    ? encodeFunctionData({abi: DEPOSITORY_ABI, functionName: "depositNative", args: [id, receiver as `0x${string}`]})
    : encodeFunctionData({abi: DEPOSITORY_ABI, functionName: "depositERC20", args: [id, request.sourceContract as `0x${string}`, receiver as `0x${string}`, request.amount]});
  if (data.toLowerCase() !== expected.toLowerCase()) {
    fail("evm-calldata", native ? "the deposit is not depositNative for this swap" : "the deposit is not depositERC20 of exactly the input for this swap", "policy_refused");
  }
  const value = a.amountInBaseUnits ?? 0n;
  if (native ? value !== request.amount : value !== 0n) fail("evm-value", native ? `the deposit sends ${value}, not the input ${request.amount}` : "an ERC-20 deposit must not attach native value", "policy_refused");
  return {
    to: LAYERSWAP_DEPOSITORY,
    data: expected,
    value: native ? request.amount : 0n,
    chainId: chainId!,
    ...(native ? {} : {approvalAddress: LAYERSWAP_DEPOSITORY}),
    receiver,
    gasLimit: a.gasLimit,
  };
}

// ── TON: transfer / jetton transfer with the swap's comment ────────────────

export interface MemoDeposit {
  to: string;
  value: bigint;
  memo?: string;
}

export function checkTonDeposit(request: LayerswapRequest, swap: LayerswapSwapRecord, a: LayerswapAction): MemoDeposit {
  commonAction(request, a);
  if (a.type !== "transfer") fail("ton-action", "a TON deposit must be a transfer with the swap's comment", "unsupported_pair");
  let payload: {amount?: unknown; asset?: unknown; comment?: unknown};
  try {
    payload = JSON.parse(a.callData ?? "") as typeof payload;
  } catch {
    return fail("ton-payload", "the TON deposit carries no comment payload", "upstream_unavailable");
  }
  const comment = typeof payload?.comment === "string" ? payload.comment : "";
  // The comment is how Layerswap's shared address tells deposits apart: it must name THIS swap (its sequence number).
  if (comment !== swap.sequence.toString(10)) fail("ton-comment", "the TON deposit comment does not name this swap", "policy_refused");
  if (request.sourceContract === null) {
    if (a.amountInBaseUnits !== request.amount) fail("ton-amount", `the deposit sends ${a.amountInBaseUnits ?? "nothing"}, not the input ${request.amount}`, "policy_refused");
  } else if (baseUnits(payload.amount) !== request.amount) {
    fail("ton-amount", "the jetton transfer amount is not the input", "policy_refused");
  }
  if (!addressKey(request.sourceChain, a.toAddress)) fail("ton-target", "the TON deposit address is not a TON address", "upstream_unavailable");
  return {to: a.toAddress, value: request.amount, memo: comment};
}

// ── Tron: TRC-20 / TRX transfer with the memo in raw_data.data ─────────────

const TRON_ADDRESS = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;

export function checkTronDeposit(request: LayerswapRequest, swap: LayerswapSwapRecord, a: LayerswapAction): MemoDeposit {
  commonAction(request, a);
  if (a.type !== "transfer") fail("tron-action", "a Tron deposit must be a transfer with the swap's memo", "unsupported_pair");
  if (!TRON_ADDRESS.test(a.toAddress)) fail("tron-target", "the Tron deposit address is not a Tron address", "upstream_unavailable");
  const memo = a.callData ?? "";
  if (memo !== swap.sequence.toString(10)) fail("tron-memo", "the Tron deposit memo does not name this swap", "policy_refused");
  // The action's base-unit amount is the transfer's: the token amount for TRC-20, the TRX value otherwise.
  if (a.amountInBaseUnits !== request.amount) fail("tron-amount", `the deposit sends ${a.amountInBaseUnits ?? "nothing"}, not the input ${request.amount}`, "policy_refused");
  return {to: a.toAddress, value: request.amount, memo};
}

// ── Bitcoin: a deposit address minted for the swap ─────────────────────────

const BTC_ADDRESS = /^(?:bc1[02-9ac-hj-np-z]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/;

export function checkBitcoinDeposit(request: LayerswapRequest, a: LayerswapAction): MemoDeposit {
  commonAction(request, a);
  if (a.type !== "manual_transfer") fail("btc-action", "a Bitcoin deposit must go to the swap's deposit address", "unsupported_pair");
  if (a.callData !== null) fail("btc-action", "the Bitcoin deposit asks for a memo output, which this account does not write", "unsupported_pair");
  if (!BTC_ADDRESS.test(a.toAddress)) fail("btc-target", "the deposit address is not a Bitcoin mainnet address", "upstream_unavailable");
  if (a.amountInBaseUnits !== request.amount) fail("btc-amount", `the deposit asks for ${a.amountInBaseUnits ?? "nothing"} sat, not the input ${request.amount}`, "policy_refused");
  return {to: a.toAddress, value: request.amount};
}

// ── Solana: Layerswap's serialized legacy transfer, read instruction by instruction ──

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58Decode(text: string): Uint8Array | null {
  if (!/^[1-9A-HJ-NP-Za-km-z]{1,64}$/.test(text)) return null;
  let n = 0n;
  for (const ch of text) n = n * 58n + BigInt(B58.indexOf(ch));
  const bytes: number[] = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of text) { if (ch !== "1") break; bytes.unshift(0); }
  return Uint8Array.from(bytes);
}

export function base58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = `1${out}`; }
  return out;
}

/** Compute a deposit may ask for: a transfer, a memo and one account creation run far below this. */
export const SOLANA_MAX_COMPUTE_UNITS = 400_000;
/** Priority fee cap, micro-lamports per compute unit: 400 000 × 5 000 000 = 0.002 SOL at most. */
export const SOLANA_MAX_MICROLAMPORTS = 5_000_000n;

export const SOLANA_PROGRAMS = Object.freeze({
  system: "11111111111111111111111111111111",
  token: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  token2022: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PazqiGFRk8ZVvo",
  ata: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  computeBudget: "ComputeBudget111111111111111111111111111111",
  memoV1: "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo",
  memoV2: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
});
/** The same message behind one empty signature slot (count 1, 64 zero bytes), as base64 wire. */
export function withSignatureSlot(bytes: Uint8Array, messageOffset: number): string {
  const message = bytes.subarray(messageOffset);
  const out = new Uint8Array(1 + 64 + message.length);
  out[0] = 1;
  out.set(message, 65);
  return base64Encode(out);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** Standard base64 with padding, without Buffer or btoa (Hermes). */
export function base64Encode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!, b1 = bytes[i + 1], b2 = bytes[i + 2];
    const n = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (b1 === undefined ? "=" : B64[(n >> 6) & 63]!) + (b2 === undefined ? "=" : B64[n & 63]!);
  }
  return out;
}

/** Listed (as an account, never called) by the associated-token-account Create instruction Layerswap builds. */
export const SOLANA_RENT_SYSVAR = "SysvarRent111111111111111111111111111111111";

interface LegacyInstruction {program: string; accounts: string[]; data: Uint8Array}
export interface LegacyMessage {
  numSignatures: number;
  requiredSignatures: number;
  /** Where the message starts: after the signature count and the signature slots. */
  messageOffset: number;
  keys: string[];
  instructions: LegacyInstruction[];
}

/** A Solana wire transaction with a LEGACY message (what Layerswap returns), parsed; null for anything else. */
export function parseLegacyTransaction(bytes: Uint8Array): LegacyMessage | null {
  let o = 0;
  const u8 = (): number => { if (o >= bytes.length) throw new Error("short"); return bytes[o++]!; };
  const cu16 = (): number => { let v = 0; for (let s = 0; s < 21; s += 7) { const b = u8(); v |= (b & 0x7f) << s; if (!(b & 0x80)) return v; } throw new Error("bad length"); };
  const take = (n: number): Uint8Array => { if (n < 0 || o + n > bytes.length) throw new Error("short"); const out = bytes.subarray(o, o + n); o += n; return out; };
  try {
    const numSignatures = cu16();
    if (numSignatures > 8) return null;
    take(64 * numSignatures);
    const messageOffset = o;
    const first = u8();
    if (first & 0x80) return null; // a versioned (v0) message
    const requiredSignatures = first;
    u8(); u8();
    const numKeys = cu16();
    if (numKeys === 0 || numKeys > 64) return null;
    const keys: string[] = [];
    for (let i = 0; i < numKeys; i++) keys.push(base58Encode(take(32)));
    take(32); // recent blockhash
    const numIx = cu16();
    if (numIx > 16) return null;
    const instructions: LegacyInstruction[] = [];
    for (let i = 0; i < numIx; i++) {
      const p = u8();
      const na = cu16();
      const idx = Array.from(take(na));
      const data = take(cu16());
      if (p >= keys.length || idx.some((k) => k >= keys.length)) return null;
      instructions.push({program: keys[p]!, accounts: idx.map((k) => keys[k]!), data: Uint8Array.from(data)});
    }
    if (o !== bytes.length) return null;
    return {numSignatures, requiredSignatures, messageOffset, keys, instructions};
  } catch {
    return null;
  }
}

/** The associated token account of `owner` for `mint` under `tokenProgram` (the PDA, first off-curve bump). */
export function associatedTokenAccount(owner: string, mint: string, tokenProgram: string): string | null {
  const o = base58Decode(owner), m = base58Decode(mint), t = base58Decode(tokenProgram), ata = base58Decode(SOLANA_PROGRAMS.ata);
  if (!o || !m || !t || !ata || o.length !== 32 || m.length !== 32 || t.length !== 32) return null;
  const marker = new TextEncoder().encode("ProgramDerivedAddress");
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha256(Uint8Array.from([...o, ...t, ...m, bump, ...ata, ...marker]));
    let onCurve = true;
    try { ed25519.Point.fromBytes(h); } catch { onCurve = false; }
    if (!onCurve) return base58Encode(h);
  }
  return null;
}

const u64le = (d: Uint8Array, at: number): bigint => {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(d[at + i]!);
  return v;
};

export interface SolanaDeposit {
  serializedTx: string;
  /** The deposit address the transfer pays (its owner, for a token transfer). */
  depositTo: string;
  /** The SOL the transaction may move besides fees: the input for a SOL source, nothing for a token. */
  value: bigint;
}

/**
 * Layerswap's Solana deposit, read instruction by instruction: a legacy message this account alone signs; only the
 * system, token, associated-token, compute-budget and memo programs; exactly one top-level memo, the swap's sequence
 * number; exactly one transfer of exactly the input, from this account, to the deposit address (SOL) or its
 * associated token account (SPL, `transferChecked` with the source mint and decimals); an account creation only for
 * that associated token account. The wallet then simulates it and holds the balances to the input.
 */
export function checkSolanaDeposit(request: LayerswapRequest, swap: LayerswapSwapRecord, a: LayerswapAction): SolanaDeposit {
  commonAction(request, a);
  if (a.type !== "transfer") fail("solana-action", "a Solana deposit must be the prepared transfer", "unsupported_pair");
  const bytes = a.callData ? base64Bytes(a.callData) : null;
  const tx = bytes ? parseLegacyTransaction(bytes) : null;
  if (!tx) fail("solana-tx", "the Solana deposit is not a legacy transaction", "policy_refused");
  const t = tx!;
  if (t.requiredSignatures !== 1 || t.keys[0] !== request.sender) fail("solana-signer", "the Solana deposit is not signed by this account alone", "policy_refused");
  // Layerswap sends the message with no signature slots (seen 2026-12-01); the wallet's decoder wants one per required
  // signer. Only an empty or a single slot is taken; the message bytes are passed on unchanged either way.
  if (t.numSignatures !== 0 && t.numSignatures !== 1) fail("solana-signer", "the Solana deposit carries signature slots for other signers", "policy_refused");
  const allowed = new Set(Object.values(SOLANA_PROGRAMS));
  const foreign = t.instructions.find((ix) => !allowed.has(ix.program as never));
  if (foreign) fail("solana-program", `the Solana deposit calls ${clipName(foreign.program)}`, "policy_refused");
  const memos = t.instructions.filter((ix) => ix.program === SOLANA_PROGRAMS.memoV1 || ix.program === SOLANA_PROGRAMS.memoV2);
  const want = new TextEncoder().encode(swap.sequence.toString(10));
  const memo = memos[0]?.data;
  if (memos.length !== 1 || !memo || memo.length !== want.length || memo.some((b, i) => b !== want[i])) {
    fail("solana-memo", "the Solana deposit does not carry exactly this swap's memo", "policy_refused");
  }
  const native = request.sourceContract === null;
  let transfers = 0;
  let limits = 0, prices = 0, creates = 0;
  let createdUnder: string | null = null, transferredUnder: string | null = null;
  for (const ix of t.instructions) {
    if (ix.program === SOLANA_PROGRAMS.memoV1 || ix.program === SOLANA_PROGRAMS.memoV2) continue;
    if (ix.program === SOLANA_PROGRAMS.computeBudget) {
      // Only SetComputeUnitLimit (2, u32) and SetComputeUnitPrice (3, u64 micro-lamports), once each and bounded: the
      // API knows the sender, so an unbounded price would be a fee drain the balance guard does not count.
      if (ix.data.length === 5 && ix.data[0] === 2) {
        const units = ix.data[1]! | (ix.data[2]! << 8) | (ix.data[3]! << 16) | (ix.data[4]! * 2 ** 24);
        if (++limits > 1 || units > SOLANA_MAX_COMPUTE_UNITS) fail("solana-compute", "the Solana deposit sets a compute limit above a transfer's", "policy_refused");
      } else if (ix.data.length === 9 && ix.data[0] === 3) {
        if (++prices > 1 || u64le(ix.data, 1) > SOLANA_MAX_MICROLAMPORTS) fail("solana-compute", "the Solana deposit sets a priority fee above the cap", "policy_refused");
      } else {
        fail("solana-compute", "the Solana deposit sets an unexpected compute-budget instruction", "policy_refused");
      }
      continue;
    }
    if (ix.program === SOLANA_PROGRAMS.system) {
      // SystemProgram::Transfer (2): [from, to], lamports u64.
      if (!native || ix.data.length !== 12 || ix.data[0] !== 2 || ix.data[1] !== 0 || ix.data[2] !== 0 || ix.data[3] !== 0) fail("solana-system", "the Solana deposit runs an unexpected system instruction", "policy_refused");
      if (ix.accounts[0] !== request.sender || ix.accounts[1] !== a.toAddress) fail("solana-transfer", "the SOL transfer is not from this account to the deposit address", "policy_refused");
      if (u64le(ix.data, 4) !== request.amount) fail("solana-amount", "the SOL transfer is not exactly the input", "policy_refused");
      transfers++;
      continue;
    }
    if (ix.program === SOLANA_PROGRAMS.ata) {
      // CreateIdempotent (1) / Create (0) of an associated token account for the source mint, paid by this account:
      // this account's own (what Layerswap's message does, seen 2026-12-01) or the deposit address's.
      if (native || !(ix.data.length === 0 || (ix.data.length === 1 && (ix.data[0] === 0 || ix.data[0] === 1)))) fail("solana-ata", "the Solana deposit runs an unexpected account instruction", "policy_refused");
      // Accounts: [payer, associated account, owner, mint, system program, token program(, rent sysvar)] — once,
      // under the token program the transfer runs (checked below), never another program that would own the rent.
      const program = ix.accounts[5];
      if (++creates > 1 || (ix.accounts.length !== 6 && !(ix.accounts.length === 7 && ix.accounts[6] === SOLANA_RENT_SYSVAR)) || ix.accounts[4] !== SOLANA_PROGRAMS.system || (program !== SOLANA_PROGRAMS.token && program !== SOLANA_PROGRAMS.token2022)) {
        fail("solana-ata", "the Solana deposit runs an unexpected account instruction", "policy_refused");
      }
      const owner = ix.accounts[2];
      const created = owner === request.sender || owner === a.toAddress ? associatedTokenAccount(owner, request.sourceContract!, program!) : null;
      if (ix.accounts[0] !== request.sender || ix.accounts[3] !== request.sourceContract || !created || ix.accounts[1] !== created) {
        fail("solana-ata", "the Solana deposit creates an account that is neither this account's nor the deposit address's", "policy_refused");
      }
      createdUnder = program!;
      continue;
    }
    // Token / Token-2022: Transfer (3) [source, destination, owner] amount u64, or TransferChecked (12)
    // [source, mint, destination, owner] amount u64 + decimals u8. Source and destination are the associated token
    // accounts of this account and of the deposit address for the source mint, so the mint is fixed either way.
    if (native) fail("solana-token", "a SOL deposit runs a token instruction", "policy_refused");
    const checked = ix.data.length === 10 && ix.data[0] === 12;
    const plain = ix.data.length === 9 && ix.data[0] === 3;
    if (!checked && !plain) fail("solana-token", "the Solana deposit runs an unexpected token instruction", "policy_refused");
    const [src, dst, owner] = checked ? [ix.accounts[0], ix.accounts[2], ix.accounts[3]] : [ix.accounts[0], ix.accounts[1], ix.accounts[2]];
    if (checked && (ix.accounts[1] !== request.sourceContract || ix.data[9] !== request.sourceDecimals)) fail("solana-token", "the token transfer is not of the source mint", "policy_refused");
    if (owner !== request.sender) fail("solana-token", "the token transfer is not authorized by this account", "policy_refused");
    if (u64le(ix.data, 1) !== request.amount) fail("solana-amount", "the token transfer is not exactly the input", "policy_refused");
    const own = associatedTokenAccount(request.sender, request.sourceContract!, ix.program);
    if (!own || src !== own) fail("solana-token", "the token transfer does not spend this account's own token account", "policy_refused");
    const theirs = associatedTokenAccount(a.toAddress, request.sourceContract!, ix.program);
    if (!theirs || dst !== theirs) fail("solana-transfer", "the token transfer does not pay the deposit address's token account", "policy_refused");
    transferredUnder = ix.program;
    transfers++;
  }
  if (transfers !== 1) fail("solana-transfer", "the Solana deposit does not make exactly one transfer", "policy_refused");
  if (createdUnder !== null && createdUnder !== transferredUnder) fail("solana-ata", "the Solana deposit creates the account under another token program than the transfer's", "policy_refused");
  return {serializedTx: t.numSignatures === 1 ? a.callData! : withSignatureSlot(bytes!, t.messageOffset), depositTo: a.toAddress, value: native ? request.amount : 0n};
}
