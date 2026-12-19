# Release intents

Each `.md` file in this directory (other than this README) is a release intent for
one package's next release.

```md
---
"@indexyz/bd-auto-translate": patch
---

User-facing summary of the change; it becomes the changelog entry.
```

## Commands

```bash
pnpm run change              # Record a new changeset interactively
pnpm run change:status       # Inspect pending changesets
pnpm run release:version     # Bump package versions and update CHANGELOG.md files
pnpm run release:github:dry  # Preview GitHub Releases and plugin assets locally
pnpm run release:github      # Publish unpublished package versions to GitHub Releases
```

When changesets are merged to `main`, `.github/workflows/release.yml` automatically
opens a version PR via Changesets. Merging that PR builds each plugin bundle and
publishes `<package>@<version>` GitHub Releases with `*.plugin.js` and `SHA256SUMS.txt`.
