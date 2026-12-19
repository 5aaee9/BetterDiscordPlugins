import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildReleaseNotes,
  discoverPluginPackages,
  formatSha256Sums,
  resolveRepoRoot,
} from "./lib.ts";

function runCommand(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function releaseExistsOnGitHub(tag: string, cwd: string): boolean {
  try {
    runCommand("gh", ["release", "view", tag, "--json", "tagName"], cwd);
    return true;
  } catch {
    return false;
  }
}

function getHeadSha(cwd: string): string {
  return runCommand("git", ["rev-parse", "HEAD"], cwd);
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has("--dry-run");
  const repoRoot = resolveRepoRoot(import.meta.dirname);

  const packages = await discoverPluginPackages(repoRoot);
  if (packages.length === 0) {
    console.log("No publishable packages found under packages/.");
    return;
  }

  const tempDir = await mkdtemp(join(tmpdir(), "bd-gh-release-"));
  let publishedCount = 0;

  try {
    const targetSha = dryRun ? "HEAD" : getHeadSha(repoRoot);

    for (const pkg of packages) {
      if (pkg.pluginFiles.length === 0) {
        throw new Error(
          `Package ${pkg.name} has no built *.plugin.js files in ${join(pkg.dirPath, "dist")}. Run "pnpm run build" first.`,
        );
      }

      if (!dryRun && releaseExistsOnGitHub(pkg.tag, repoRoot)) {
        console.log(`Skipping ${pkg.tag} (GitHub Release already exists).`);
        continue;
      }

      const notes = await buildReleaseNotes(pkg);
      const checksums = await formatSha256Sums(pkg.pluginFiles);
      const notesPath = join(tempDir, `${pkg.dirName}-notes.md`);
      const checksumsPath = join(tempDir, "SHA256SUMS.txt");

      await writeFile(notesPath, notes, "utf8");
      await writeFile(checksumsPath, checksums, "utf8");

      const assets = [...pkg.pluginFiles, checksumsPath];

      if (dryRun) {
        console.log(`[dry-run] Would create GitHub Release: ${pkg.tag}`);
        console.log(`  Assets: ${assets.join(", ")}`);
        console.log(`  Checksums:\n${checksums.trimEnd()}`);
        publishedCount++;
        continue;
      }

      console.log(`Publishing GitHub Release ${pkg.tag}...`);
      const ghArgs = [
        "release",
        "create",
        pkg.tag,
        ...assets,
        "--title",
        pkg.tag,
        "--notes-file",
        notesPath,
        "--target",
        targetSha,
      ];
      const releaseUrl = runCommand("gh", ghArgs, repoRoot);
      console.log(`Published ${pkg.tag}: ${releaseUrl}`);
      publishedCount++;
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }

  console.log(
    dryRun
      ? `[dry-run] Planned ${publishedCount} GitHub Release(s).`
      : `Completed GitHub Release publishing (${publishedCount} created).`,
  );
}

await main();
