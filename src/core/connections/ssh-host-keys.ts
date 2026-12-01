import { existsSync, openSync, writeFileSync, closeSync, chmodSync, renameSync, readFileSync, unlinkSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { ensureQoreDir, qoreDir } from "../paths.js";

interface KnownHostsFile {
  version: 1;
  hosts: Record<string, string>;
}

export interface HostKeyVerification {
  accepted: boolean;
  fingerprint: string;
  firstUse: boolean;
  error?: string;
}

export function sshKnownHostsPath(): string {
  return join(qoreDir(), "known_hosts");
}

export function sshHostFingerprint(key: Buffer): string {
  return `SHA256:${createHash("sha256").update(key).digest("base64")}`;
}

export function sshHostKeyId(host: string, port: number): string {
  return `${host.trim().toLowerCase()}:${port}`;
}

function emptyKnownHosts(): KnownHostsFile {
  return { version: 1, hosts: {} };
}

function readKnownHosts(path = sshKnownHostsPath()): KnownHostsFile {
  try {
    if (!existsSync(path)) return emptyKnownHosts();
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<KnownHostsFile>;
    if (parsed.version !== 1 || typeof parsed.hosts !== "object" || !parsed.hosts) {
      return emptyKnownHosts();
    }
    return { version: 1, hosts: { ...parsed.hosts } };
  } catch {
    return emptyKnownHosts();
  }
}

function writeKnownHosts(data: KnownHostsFile, path = sshKnownHostsPath()): void {
  if (path === sshKnownHostsPath()) {
    ensureQoreDir();
  } else {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  }
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(data, null, 2) + "\n", "utf8");
  } finally {
    closeSync(fd);
  }
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  chmodSync(path, 0o600);
}

function openSshHostPatterns(host: string, port: number): string[] {
  const normalized = host.trim().toLowerCase();
  return port === 22 ? [normalized] : [`[${normalized}]:${port}`];
}

/**
 * Best-effort support for un-hashed entries in the user's OpenSSH known_hosts.
 * Hashed entries (|1|...) cannot be enumerated and are intentionally ignored.
 */
export function findOpenSshHostKey(host: string, port: number, knownHostsPath = join(homedir(), ".ssh", "known_hosts")): Buffer | null {
  try {
    if (!existsSync(knownHostsPath)) return null;
    const wanted = openSshHostPatterns(host, port);
    for (const line of readFileSync(knownHostsPath, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("@")) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 3 || parts[0].startsWith("|1|")) continue;
      const names = parts[0].split(",").map((v) => v.trim().toLowerCase());
      if (!wanted.some((name) => names.includes(name))) continue;
      const key = Buffer.from(parts[2], "base64");
      return key.length > 0 ? key : null;
    }
  } catch {}
  return null;
}

/**
 * Trust-on-first-use verification. The first observed key is persisted in
 * QORE_HOME/known_hosts; later connections must present the same SHA-256
 * fingerprint. Use removeSshHostKey() to explicitly re-trust a rotated key.
 */
export function verifySshHostKey(host: string, port: number, key: Buffer, opts: { path?: string; useOpenSshKnownHosts?: boolean } = {}): HostKeyVerification {
  const path = opts.path ?? sshKnownHostsPath();
  const fingerprint = sshHostFingerprint(key);
  const id = sshHostKeyId(host, port);
  const data = readKnownHosts(path);
  const expected = data.hosts[id];

  if (expected) {
    if (expected === fingerprint) {
      return { accepted: true, fingerprint, firstUse: false };
    }
    return {
      accepted: false,
      fingerprint,
      firstUse: false,
      error: `host key mismatch for ${id}; expected ${expected}, got ${fingerprint}`,
    };
  }

  if (opts.useOpenSshKnownHosts !== false) {
    const openSshKey = findOpenSshHostKey(host, port);
    if (openSshKey) {
      const openSshFingerprint = sshHostFingerprint(openSshKey);
      if (!openSshKey.equals(key)) {
        return {
          accepted: false,
          fingerprint,
          firstUse: false,
          error: `host key mismatch for ${id}; expected ${openSshFingerprint}, got ${fingerprint}`,
        };
      }
    }
  }

  data.hosts[id] = fingerprint;
  writeKnownHosts(data, path);
  return { accepted: true, fingerprint, firstUse: true };
}

/** Removes a stored TOFU entry so the next connection can explicitly trust a rotated host key. */
export function removeSshHostKey(host: string, port: number, opts: { path?: string } = {}): boolean {
  const path = opts.path ?? sshKnownHostsPath();
  const data = readKnownHosts(path);
  const id = sshHostKeyId(host, port);
  if (!(id in data.hosts)) return false;
  delete data.hosts[id];
  writeKnownHosts(data, path);
  return true;
}

/** Test hook used to remove malformed temporary files without touching real user state. */
export function removeKnownHostsFile(path: string): void {
  try { unlinkSync(path); } catch {}
}
