# BetterDiscordPlugins

A pnpm monorepo of BetterDiscord plugins written in TypeScript and bundled with Oxc (`tsdown` / Rolldown), linted with `oxlint`, formatted with `oxfmt`, and versioned with [Changesets](https://changesets.dev/).

## Packages

| Package                                                   | Plugin Bundle                                             | Description                                                                                                                                                                            |
| --------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@indexyz/bd-auto-translate`](./packages/auto-translate) | `packages/auto-translate/dist/LLMAutoTranslate.plugin.js` | LLM-powered automatic message translation supporting OpenAI Chat, OpenAI Responses, and Anthropic APIs, multiple providers, custom prompts, multi-segment batching, and local caching. |

## Layout

- The repository root is a private pnpm workspace holding shared linting (`oxlint`), formatting (`oxfmt`), and release management (`@changesets/cli`).
- Each plugin lives under `packages/<name>/` (e.g., `packages/auto-translate/`) with its own `package.json`, `tsconfig.json`, `tsdown.config.ts`, `vitest.config.ts`, `src/`, `test/`, `README.md`, and `CHANGELOG.md`.

## Development

```bash
pnpm install

# Whole monorepo checks
pnpm run format
pnpm run lint
pnpm run typecheck
pnpm run build
pnpm run test
pnpm run check

# Single package
pnpm --filter @indexyz/bd-auto-translate build
pnpm --filter @indexyz/bd-auto-translate test
pnpm --filter @indexyz/bd-auto-translate check
```

## Releases (Changesets + GitHub Releases)

Each package is versioned independently with Changesets and published to **GitHub Releases** as `<package>@<version>` (e.g., `@indexyz/bd-auto-translate@0.1.0`) with its built `*.plugin.js` bundle and `SHA256SUMS.txt` attached:

```bash
pnpm run change              # Create a changeset in .changeset/
pnpm run change:status       # View pending release intents
pnpm run release:version     # Bump versions and update CHANGELOG.md
pnpm run release:github:dry  # Preview GitHub Releases and assets locally
pnpm run release:github      # Publish to GitHub Releases via gh CLI
```

In GitHub Actions (`.github/workflows/release.yml`), merging changesets to `main` opens a **Version Packages** PR automatically; merging that PR builds all bundles and publishes any new package versions to GitHub Releases.

## License

MIT
