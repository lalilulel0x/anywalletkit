import {namespace} from "@anywalletkit/protocol-swap2-core/util";

/**
 * Layerswap (layerswap.io) — what this module pins and which chains it serves.
 *
 * Layerswap is a solver bridge: the source leg pays Layerswap on the source chain, and Layerswap pays the recipient
 * out of its own liquidity on the destination chain (or chains CCTP / a native rollup bridge / a DEX hop behind it).
 * The recipient, the destination and the minimum live in Layerswap's records under the swap id, not on chain: the
 * module reads the swap back and holds every field to the request before anything is signed (see `verify.ts`).
 */

/** Layerswap's v2 API. One base URL for mainnet and testnet: the API key picks the environment. */
export const LAYERSWAP_API = "https://api.layerswap.io/api/v2";

/**
 * LayerswapDepository (github.com/layerswap/layerswap-depository, `evm/src/LayerswapDepository.sol`; audited by
 * Hexens, March 2026). It holds nothing: `depositNative(id, receiver)` / `depositERC20(id, token, receiver, amount)`
 * forward the input in the same call to a receiver on the contract's own whitelist and emit
 * `Deposited(id, token, receiver, amount)`, `id` being the swap's sequence number. Deployed at one address; read on
 * 2026-12-01 on every EVM chain Layerswap lists (public RPCs from its `/networks`): runtime code keccak
 * `0xe2c5b091…` on each chain below, owner `0xB6103502673173ab5Df6A57Ac3017Db4e16af399`, not paused, whitelist
 * exactly {@link LAYERSWAP_RECEIVERS}. A second contract of the same code at `0x8f00775A…B038` (Ethereum, Mantle)
 * whitelists its own owner only and is not Layerswap's live one: it is never a target here.
 */
export const LAYERSWAP_DEPOSITORY = "0xe226e4825cb215abafad98fdd400583eab6a594f";

/**
 * The solver addresses the Depository forwards to (`getWhitelistedAddresses()`, the same two on every chain on
 * 2026-12-01; 0x2fc6…befe is the address Layerswap has paid out of since 2022). A deposit naming any other receiver
 * is refused even if Layerswap's owner key whitelists it later: a new receiver ships in a module release, after it
 * is read on chain. Both are plain accounts (no code).
 */
export const LAYERSWAP_RECEIVERS: readonly string[] = Object.freeze([
  "0x2fc617e933a52713247ce25730f6695920b3befe",
  "0x08b00ceee2fb66029b53d76110b19eeaabfd1e65",
]);

/** `depositNative(bytes32,address)` and `depositERC20(bytes32,address,address,uint256)`. */
export const DEPOSIT_NATIVE_SELECTOR = "0x80a6de92";
export const DEPOSIT_ERC20_SELECTOR = "0xf4371f63";

/**
 * EVM chains a deposit can leave from: the Depository at {@link LAYERSWAP_DEPOSITORY} with the pinned code, owner and
 * whitelist (read 2026-12-01). Layerswap also lists Flare, Cronos, Rootstock, Telos, Fuse, Flow, Citrea and 0G (no
 * Depository there) and Mode (its Depository did not answer the reads): those are destinations only.
 */
export const LAYERSWAP_DEPOSITORY_CHAINS: readonly number[] = Object.freeze([
  1, 10, 56, 100, 130, 137, 143, 146, 169, 196, 204, 252, 324, 360, 480, 988, 999, 1329, 1868, 2020, 2741, 2818, 4217,
  4326, 4663, 5000, 5042, 8217, 8453, 9745, 13371, 42161, 42220, 42793, 43114, 48900, 57073, 59144, 60808, 80094, 99901,
  167000, 534352, 747474, 7777777,
]);

/** Every EVM chain Layerswap listed on 2026-12-01 (`GET /networks`, type `evm`), as a destination. */
export const LAYERSWAP_EVM_CHAINS: readonly number[] = Object.freeze([
  ...LAYERSWAP_DEPOSITORY_CHAINS, 14, 25, 30, 40, 122, 747, 4114, 16661, 34443,
].sort((a, b) => a - b));

/** The non-EVM chains this module serves, by our CAIP-2 id → Layerswap's network name. */
export const LAYERSWAP_NON_EVM: Readonly<Record<string, string>> = Object.freeze({
  "solana:mainnet": "SOLANA_MAINNET",
  "ton:-239": "TON_MAINNET",
  "tron:728126428": "TRON_MAINNET",
  "bitcoin:mainnet": "BITCOIN_MAINNET",
});

/**
 * How the source leg is funded, per source family:
 *  - EVM: the Depository (`use_depository`), pinned above.
 *  - Solana: the wallet flow — Layerswap's serialized transfer with the swap's sequence number as a top-level memo.
 *    The deposit-address flow costs a sweep (≈ $0.36 on 100 USDC, 2026-12-01).
 *  - TON: the wallet flow — a transfer (or jetton transfer) with the swap's comment. TON has no deposit address.
 *  - Tron: the wallet flow — a TRC-20 transfer with the memo in `raw_data.data`. The deposit-address flow costs
 *    ≈ $4 a swap (2026-12-01).
 *  - Bitcoin: a deposit address minted for the swap (`use_deposit_address`): the wallet flow needs an OP_RETURN
 *    output the Bitcoin account does not write; the address costs ≈ 0.03 % (2026-12-01).
 */
export type LayerswapFunding = "depository" | "wallet" | "deposit_address";

export function fundingFor(sourceChain: string): LayerswapFunding | null {
  const ns = namespace(sourceChain);
  if (ns === "eip155") return LAYERSWAP_DEPOSITORY_CHAINS.includes(evmChainId(sourceChain) ?? -1) ? "depository" : null;
  if (ns === "solana" || ns === "ton" || ns === "tron") return sourceChain in LAYERSWAP_NON_EVM ? "wallet" : null;
  if (ns === "bitcoin") return sourceChain in LAYERSWAP_NON_EVM ? "deposit_address" : null;
  return null;
}

/** `eip155:<id>` → id, else null. */
export function evmChainId(caip2: string): number | null {
  const m = /^eip155:([1-9]\d{0,9})$/.exec(caip2);
  return m ? Number(m[1]) : null;
}

/**
 * Whether this module names the chain, and how: the numeric chain id for EVM (matched against `chain_id` in
 * Layerswap's network list), the network name otherwise; null for a chain this module does not serve. Requests carry
 * the `name` from Layerswap's list for either.
 */
export function layerswapNetwork(caip2: string): string | null {
  const id = evmChainId(caip2);
  if (id !== null) return LAYERSWAP_EVM_CHAINS.includes(id) ? String(id) : null;
  return Object.prototype.hasOwnProperty.call(LAYERSWAP_NON_EVM, caip2) ? LAYERSWAP_NON_EVM[caip2]! : null;
}

/** Layerswap's network name for a chain as its responses name it (EVM by chain id). */
export function sameNetwork(caip2: string, network: {name?: unknown; chain_id?: unknown} | null | undefined): boolean {
  if (!network) return false;
  const id = evmChainId(caip2);
  if (id !== null) return String(network.chain_id ?? "") === String(id);
  return network.name === LAYERSWAP_NON_EVM[caip2];
}

export const layerswap = {
  supportsChain(chain: string): boolean {
    return layerswapNetwork(chain) !== null;
  },
  /** A route this module can try: a source with a funding method, any served destination, never the same chain. */
  supports(from: string, to: string): boolean {
    return from !== to && fundingFor(from) !== null && layerswapNetwork(to) !== null;
  },
};
