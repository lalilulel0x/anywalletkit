# Contributing

Thanks for your interest in Any Wallet Kit.

## Modules: by application for now

Module contributions will open to everyone later. While the SDK is pre-1.0 they come in by application:

1. **Apply** with the [Module proposal](https://github.com/ultratestbro/anywalletkit/issues/new?template=module-proposal.yml) form: the protocol, the chains, its official API and contracts, and who will maintain the module.
2. **Once accepted**, build the module in your own repository and npm scope ([Build your own module](https://docs.anywallet.tech/build-with-ai/own-module/)), on the protocol's official API and contracts, and run `@anywalletkit/conformance` against it.
3. **Publish it** to npm from your repository's CI with provenance, and swap a small amount through it once on mainnet.
4. **Open one pull request** that adds it to `registry/external.json` (and the `registry/modules.json` that `pnpm registry` writes). Link the conformance run, the npm package and the transaction.
5. We review it, merge it, and the module is listed as Community.

**Core modules by invitation.** Some modules belong in this repository: a venue or protocol the SDK's own apps should route through. When we agree on that in your proposal, steps 2–4 change: you build the module in a fork of this repository as `packages/protocol-<type>-<name>`, following the technical brief we post in your proposal, and open a pull request here; you are named its maintainer in `module.json`. We review it, check it live, run a small funded swap on mainnet, publish it under `@anywalletkit` and maintain it with you.

Other pull requests from outside the core team are closed automatically, with a pointer back here; an accepted applicant's pull requests stay open.

## Sign-off (DCO)

Every commit in a pull request carries a sign-off: commit with `git commit -s`, which adds `Signed-off-by: Your Name <you@example.com>` with your commit email. By signing off you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org): you wrote the change or have the right to submit it under the repository's license (Apache-2.0). The `dco` check fails a pull request with an unsigned commit; `git rebase --signoff origin/main` fixes it.

## Issues: welcome

- **Bug reports.** Include the package and version, where it runs (Node version, React Native / Hermes, browser), the chain, and a minimal reproduction. Never paste a seed phrase or a private key, not even a "test" one that holds funds.
- **Requests.** A chain, a protocol module or an API you are missing. Say what you would build with it.
- **Questions.** Check [docs.anywallet.tech](https://docs.anywallet.tech) first.

## Security

Vulnerabilities go through private reporting, never a public issue: see [SECURITY.md](SECURITY.md).

## Working on a fork

```sh
pnpm install && pnpm build
pnpm test            # Node: every suite
pnpm lint            # unawaited promises, Number() on bigints
pnpm test:hermes     # the Hermes VM React Native ships
pnpm pack:check      # every package packs as it will publish
pnpm changeset       # one per user-visible change
```

A change is not green until Node and Hermes both are.
