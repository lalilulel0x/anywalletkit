// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightLlmsTxt from 'starlight-llms-txt';
import starlightTypeDoc from 'starlight-typedoc';
import starlightLinksValidator from 'starlight-links-validator';
import { readdirSync, readFileSync } from 'node:fs';

// Only packages published on npm get an API page: a private one ("private": true in its
// package.json) is still in development and cannot be installed.
const publicPackages = readdirSync(new URL('../../packages/', import.meta.url), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .filter((d) => {
    try {
      return !JSON.parse(readFileSync(new URL(`../../packages/${d.name}/package.json`, import.meta.url), 'utf8')).private;
    } catch {
      return false;
    }
  })
  .map((d) => `../../packages/${d.name}`);

// The sidebar's API group links each package's page, not every class and function: Starlight writes the whole
// sidebar into every page, and the full TypeDoc tree (~3,600 links on each of ~3,600 pages) made one docs build
// 3.4 GB (2026-11-30). A package's page lists its members; search finds every API page.
const apiSidebar = {
  label: 'API reference',
  collapsed: true,
  items: [
    { label: 'Overview', link: '/api/' },
    ...publicPackages
      .map((dir) => JSON.parse(readFileSync(new URL(`${dir}/package.json`, import.meta.url), 'utf8')).name)
      .sort()
      .map((name) => ({ label: name.replace(/^@anywalletkit\//, ''), link: `/api/${name.replace(/^@/, '')}/` })),
  ],
};

export default defineConfig({
  site: 'https://docs.anywallet.tech',
  // The Introduction is the home page; keep the old addresses working
  // (/api/readme/ was the API index until the package pages moved to /api/<scope>/<pkg>/).
  redirects: { '/getting-started/introduction/': '/', '/api/readme/': '/api/' },
  integrations: [
    starlight({
      title: 'Any Wallet Kit',
      description:
        'Developer docs for Any Wallet Kit — the open multichain wallet SDK: one seed, every chain, a pluggable signer, protocol modules for swaps, bridges, staking and lending.',
      favicon: '/favicon.svg',
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/ultratestbro/anywalletkit' },
        { icon: 'x.com', label: 'X', href: 'https://x.com/anywalletkit' },
        { icon: 'telegram', label: 'Telegram', href: 'https://t.me/anywalletkit' },
      ],
      head: [
        { tag: 'meta', attrs: { name: 'theme-color', content: '#06070A' } },
        // Vercel Web Analytics: the script Vercel serves on the deployment itself (no package).
        { tag: 'script', attrs: { defer: true, src: '/_vercel/insights/script.js' } },
        // Link previews (Telegram, X, Slack): the landing's card; Starlight already sets og:title / og:description per page.
        { tag: 'meta', attrs: { property: 'og:image', content: 'https://docs.anywallet.tech/og.jpg' } },
        { tag: 'meta', attrs: { property: 'og:image:width', content: '1200' } },
        { tag: 'meta', attrs: { property: 'og:image:height', content: '630' } },
        { tag: 'meta', attrs: { property: 'og:image:alt', content: 'Any Wallet Kit: the awk capsule surrounded by the chain and module logos' } },
        { tag: 'meta', attrs: { name: 'twitter:image', content: 'https://docs.anywallet.tech/og.jpg' } },
        { tag: 'link', attrs: { rel: 'preconnect', href: 'https://fonts.googleapis.com' } },
        { tag: 'link', attrs: { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: true } },
        {
          tag: 'link',
          attrs: {
            rel: 'stylesheet',
            href: 'https://fonts.googleapis.com/css2?family=Syne:wght@600;700;800&family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap',
          },
        },
      ],
      // /llms.txt, /llms-full.txt and /llms-small.txt: the docs as plain Markdown for AI agents.
      plugins: [
        // Fails the build (locally and on Vercel) on any internal link or anchor that
        // points nowhere, generated API pages included.
        starlightLinksValidator(),
        // API reference: TypeDoc over every package's public entry point, written to
        // src/content/docs/api at build time (generated, not committed).
        starlightTypeDoc({
          entryPoints: publicPackages,
          output: 'api',
          sidebar: { label: 'API reference', collapsed: true },
          typeDoc: {
            entryPointStrategy: 'packages',
            // starlight-typedoc deletes every */README.md it finds (readme: 'none'), and
            // that is the file name typedoc-plugin-markdown gives each package's page in
            // packages mode: all 47 package pages were gone and /api/readme/ linked to 404s.
            entryFileName: 'index.md',
            name: 'API reference',
            packageOptions: {
              entryPoints: ['src/index.ts'],
              excludePrivate: true,
              excludeInternal: true,
              excludeExternals: true,
            },
            excludePrivate: true,
            excludeInternal: true,
            excludeExternals: true,
            validation: { notExported: false, invalidLink: false },
            logLevel: 'Error',
          },
        }),
        starlightLlmsTxt({
          projectName: 'Any Wallet Kit',
          description:
            'Open multichain wallet SDK in TypeScript: one seed for EVM, Solana, TON, Tron, Bitcoin, NEAR and Zcash accounts, a pluggable signer, safety policies, and protocol modules for swaps, bridges, staking and lending. Packages are published on npm under the @anywalletkit scope, with provenance. Source: https://github.com/ultratestbro/anywalletkit.',
          // llms-small.txt is the guides only; llms-full.txt has the guides first and
          // the API reference after them; llms-api-reference.txt is the API alone.
          exclude: ['api/**'],
          demote: ['api/**'],
          customSets: [
            { label: 'API reference', paths: ['api/**'], description: 'every exported class, function and type of the @anywalletkit packages, generated from the source' },
          ],
        }),
      ],
      customCss: ['./src/styles/awk.css'],
      components: {
        SiteTitle: './src/components/SiteTitle.astro',
        SocialIcons: './src/components/SocialIcons.astro',
        ThemeProvider: './src/components/ThemeProvider.astro',
        ThemeSelect: './src/components/ThemeSelect.astro',
      },
      expressiveCode: {
        themes: ['github-dark-default', 'github-light-default'],
        styleOverrides: {
          borderRadius: '14px',
          borderColor: 'var(--hl)',
          codeFontFamily: 'var(--mono)',
          uiFontFamily: 'var(--geist)',
          frames: { shadowColor: 'transparent' },
        },
      },
      sidebar: [
        { label: 'Getting started', items: [{ label: 'Introduction', link: '/' }, { autogenerate: { directory: 'getting-started' } }] },
        { label: 'Build with AI', items: [{ autogenerate: { directory: 'build-with-ai' } }] },
        { label: 'Concepts', items: [{ autogenerate: { directory: 'concepts' } }] },
        { label: 'Build a wallet', items: [{ autogenerate: { directory: 'build-a-wallet' } }] },
        { label: 'Guides', items: [{ autogenerate: { directory: 'guides' } }] },
        apiSidebar,
      ],
    }),
  ],
});
