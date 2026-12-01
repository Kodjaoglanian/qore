import { existsSync, mkdirSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

export function qoreDir(): string {
  return process.env.QORE_HOME ?? join(homedir(), ".qore");
}

export function ensureQoreDir(): string {
  const dir = qoreDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch {}
  return dir;
}

export function ensureParentDir(filePath: string): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function vaultSocketPath(): string {
  return process.env.QORE_SOCKET_PATH ?? join(qoreDir(), "qore.sock");
}

export function vaultTokenPath(): string {
  return join(qoreDir(), "qore.token");
}

export function runtimeDir(): string {
  const xdgRuntime = process.env.XDG_RUNTIME_DIR;
  if (xdgRuntime && xdgRuntime.trim()) {
    const dir = join(xdgRuntime, "qore");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { chmodSync(dir, 0o700); } catch {}
    return dir;
  }
  return ensureQoreDir();
}

export function daemonSocketPath(): string {
  return process.env.QORE_SOCKET_PATH ?? join(runtimeDir(), "qore.sock");
}

export function daemonTokenPath(): string {
  return join(runtimeDir(), "daemon.token");
}

export function daemonLockPath(): string {
  return join(runtimeDir(), "daemon.lock");
}
