import { version } from "../../package.json";
import { join } from "node:path";
import { existsSync, copyFileSync, unlinkSync, mkdirSync, createReadStream, statSync, chmodSync } from "node:fs";
import { compareVersions } from "../core/updater.js";
import { createHash } from "node:crypto";
import { qoreDir } from "../core/paths.js";

const REPO = "Kodjaoglanian/qore";
function vaultFile(): string { return join(qoreDir(), "vault.enc"); }
function metaFile(): string { return join(qoreDir(), "vault.meta.json"); }
function guardDir(): string { return join(qoreDir(), ".update-guard"); }
const PURPLE = "\x1b[38;2;163;112;247m";
const GREEN = "\x1b[38;2;72;187;120m";
const RED = "\x1b[38;2;220;53;69m";
const YELLOW = "\x1b[38;2;255;193;7m";
const CYAN = "\x1b[38;2;32;201;151m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";
const BULLET = `${PURPLE}\u25c6${RESET}`;
const ARROW = `${PURPLE}\u25b8${RESET}`;
const CHECK = `${GREEN}\u2713${RESET}`;
const CROSS = `${RED}\u2717${RESET}`;
const SPINNER = ["\u280b", "\u2819", "\u2839", "\u2838", "\u283c", "\u2834", "\u2826", "\u2827", "\u2807", "\u280f"];

interface ReleaseInfo {
  tagName: string;
  name: string;
  body: string;
  publishedAt: string;
  assets: { name: string; browserDownloadUrl: string; size: number }[];
}

function detectAsset(): string {
  const platform = process.platform;
  const arch = process.arch;

  let os: string;
  let cpu: string;

  switch (platform) {
    case "linux": os = "linux"; break;
    case "darwin": os = "darwin"; break;
    case "win32": os = "windows"; break;
    default: throw new Error(`Unsupported platform: ${platform}`);
  }

  switch (arch) {
    case "x64": cpu = "x64"; break;
    case "arm64": cpu = "arm64"; break;
    case "ia32": cpu = "x64"; break;
    default: throw new Error(`Unsupported architecture: ${arch}`);
  }

  const ext = os === "windows" ? ".exe" : "";
  return `qore-${os}-${cpu}${ext}`;
}

