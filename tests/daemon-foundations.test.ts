import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, statSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { qoreDir, runtimeDir, daemonSocketPath, daemonTokenPath, daemonLockPath } from "../src/core/paths.js";
import { Vault } from "../src/core/vault/vault.js";

describe("daemon runtime paths", () => {
  let home = "";
  let xdg = "";
  let priorHome: string | undefined;
  let priorXdg: string | undefined;
  let priorSocket: string | undefined;

  beforeEach(() => {
    priorHome = process.env.QORE_HOME;
    priorXdg = process.env.XDG_RUNTIME_DIR;
    priorSocket = process.env.QORE_SOCKET_PATH;
    home = mkdtempSync(join(tmpdir(), "qore-home-paths-"));
    xdg = mkdtempSync(join(tmpdir(), "qore-xdg-paths-"));
    process.env.QORE_HOME = home;
    process.env.XDG_RUNTIME_DIR = xdg;
    delete process.env.QORE_SOCKET_PATH;
  });

  afterEach(() => {
    if (priorHome === undefined) delete process.env.QORE_HOME;
    else process.env.QORE_HOME = priorHome;
    if (priorXdg === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = priorXdg;
    if (priorSocket === undefined) delete process.env.QORE_SOCKET_PATH;
    else process.env.QORE_SOCKET_PATH = priorSocket;
    rmSync(home, { recursive: true, force: true });
    rmSync(xdg, { recursive: true, force: true });
  });

  it("uses XDG_RUNTIME_DIR/qore with owner-only permissions", () => {
    const dir = runtimeDir();
    expect(dir).toBe(join(xdg, "qore"));
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(daemonSocketPath()).toBe(join(dir, "qore.sock"));
    expect(daemonTokenPath()).toBe(join(dir, "daemon.token"));
    expect(daemonLockPath()).toBe(join(dir, "daemon.lock"));
  });

  it("falls back to qoreDir when XDG_RUNTIME_DIR is absent", () => {
    delete process.env.XDG_RUNTIME_DIR;
    expect(runtimeDir()).toBe(qoreDir());
    expect(daemonSocketPath()).toBe(join(home, "qore.sock"));
  });

  it("honors QORE_SOCKET_PATH for the daemon socket only", () => {
    const custom = join(home, "custom", "daemon.sock");
    process.env.QORE_SOCKET_PATH = custom;
    expect(daemonSocketPath()).toBe(custom);
    expect(daemonTokenPath()).toBe(join(xdg, "qore", "daemon.token"));
  });
});

describe("vault lock and atomic save", () => {
  let home = "";
  let priorHome: string | undefined;

  beforeEach(() => {
    priorHome = process.env.QORE_HOME;
    home = mkdtempSync(join(tmpdir(), "qore-vault-atomic-"));
    process.env.QORE_HOME = home;
  });

  afterEach(() => {
    if (priorHome === undefined) delete process.env.QORE_HOME;
    else process.env.QORE_HOME = priorHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("discards decrypted data when locked and rejects writes", () => {
    const vault = Vault.init("correct horse battery staple");
    vault.addConnection({
      name: "db",
      type: "postgres",
      host: "db.local",
      port: 5432,
      username: "app",
      password: "secret-password",
      useTls: false,
    });
    expect(vault.getConnections()).toHaveLength(1);

    vault.lock();
    expect(vault.isUnlocked()).toBe(false);
    expect(vault.getConnections()).toEqual([]);
    expect(vault.getGroups()).toEqual([]);
    expect(() => vault.addConnection({
      name: "other",
      type: "redis",
      host: "localhost",
      port: 6379,
      useTls: false,
    })).toThrow(/Vault is locked/);
  });

  it("writes vault data and metadata atomically without leaving tmp files", () => {
    const vault = Vault.init("correct horse battery staple");
    vault.addConnection({
      name: "cache",
      type: "redis",
      host: "localhost",
      port: 6379,
      password: "secret-password",
      useTls: false,
    });

    const files = readdirSync(home);
    expect(files).toContain("vault.enc");
    expect(files).toContain("vault.meta.json");
    expect(files.some((f) => f.endsWith(".tmp"))).toBe(false);
    expect(statSync(join(home, "vault.enc")).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, "vault.meta.json")).mode & 0o777).toBe(0o600);

    vault.lock();
    const unlocked = Vault.unlock("correct horse battery staple");
    expect(unlocked).not.toBeNull();
    expect(unlocked!.getConnections()[0].password).toBe("secret-password");
    expect(existsSync(join(home, "vault.enc.tmp"))).toBe(false);
    expect(existsSync(join(home, "vault.meta.json.tmp"))).toBe(false);
    unlocked!.lock();
  });
});
