import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  buildReleaseNotes,
  discoverPluginPackages,
  extractChangelogSection,
  formatSha256Sums,
} from "../lib.ts";

describe("GitHub release helpers", () => {
  it("extracts the exact version section from CHANGELOG.md", () => {
    const changelog = [
      "# @indexyz/bd-auto-translate",
      "",
      "## 0.2.0",
      "",
      "### Minor Changes",
      "",
      "- Added Anthropic prompt caching option.",
      "",
      "## 0.1.0",
      "",
      "- Initial release.",
    ].join("\n");

    assert.equal(
      extractChangelogSection(changelog, "0.2.0"),
      "### Minor Changes\n\n- Added Anthropic prompt caching option.",
    );
    assert.equal(extractChangelogSection(changelog, "0.1.0"), "- Initial release.");
    assert.equal(extractChangelogSection(changelog, "9.9.9"), "");
  });

  it("discovers non-private packages, finds built .plugin.js assets, builds notes and SHA256SUMS", async () => {
    const root = await mkdtemp(join(tmpdir(), "bd-release-test-"));
    try {
      const pkgDir = join(root, "packages", "demo-plugin");
      const distDir = join(pkgDir, "dist");
      await mkdir(distDir, { recursive: true });
      await writeFile(
        join(pkgDir, "package.json"),
        JSON.stringify({ name: "@indexyz/bd-demo", version: "1.2.3" }),
      );
      await writeFile(
        join(pkgDir, "CHANGELOG.md"),
        "# @indexyz/bd-demo\n\n## 1.2.3\n\n- Improved batching.\n",
      );
      const pluginPath = join(distDir, "DemoPlugin.plugin.js");
      await writeFile(pluginPath, "/** @name DemoPlugin */\nmodule.exports = class {};\n");

      // Private package should be skipped.
      const privDir = join(root, "packages", "internal-helper");
      await mkdir(privDir, { recursive: true });
      await writeFile(
        join(privDir, "package.json"),
        JSON.stringify({ name: "@indexyz/internal", version: "0.0.1", private: true }),
      );

      const discovered = await discoverPluginPackages(root);
      assert.equal(discovered.length, 1);
      assert.equal(discovered[0]!.tag, "@indexyz/bd-demo@1.2.3");
      assert.deepEqual(discovered[0]!.pluginFiles, [pluginPath]);

      const notes = await buildReleaseNotes(discovered[0]!);
      assert.match(notes, /Improved batching\./);
      assert.match(notes, /`DemoPlugin\.plugin\.js`/);

      const sums = await formatSha256Sums(discovered[0]!.pluginFiles);
      assert.match(sums, /^[0-9a-f]{64}  DemoPlugin\.plugin\.js\n$/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
