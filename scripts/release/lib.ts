import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

export interface PluginPackageInfo {
  dirName: string;
  dirPath: string;
  name: string;
  version: string;
  tag: string;
  pluginFiles: string[];
  changelogPath: string;
}

export interface ReleasePlanItem {
  pkg: PluginPackageInfo;
  notes: string;
  assets: string[];
}

export async function discoverPluginPackages(repoRoot: string): Promise<PluginPackageInfo[]> {
  const packagesDir = join(repoRoot, "packages");
  const entries = await readdir(packagesDir, { withFileTypes: true });
  const results: PluginPackageInfo[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirPath = join(packagesDir, entry.name);
    const pkgJsonPath = join(dirPath, "package.json");
    let parsed: { name?: unknown; version?: unknown; private?: unknown };
    try {
      parsed = JSON.parse(await readFile(pkgJsonPath, "utf8")) as {
        name?: unknown;
        version?: unknown;
        private?: unknown;
      };
    } catch {
      continue;
    }

    if (parsed.private === true) continue;
    if (typeof parsed.name !== "string" || typeof parsed.version !== "string") {
      throw new Error(`Invalid name/version in ${pkgJsonPath}`);
    }

    const distDir = join(dirPath, "dist");
    let pluginFiles: string[] = [];
    try {
      const distEntries = await readdir(distDir, { withFileTypes: true });
      pluginFiles = distEntries
        .filter((f) => f.isFile() && f.name.endsWith(".plugin.js"))
        .map((f) => join(distDir, f.name))
        .sort((a, b) => a.localeCompare(b));
    } catch {
      pluginFiles = [];
    }

    results.push({
      dirName: entry.name,
      dirPath,
      name: parsed.name,
      version: parsed.version,
      tag: `${parsed.name}@${parsed.version}`,
      pluginFiles,
      changelogPath: join(dirPath, "CHANGELOG.md"),
    });
  }

  return results.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Extract the markdown body for a specific `## <version>` section in CHANGELOG.md.
 */
export function extractChangelogSection(changelogMarkdown: string, version: string): string {
  const lines = changelogMarkdown.split(/\r?\n/);
  const headingPrefix = `## ${version}`;
  let startIndex = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (trimmed === headingPrefix || trimmed.startsWith(`${headingPrefix} `)) {
      startIndex = i + 1;
      break;
    }
  }

  if (startIndex < 0) return "";

  const collected: string[] = [];
  for (let i = startIndex; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^##\s+/.test(line.trim())) break;
    collected.push(line);
  }

  return collected.join("\n").trim();
}

export async function formatSha256Sums(filePaths: readonly string[]): Promise<string> {
  const lines: string[] = [];
  for (const filePath of filePaths) {
    const data = await readFile(filePath);
    const digest = createHash("sha256").update(data).digest("hex");
    lines.push(`${digest}  ${basename(filePath)}`);
  }
  return `${lines.join("\n")}\n`;
}

export async function buildReleaseNotes(pkg: PluginPackageInfo): Promise<string> {
  let section = "";
  try {
    const raw = await readFile(pkg.changelogPath, "utf8");
    section = extractChangelogSection(raw, pkg.version);
  } catch {
    section = "";
  }

  const assetList = pkg.pluginFiles.map((f) => `- \`${basename(f)}\``).join("\n");
  const installBlock = [
    "### Installation",
    "",
    "Download the `.plugin.js` asset below and copy it into your BetterDiscord `plugins` folder:",
    "",
    assetList || "- (no `.plugin.js` assets found)",
  ].join("\n");

  if (!section) {
    return `Release \`${pkg.tag}\`.\n\n${installBlock}\n`;
  }

  return `${section}\n\n${installBlock}\n`;
}

export function resolveRepoRoot(fromDir: string): string {
  return resolve(fromDir, "../..");
}
