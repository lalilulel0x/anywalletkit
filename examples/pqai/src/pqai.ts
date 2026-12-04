// RFC 0001 (rfcs/0001-pqai-hash-signatures.md) as running code. Each #region is one step.

// #region imports
import type { IWalletAccount, PqSigner } from '@anywalletkit/core'
import { applyPolicies, type Policies } from '@anywalletkit/kit'
import { ExposureLedger, bunkerPolicies, evmNonceProbe, nextSealedIndex, scanExposure, type ExposureReport, type LedgerStorage } from '@anywalletkit/bunker'
import { LEAN_SPHINCS_VERSION, LeanSphincsSigner, commitBindings, externalLeanSphincsSigner, leanSphincsVerify, pqDigest, type PqBinding, type PqBindingProof } from '@anywalletkit/pq-hash'
// #endregion imports

// #region step1-scan
/** Step 1a. Which of the user's keys have already shown their public key? */
export async function exposureOf(
  accounts: Array<{ chain: string; address: string; seedRooted: boolean }>,
  storage: LedgerStorage,
  rpc: (chain: string, method: string, params: unknown[]) => Promise<unknown>,
): Promise<{ ledger: ExposureLedger; reports: ExposureReport[] }> {
  const ledger = await ExposureLedger.load(storage)
  // One EVM key is the same address on every EVM network: ask all the networks the app uses.
  const probes = { eip155: evmNonceProbe(['eip155:1', 'eip155:8453', 'eip155:42161'], rpc) }
  return { ledger, reports: await scanExposure(accounts, { ledger, probes }) }
}
// #endregion step1-scan

// #region step1-bunker
/**
 * Step 1a. Put an account in the bunker: it may only sweep everything to a sealed address of the
 * same wallet. `appPolicies` (the app's own lists, fee caps and confirm screen) keep working.
 * In an app, pass the result of `bunkerPolicies` as `new Wallet(signer, { policies })`.
 */
export function inBunker<A extends IWalletAccount>(account: A, ledger: ExposureLedger, options: { protectedAddresses: Set<string>; sealedAddresses: Set<string>; appPolicies?: Policies }): A {
  const policies = bunkerPolicies(ledger, {
    protect: (intent) => options.protectedAddresses.has(intent.from.toLowerCase()),
    isSealedDestination: (_chain, address) => options.sealedAddresses.has(address.toLowerCase()),
    // The whole balance, minus the fee the account quotes for this very transfer.
    isFullSweep: async (intent) => intent.amount !== undefined && intent.amount + (await account.quoteTransfer({ recipient: intent.to ?? '', amount: intent.amount })).fee >= (await account.getBalance()),
    ...(options.appPolicies ? { inner: options.appPolicies } : {}),
  })
  return applyPolicies(account, policies, account.chain)
}

/** Step 1a. The address a protected account sweeps to: the first one nobody has ever seen. */
export function sweepTarget(ledger: ExposureLedger, chain: string, addressAt: (index: number) => string, isUsed: (address: string) => Promise<boolean>): Promise<{ index: number; address: string }> {
  return nextSealedIndex({ chain, addressAt, isUsed, ledger })
}
// #endregion step1-bunker

// #region step1-key
/**
 * Step 1b. The leanSPHINCS key of one account, from the seed the wallet already has, derived as
 * ERC-8499 does. The same key protects that account on every chain; what a signature is valid for
 * is fixed by the signed bytes. Nothing new to back up. Generate it once and keep the public key in
 * the keyring's metadata with `signer.keyType`: the key type is a draft, and the key signs for
 * testnets only until a published proposal defines the final one.
 */
export function leanKey(seed: Uint8Array, account = 0): LeanSphincsSigner {
  return LeanSphincsSigner.fromSeed(seed, account)
}

/**
 * Step 1b on a phone. Hermes is too slow to sign in JavaScript, so a native module signs and
 * TypeScript verifies every signature before it is released: two implementations have to agree.
 */
export function leanKeyOnPhone(publicKey: Uint8Array, native: { sign(message: Uint8Array): Promise<Uint8Array> }): PqSigner {
  return externalLeanSphincsSigner({ publicKey, sign: (message) => native.sign(message) })
}
// #endregion step1-key

// #region step1-commit
/**
 * Step 1c. One commitment for "each of my addresses is bound to this leanSPHINCS key". Publish the
 * 32-byte root in an Ethereum transaction: it reveals nothing, and it proves the bindings existed
 * before any curve was broken. Keep `salt` and `proofs`; they open a binding later. Testnet
 * addresses only, for now: a commitment is for good, and the key's derivation is still a draft.
 */
export function commitAccounts(seed: Uint8Array, salt: Uint8Array, accounts: Array<{ account: number; chain: string; address: string }>): { root: Uint8Array; bindings: PqBinding[]; proofs: PqBindingProof[] } {
  const bindings = accounts.map(({ account, chain, address }) => {
    const signer = leanKey(seed, account)
    try {
      return { chain, address, version: LEAN_SPHINCS_VERSION, publicKey: signer.publicKey }
    } finally {
      signer.dispose()
    }
  })
  return { ...commitBindings(bindings, salt), bindings }
}
// #endregion step1-commit

// #region step2-evm
/**
 * Step 2 (Ethereum). The leanSPHINCS account's transaction hash is what the key signs: 32 bytes
 * that already bind the chain, the account and the nonce. The standard account is not published
 * yet, so the transport that builds and submits the transaction is the missing piece; the signature
 * is ready today. A hash does not show its chain, so the caller names it: `chain` is the chain id
 * the transaction was built with, and the signer refuses anything that is not a testnet.
 */
export async function signForLeanAccount(signer: PqSigner, chain: string, transactionHash: Uint8Array): Promise<Uint8Array> {
  return signer.sign(transactionHash, { context: 'evm-frame', chain })
}
// #endregion step2-evm

// #region step3-vault
/**
 * Step 3 (Tron, Solana, TON, NEAR). A lean vault executes `payload` when it sees a leanSPHINCS
 * signature over a digest that names the chain, the vault and the vault's next nonce. Anyone may
 * submit it and pay the fee: the signature fixes what happens.
 */
export async function signVaultCall(signer: PqSigner, call: { chain: string; vault: string; nonce: bigint; payload: Uint8Array }): Promise<{ digest: Uint8Array; signature: Uint8Array }> {
  const digest = pqDigest({ domain: 'vault', chain: call.chain, account: call.vault, nonce: call.nonce, payload: call.payload })
  return { digest, signature: await signer.sign(digest, { context: 'vault' }) }
}

/** What the vault does on-chain, in TypeScript: rebuild the digest, check the signature and the nonce. */
export function vaultWouldAccept(vault: { chain: string; address: string; publicKey: Uint8Array; nonce: bigint }, payload: Uint8Array, signature: Uint8Array): boolean {
  const digest = pqDigest({ domain: 'vault', chain: vault.chain, account: vault.address, nonce: vault.nonce, payload })
  return leanSphincsVerify(vault.publicKey, digest, signature)
}
// #endregion step3-vault