async function fetchLatestRelease(): Promise<ReleaseInfo> {
  const resp = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { "User-Agent": "qore-updater" },
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch latest release: ${resp.status}`);
  }
  const data = await resp.json() as any;
  return {
    tagName: data.tag_name,
    name: data.name || data.tag_name,
    body: data.body || "",
    publishedAt: data.published_at || "",
    assets: (data.assets as any[]).map((a) => ({
      name: a.name,
      browserDownloadUrl: a.browser_download_url,
      size: a.size || 0,
    })),
  };
}


function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function pad(str: string, len: number): string {
  const stripped = str.replace(/\x1b\[[0-9;]*m/g, "");
  const padLen = Math.max(0, len - stripped.length);
  return str + " ".repeat(padLen);
}

function printBanner(): void {
  const w = 52;
  const top = `\u250c${"\u2500".repeat(w)}\u2510`;
  const bot = `\u2514${"\u2500".repeat(w)}\u2518`;
  const mid = (label: string) => `\u2502${pad(` ${label}`, w)}\u2502`;
  console.log("");
  console.log(`  ${PURPLE}${top}${RESET}`);
  console.log(`  ${PURPLE}${mid(`${BOLD}Qore Update Manager${RESET}`)}${PURPLE}${RESET}`);
  console.log(`  ${PURPLE}${mid(`v${version} \u2192 checking...`)}${PURPLE}${RESET}`);
  console.log(`  ${PURPLE}${bot}${RESET}`);
  console.log("");
}

function printSection(title: string): void {
  console.log(`  ${ARROW} ${BOLD}${title}${RESET}`);
  console.log(`  ${DIM}${"\u2500".repeat(48)}${RESET}`);
}

function printInfo(label: string, value: string): void {
  console.log(`    ${DIM}${pad(label, 16)}${RESET} ${value}`);
}

function printOk(msg: string): void {
  console.log(`  ${CHECK} ${GREEN}${msg}${RESET}`);
}

function printErr(msg: string): void {
  console.log(`  ${CROSS} ${RED}${msg}${RESET}`);
}

function printWarn(msg: string): void {
  console.log(`  ${ARROW} ${YELLOW}${msg}${RESET}`);
}

function printChangelog(body: string, maxLines: number = 15): void {
  const lines = body.split("\n").filter(l => l.trim());
  const shown = lines.slice(0, maxLines);
  console.log("");
  printSection("Release Notes");
  for (const line of shown) {
    const cleaned = line.replace(/^#+\s*/, "").replace(/^\s*[-*]\s*/, `  ${BULLET} `);
    if (cleaned.trim()) {
      console.log(`  ${DIM}${cleaned.slice(0, 80)}${RESET}`);
    }
  }
  if (lines.length > maxLines) {
    console.log(`  ${DIM}... and ${lines.length - maxLines} more${RESET}`);
  }
}

async function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

async function withSpinner<T>(label: string, fn: () => Promise<T>): Promise<T> {
  let i = 0;
  const interval = setInterval(() => {
    process.stdout.write(`\r    ${PURPLE}${SPINNER[i % SPINNER.length]}${RESET} ${label}...   `);
    i++;
  }, 80);
  try {
    const result = await fn();
    clearInterval(interval);
    process.stdout.write(`\r${" ".repeat(60)}\r`);
    return result;
  } catch (err) {
    clearInterval(interval);
    process.stdout.write(`\r${" ".repeat(60)}\r`);
    throw err;
  }
}

async function downloadFile(url: string, dest: string, onProgress?: (pct: number, downloaded: number, total: number) => void): Promise<void> {
  const resp = await fetch(url, {
    headers: { "User-Agent": "qore-updater" },
  });
  if (!resp.ok) {
    throw new Error(`Download failed: ${resp.status}`);
  }
  const total = Number(resp.headers.get("content-length") || 0);
  const reader = resp.body?.getReader();
  if (!reader) {
    const buf = new Uint8Array(await resp.arrayBuffer());
    const fs = await import("fs");
    fs.writeFileSync(dest, buf);
    if (process.platform !== "win32") fs.chmodSync(dest, 0o755);
    return;
  }
  const chunks: Uint8Array[] = [];
  let downloaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      downloaded += value.length;
      if (onProgress && total > 0) {
        onProgress(Math.round((downloaded / total) * 100), downloaded, total);
      }
    }
  }
  const fs = await import("fs");
  const buf = new Uint8Array(downloaded);
  let offset = 0;
  for (const chunk of chunks) {
    buf.set(chunk, offset);
    offset += chunk.length;
  }
  fs.writeFileSync(dest, buf);
  if (process.platform !== "win32") {
    fs.chmodSync(dest, 0o755);
  }
}

export async function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export function checksumForAsset(sha256sums: string, assetName: string): string | null {
  for (const line of sha256sums.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(trimmed);
    if (!match) continue;
    if (match[2] === assetName) return match[1].toLowerCase();
  }
  return null;
}

export async function verifyFileChecksum(filePath: string, sha256sums: string, assetName: string): Promise<string> {
  const expected = checksumForAsset(sha256sums, assetName);
  if (!expected) {
    throw new Error(`SHA256SUMS entry missing for ${assetName}`);
  }
  const actual = await sha256File(filePath);
  if (actual !== expected) {
    throw new Error(`SHA256 checksum mismatch for ${assetName}: expected ${expected}, got ${actual}`);
  }
  return actual;
}

export async function verifyBinaryVersion(binaryPath: string, expectedVersion: string, timeoutMs = 8000): Promise<void> {
  const expectedTag = expectedVersion.startsWith("v") ? expectedVersion : `v${expectedVersion}`;
  const proc = Bun.spawn([binaryPath, "--version"], { stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try { proc.kill(); } catch {}
  }, timeoutMs);

  try {
    const [stdout, , exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) {
      throw new Error(`Version check timed out for ${binaryPath}`);
    }
    if (exitCode !== 0 || !stdout.includes(expectedTag)) {
      throw new Error(`Version check failed for ${binaryPath}: expected ${expectedTag}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Installs a downloaded update only after validating its release checksum.
 * The previous binary remains as .bak until the installed binary proves it can
 * execute --version with the expected release version; validation failure rolls back.
 */
export async function installValidatedUpdate(opts: {
  candidatePath: string;
  destPath: string;
  assetName: string;
  sha256sums: string;
  expectedVersion: string;
}): Promise<{ sha256: string }> {
  const sha256 = await verifyFileChecksum(opts.candidatePath, opts.sha256sums, opts.assetName);
  const backup = `${opts.destPath}.bak`;
  let hadBackup = false;
  let candidateInstalled = false;

  try {
    if (existsSync(opts.destPath)) {
      try { unlinkSync(backup); } catch {}
      const fs = await import("fs");
      fs.renameSync(opts.destPath, backup);
      hadBackup = true;
    }

    const fs = await import("fs");
    fs.renameSync(opts.candidatePath, opts.destPath);
    candidateInstalled = true;
    if (process.platform !== "win32") chmodSync(opts.destPath, 0o755);

    const stat = statSync(opts.destPath);
    if (stat.size <= 0) throw new Error("Installed binary is empty");
    await verifyBinaryVersion(opts.destPath, opts.expectedVersion);

    if (existsSync(backup)) unlinkSync(backup);
    return { sha256 };
  } catch (err) {
    try { if (candidateInstalled && existsSync(opts.destPath)) unlinkSync(opts.destPath); } catch {}
    if (hadBackup && existsSync(backup)) {
      const fs = await import("fs");
      fs.renameSync(backup, opts.destPath);
      if (process.platform !== "win32") chmodSync(opts.destPath, 0o755);
    }
    throw err;
  }
}

async function downloadText(url: string): Promise<string> {
  const resp = await fetch(url, { headers: { "User-Agent": "qore-updater" } });
  if (!resp.ok) throw new Error(`Download failed: ${resp.status}`);
  return resp.text();
}

export async function doUpdate(): Promise<void> {
  const currentVersion = `v${version}`;
  printBanner();

  // Phase 1: Check
  printSection("Checking for Updates");
  printInfo("Current", `${BOLD}${currentVersion}${RESET}`);
  printInfo("Repository", `${DIM}github.com/${REPO}${RESET}`);

  let release: ReleaseInfo;
  try {
    release = await withSpinner("Fetching latest release from GitHub", () => fetchLatestRelease());
  } catch (err) {
    printErr(`Failed to fetch release info: ${(err as Error).message}`);
    console.log("");
    process.exit(1);
  }

  const latest = release.tagName;
  printInfo("Latest", `${BOLD}${GREEN}${latest}${RESET}`);

  if (release.publishedAt) {
    const date = new Date(release.publishedAt).toLocaleDateString();
    printInfo("Published", `${DIM}${date}${RESET}`);
  }

  if (compareVersions(latest, currentVersion) <= 0) {
    console.log("");
    printOk(`You are already on the latest version (${latest}).`);
    console.log("");
    return;
  }

  // Show what's new
  if (release.body) {
    printChangelog(release.body);
  }

  // Phase 1.5: Vault guard — back up vault files before touching anything
  const vf = vaultFile();
  const mf = metaFile();
  const gd = guardDir();
  const vaultExists = existsSync(vf) && existsSync(mf);
  if (vaultExists) {
    try {
      if (!existsSync(gd)) mkdirSync(gd, { recursive: true });
      copyFileSync(vf, join(gd, "vault.enc"));
      copyFileSync(mf, join(gd, "vault.meta.json"));
    } catch {}
  }

  // Phase 2: Prepare
  console.log("");
  printSection("Preparing Update");

  const assetName = detectAsset();
  const asset = release.assets.find((a) => a.name === assetName);
  if (!asset) {
    printErr(`No binary found for ${assetName}`);
    printWarn(`Available: ${release.assets.map((a) => a.name).join(", ")}`);
    console.log("");
    process.exit(1);
  }

  const fs = await import("fs");
  const path = await import("path");
  const execPath = process.execPath;
  const dir = path.dirname(execPath);
  const binaryName = process.platform === "win32" ? "qore.exe" : "qore";
  const dest = path.join(dir, binaryName);
  const backup = `${dest}.bak`;
  const tmpDest = `${dest}.new`;

  const sumsAsset = release.assets.find((a) => a.name === "SHA256SUMS");
  if (!sumsAsset) {
    printErr("Release does not contain SHA256SUMS; refusing to update without checksum verification");
    console.log("");
    process.exit(1);
  }

  printInfo("Platform", `${BOLD}${assetName}${RESET}`);
  printInfo("Size", `${formatBytes(asset.size)}`);
  printInfo("Install path", `${DIM}${dest}${RESET}`);
  printInfo("Backup", `${DIM}${backup}${RESET}`);

  // Phase 3: Download
  console.log("");
  printSection("Downloading");
  let lastPct = -1;
  try {
    await downloadFile(asset.browserDownloadUrl, tmpDest, (pct, downloaded, total) => {
      if (pct !== lastPct && pct % 5 === 0) {
        lastPct = pct;
        const barLen = 30;
        const filled = Math.round((pct / 100) * barLen);
        const bar = `${GREEN}${"\u2588".repeat(filled)}${RESET}${DIM}${"\u2591".repeat(barLen - filled)}${RESET}`;
        process.stdout.write(`\r    ${bar} ${BOLD}${pct}%${RESET} ${DIM}(${formatBytes(downloaded)}/${formatBytes(total)})${RESET}   `);
      }
    });
    const barLen = 30;
    const bar = `${GREEN}${"\u2588".repeat(barLen)}${RESET}`;
    process.stdout.write(`\r    ${bar} ${BOLD}100%${RESET} ${DIM}(${formatBytes(asset.size)})${RESET}   \n`);
    printOk("Download complete");
  } catch (err) {
    process.stdout.write("\n");
    printErr(`Download failed: ${(err as Error).message}`);
    try { fs.unlinkSync(tmpDest); } catch {}
    console.log("");
    process.exit(1);
  }

  // Phase 4: Verify and install
  console.log("");
  printSection("Verifying");
  let sha256sums = "";
  try {
    sha256sums = await withSpinner("Downloading SHA256SUMS", () => downloadText(sumsAsset.browserDownloadUrl));
    printOk("Checksum manifest downloaded");
  } catch (err) {
    printErr(`Failed to download SHA256SUMS: ${(err as Error).message}`);
    try { fs.unlinkSync(tmpDest); } catch {}
    console.log("");
    process.exit(1);
  }

  console.log("");
  printSection("Installing");
  try {
    const result = await installValidatedUpdate({
      candidatePath: tmpDest,
      destPath: dest,
      assetName,
      sha256sums,
      expectedVersion: latest,
    });
    printInfo("SHA-256", `${GREEN}${result.sha256.slice(0, 16)}…${RESET}`);
    printInfo("Version check", `${GREEN}${latest}${RESET}`);
    printOk(`Verified: ${formatBytes(asset.size)} installed`);
  } catch (err) {
    printErr(`Installation failed: ${(err as Error).message}`);
    if (fs.existsSync(dest)) {
      printWarn("Previous version restored or left untouched");
    }
    try { fs.unlinkSync(tmpDest); } catch {}
    console.log("");
    process.exit(1);
  }

  // Phase 4.5: Vault guard — verify vault still exists, restore if missing
  if (vaultExists) {
    const vaultStillExists = existsSync(vaultFile()) && existsSync(metaFile());
    if (!vaultStillExists) {
      printWarn("Vault files missing after update — restoring from guard");
      try {
        const dir = qoreDir();
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        copyFileSync(join(guardDir(), "vault.enc"), vaultFile());
        copyFileSync(join(guardDir(), "vault.meta.json"), metaFile());
        printOk("Vault restored successfully");
      } catch (restoreErr) {
        printErr(`Failed to restore vault: ${(restoreErr as Error).message}`);
        printWarn(`Manual recovery: copy files from ${guardDir()} to ${qoreDir()}`);
      }
    }
    // Clean up guard
    try {
      unlinkSync(join(guardDir(), "vault.enc"));
      unlinkSync(join(guardDir(), "vault.meta.json"));
    } catch {}
  }

  // Phase 5: Done
  console.log("");
  const w = 52;
  const top = `\u250c${"\u2500".repeat(w)}\u2510`;
  const bot = `\u2514${"\u2500".repeat(w)}\u2518`;
  const mid = (label: string) => `\u2502${pad(` ${label}`, w)}\u2502`;
  console.log(`  ${GREEN}${top}${RESET}`);
  console.log(`  ${GREEN}${mid(`${CHECK} Update complete: ${currentVersion} \u2192 ${latest}`)}${GREEN}${RESET}`);
  console.log(`  ${GREEN}${mid(`${DIM}Run ${BOLD}qore${RESET}${DIM} to start the updated version`)}${GREEN}${RESET}`);
  console.log(`  ${GREEN}${mid(`${DIM}Your vault and connections are preserved`)}${GREEN}${RESET}`);
  console.log(`  ${GREEN}${bot}${RESET}`);
  console.log("");
}

function showVersion(): void {
  console.log(`  ${PURPLE}${BOLD}Qore${RESET} v${version}`);
}

function showHelp(): void {
  console.log(`
  ${PURPLE}${BOLD}Qore${RESET} - Infrastructure Orchestrator ${DIM}v${version}${RESET}

  ${BOLD}Usage:${RESET}
    ${BULLET}  qore              ${DIM}Start the TUI${RESET}
    ${BULLET}  qore daemon       ${DIM}Run the vault/MCP daemon in the foreground${RESET}
    ${BULLET}  qore daemon install [--print]  ${DIM}Install or print the systemd user unit${RESET}
    ${BULLET}  qore daemon uninstall  ${DIM}Remove the systemd user unit${RESET}
    ${BULLET}  qore unlock       ${DIM}Unlock the daemon vault for this session${RESET}
    ${BULLET}  qore lock         ${DIM}Lock the daemon vault${RESET}
    ${BULLET}  qore status       ${DIM}Show daemon and vault status${RESET}
    ${BULLET}  qore mcp          ${DIM}Start the MCP server (stdio transport)${RESET}
    ${BULLET}  qore update       ${DIM}Check and download the latest version${RESET}
    ${BULLET}  qore version      ${DIM}Show current version${RESET}
    ${BULLET}  qore help         ${DIM}Show this help message${RESET}
`);
}

export function handleCliArgs(args: string[]): Promise<void> | null {
  if (args.length === 0) return null;

  const cmd = args[0].toLowerCase();

  switch (cmd) {
    case "mcp":
      if (args[1] === "--help" || args[1] === "-h") {
        console.log(`
  Qore MCP Server v${version}

  Usage:
    qore mcp              Start the MCP server (stdio transport)
    qore mcp --help       Show this help message

  The MCP server exposes qore's infrastructure tools to AI models.
  Requires qore daemon (or an unlocked standalone TUI bridge);
  all tool execution is brokered and fails while the vault is locked.

  Environment:
    QORE_SOCKET_PATH      Override daemon socket path (default: $XDG_RUNTIME_DIR/qore/qore.sock)
    QORE_LOG_LEVEL        Log level: debug|info|warn|error (default: info)

  See: docs/mcp.md for configuration examples.
`);
        return Promise.resolve();
      }
      return import("../mcp/index.js").then(m => m.runMcpServer());
    case "daemon":
      return import("./daemon.js").then(m => m.handleDaemonCli(args.slice(1)));
    case "unlock":
      return import("./daemon.js").then(m => m.handleUnlockCli());
    case "lock":
      return import("./daemon.js").then(m => m.handleLockCli());
    case "status":
      return import("./daemon.js").then(m => m.handleStatusCli());
    case "update":
      return doUpdate();
    case "version":
    case "--version":
    case "-v":
      showVersion();
      return Promise.resolve();
    case "help":
    case "--help":
    case "-h":
      showHelp();
      return Promise.resolve();
    default:
      console.error(`Unknown command: ${cmd}`);
      console.log("Run 'qore help' for usage.");
      process.exit(1);
  }
}
