import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { externalPqSigner } from '@anywalletkit/core'
import { describePqSigner } from '../src/index.js'

// describePqSigner against core's own wrapper for keys held elsewhere, with a toy scheme behind it.
const sha256 = (...parts: Uint8Array[]): Uint8Array => {
  const h = createHash('sha256')
  for (const p of parts) h.update(p)
  return new Uint8Array(h.digest())
}
const publicKey = sha256(new TextEncoder().encode('toy key held elsewhere'))
const verify = (pk: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean => Buffer.from(sha256(pk, message)).equals(Buffer.from(signature))
describePqSigner('externalPqSigner (core)', {
  create: () => externalPqSigner({ algorithm: 'slh-dsa-sha2-128s', version: 'toy/v0', lifetime: 1n << 64n, publicKey, verify, sign: async (message) => sha256(publicKey, message) }),
  verify,
  signOptions: { context: 'solana-recovery-sign' },
  expected: { kind: 'external', algorithm: 'slh-dsa-sha2-128s', lifetime: 1n << 64n, publicKey },
  deterministic: true,
})

// The suite against signers it must accept and signers it must reject, one file each.
const dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'suites')
const run = (file: string, env: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, [join(dir, '../../../node_modules/vitest/vitest.mjs'), 'run', '--config', join(dir, 'vitest.config.ts'), '--root', dir, file], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...env } })
  return { passed: r.status === 0, output: `${r.stdout}\n${r.stderr}` }
}

describe('describePqSigner catches a signer that breaks a promise', () => {
  it('a correct signer passes', () => {
    const r = run('PqSignerClean.suite.ts')
    expect(r.passed, r.output).toBe(true)
  })
  const rejected: Array<[file: string, what: string, failing: RegExp]> = [
    ['PqSignerSignsAfterDispose', 'signs after dispose()', /dispose\(\) is idempotent and ends the signer/],
    ['PqSignerNoContext', 'signs without a context', /refuses a signature without a context/],
    ['PqSignerNoContextKey', 'signs when the options have no context at all', /refuses a signature without a context/],
    ['PqSignerBufferInputs', 'passes only a verifier that checks nothing, with Buffers as inputs', /verifies under its public key/],
    ['PqSignerAnyLength', 'signs a leanSPHINCS message that is not 32 bytes', /signs exactly 32 bytes/],
    ['PqSignerOtherKey', "returns another key's signature", /verifies under its public key/],
    ['PqSignerSharedKey', 'hands out its own public key array', /same public key every time, as a copy/],
    ['PqSignerSignsMainnet', 'signs a request it was told to refuse', /refuses: a mainnet/],
  ]
  for (const [file, what, failing] of rejected) {
    it(`a signer that ${what} fails the suite`, () => {
      const r = run(`${file}.suite.ts`)
      expect(r.passed, r.output).toBe(false)
      expect(r.output).toMatch(failing)
    })
  }

  // Second audit, 2026-12-04: signers that passed the suite as it was, one per run.
  const defects: Array<[defect: string, what: string, failing: RegExp, saying: RegExp]> = [
    ['wrongFromThirdSignature', 'is right twice and then signs under another key', /keeps one key over several signatures/, /signature 3, of another message/],
    ['keyChangesAfterSign', 'moves to a new key after its first signature', /keeps one key over several signatures/, /signature 2, of another message/],
    ['sharesSignature', 'hands the same signature array out again', /keeps one key over several signatures/, /the first message again, after the others|a signature is a new array every time/],
    ['wipesMessageOnSecondSign', "wipes the caller's message on a later signature", /signs: the signature verifies|keeps one key over several signatures/, /signing must not change the message/],
    ['writesOptions', "writes into the caller's options", /signs: the signature verifies/, /signing must not change the options/],
    ['writesOptionsOnRefusal', "writes into the caller's options when it refuses", /refuses a signature without a context/, /signing must not change the options/],
    ['signsNonBytes', 'signs a message that is not a Uint8Array', /refuses a message that is not a Uint8Array/, /an array of numbers: expected a SignerError, and the call was answered/],
    ['copiesThroughIterator', "copies the message through the array's own iterator", /signs the bytes the array holds/, /it signed what the methods answered/],
    ['garbageInFlight', 'releases zeros when disposed while it signs', /a call in flight when dispose\(\) is called/, /must still be a right one/],
    ['signsOnSecondTryAfterDispose', 'refuses once after dispose() and then signs', /dispose\(\) is idempotent and ends the signer/, /sign after dispose\(\), attempt 2: expected a SignerError, and the call was answered/],
    ['publicKeyOnSecondTryAfterDispose', 'gives its public key again after dispose()', /dispose\(\) is idempotent and ends the signer/, /getPublicKey after dispose\(\), attempt 2: expected a SignerError/],
    ['signsAfterDisposeOnceUsed', 'signs after dispose() once it has signed before', /dispose\(\) is idempotent and ends the signer/, /sign after a signature and dispose\(\), attempt 1: expected a SignerError/],
  ]
  for (const [defect, what, failing, saying] of defects) {
    it(`a signer that ${what} fails the suite`, () => {
      const r = run('PqSignerDefect.suite.ts', { PQ_TOY_DEFECT: defect })
      expect(r.passed, r.output).toBe(false)
      expect(r.output).toMatch(failing)
      expect(r.output).toMatch(saying)
    })
  }
  it('the same signer without a defect passes', () => {
    const r = run('PqSignerDefect.suite.ts', { PQ_TOY_DEFECT: '' })
    expect(r.passed, r.output).toBe(true)
  })

  // Each of these kept the secret readable in a way an earlier version of the suite did not see.
  const leaks: Array<[leak: string, where: RegExp]> = [
    ['property', /the signer before it signs/],
    ['numbers', /the signer before it signs/],
    ['buffer', /the signer before it signs/],
    ['base64', /the signer before it signs/],
    ['json', /the signer before it signs/],
    ['getter', /the signer before it signs/],
    ['accessor', /the signer before it signs/],
    ['map', /the signer before it signs/],
    ['after-sign', /the signer after it signed/],
    // Second audit, 2026-12-04.
    ['symbol', /the signer before it signs/],
    ['tail', /from byte 16\) are readable from the signer before it signs/],
    ['shifted-base64', /the signer before it signs/],
    ['colon-hex', /the signer before it signs/],
    ['decimal', /the signer before it signs/],
    ['latin1', /the signer before it signs/],
    ['bigint', /the signer before it signs/],
    ['deep', /the signer before it signs/],
    ['key-name', /the signer before it signs/],
    ['inspect', /the signer before it signs/],
    ['to-string', /the signer before it signs/],
    ['public-key-buffer', /the public key it returns, or the buffer behind it/],
    ['signature-buffer', /the signature it returns, or the buffer behind it/],
    ['after-refusal', /the signer after it refused/],
    ['error', /an error it throws/],
    ['error-cause', /an error it throws/],
    ['error-after-dispose', /an error it throws/],
  ]
  for (const [leak, where] of leaks) {
    it(`a signer whose secret is readable (${leak}) fails the suite`, () => {
      const r = run('PqSignerLeak.suite.ts', { PQ_TOY_LEAK: leak })
      expect(r.passed, r.output).toBe(false)
      expect(r.output).toMatch(/shows no secret/)
      expect(r.output).toMatch(where)
    })
  }
  it('the same signer without the leak passes', () => {
    const r = run('PqSignerLeak.suite.ts', { PQ_TOY_LEAK: '' })
    expect(r.passed, r.output).toBe(true)
  })
})
