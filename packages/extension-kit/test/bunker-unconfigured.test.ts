// Bunker adapter: an extension that does not use it gets the kit exactly as it was — no export, no import and no
// dependency of the main entry changed. The one line the kit itself gained (a third argument to `signerFor`) is
// ignored by every signer that does not ask for it.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as kit from '../src/index.js'
import * as adapter from '../src/bunker/index.js'
import { ApprovalQueue, createSignHandler, memoryApprovalWindow, type EvmNetwork, type EvmSigner } from '../src/index.js'
import { A, ETH, SITE, flush } from './bunker-setup.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('extension-kit without the Bunker adapter', () => {
  it('the main entry exports nothing of it', () => {
    const names = Object.keys(kit)
    for (const name of Object.keys(adapter)) expect(names, name).not.toContain(name)
    expect(names.filter((n) => /bunker/i.test(n))).toEqual([])
  })

  it('no module of the main entry imports the adapter, @anywalletkit/bunker or @anywalletkit/kit', () => {
    const files = readdirSync(join(root, 'src')).filter((f) => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(20)
    for (const file of files) {
      const source = readFileSync(join(root, 'src', file), 'utf8')
      const imports = [...source.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"\n]*?from\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] ?? m[2]!)
      for (const spec of imports) {
        expect(spec, `${file} imports ${spec}`).not.toMatch(/^@anywalletkit\/(bunker|kit)(\/|$)/)
        expect(spec, `${file} imports ${spec}`).not.toMatch(/(^|\/)bunker(\/|$)/)
      }
    }
  })

  it('the two packages the adapter needs are optional peers, not dependencies', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies: Record<string, string>; peerDependencies: Record<string, string>; peerDependenciesMeta: Record<string, { optional?: boolean }>; exports: Record<string, unknown> }
    for (const name of ['@anywalletkit/bunker', '@anywalletkit/kit']) {
      expect(pkg.dependencies[name], name).toBeUndefined()
      expect(pkg.peerDependencies[name], name).toBeDefined()
      expect(pkg.peerDependenciesMeta[name], name).toEqual({ optional: true })
    }
    expect(Object.keys(pkg.exports)).toEqual(['.', './bunker', './package.json'])
  })

  it('a signer written for two arguments signs as before; one that asks is told the origin and the request', async () => {
    const window = memoryApprovalWindow()
    const approvals = new ApprovalQueue(window)
    const seen: unknown[][] = []
    const signer: EvmSigner = { signMessage: async () => '0xmessage', signTypedData: async () => '0xtyped', signTransaction: async () => '0xraw' }
    // The shape every wallet has today: (address, network).
    const signerFor = async (address: string, network: EvmNetwork, ...rest: unknown[]) => { seen.push([address, network.caip2, ...rest]); return { signer, dispose: () => undefined } }
    const sign = createSignHandler({ approvals, rpc: async () => { throw new Error('no rpc needed') }, signerFor: (address, network) => signerFor(address, network) })
    const asked = sign({ origin: SITE, network: ETH, method: 'personal_sign', params: ['0x68656c6c6f', A], accounts: [A] })
    await flush()
    approvals.resolve(window.opened[0]!.id, null)
    expect(await asked).toBe('0xmessage')
    expect(seen).toEqual([[A, 'eip155:1']])

    const told = createSignHandler({ approvals, rpc: async () => { throw new Error('no rpc needed') }, signerFor })
    const again = told({ origin: SITE, network: ETH, method: 'personal_sign', params: ['0x68656c6c6f', A], accounts: [A] })
    await flush()
    approvals.resolve(window.opened[1]!.id, null)
    expect(await again).toBe('0xmessage')
    expect(seen[1]).toEqual([A, 'eip155:1', { origin: SITE, request: expect.objectContaining({ kind: 'sign-message', account: A, raw: '0x68656c6c6f' }) }])
  })
})
