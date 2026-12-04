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

  // Each of these kept the secret readable in a way the first version of the suite did not see.
  for (const leak of ['property', 'numbers', 'buffer', 'base64', 'json', 'getter', 'accessor', 'map', 'after-sign']) {
    it(`a signer whose secret is readable (${leak}) fails the suite`, () => {
      const r = run('PqSignerLeak.suite.ts', { PQ_TOY_LEAK: leak })
      expect(r.passed, r.output).toBe(false)
      expect(r.output).toMatch(/shows no secret/)
    })
  }
  it('the same signer without the leak passes', () => {
    const r = run('PqSignerLeak.suite.ts', { PQ_TOY_LEAK: '' })
    expect(r.passed, r.output).toBe(true)
  })
})
