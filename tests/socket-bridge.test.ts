import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createConnection } from "node:net";
import { SocketBridge, connectionForBridge, socketPath, tokenPath } from "../src/core/vault/socket-bridge.js";
import { VaultClient } from "../src/mcp/vault-client.js";
import type { Vault } from "../src/core/vault/vault.js";
import type { ConnectionConfig } from "../src/core/vault/types.js";

const conn: ConnectionConfig = {
  id: "ssh-1",
  name: "prod",
  type: "ssh",
  host: "example.internal",
  port: 22,
  username: "deploy",
  password: "test-password",
  apiKey: "test-key",
  apiSecret: "test-passphrase",
  useTls: false,
  extra: { keyPath: "~/.ssh/test-key", unexpected: "drop-me" },
};

function fakeVault(): Vault {
  return {
    isUnlocked: () => true,
    getConnections: () => [conn],
    getConnection: (id: string) => id === conn.id ? conn : undefined,
  } as Vault;
}

function rawRequest(path: string, payload: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let data = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("socket request timed out"));
    }, 1500);

    socket.on("connect", () => socket.write(JSON.stringify(payload) + "\n"));
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
      const idx = data.indexOf("\n");
      if (idx >= 0) {
        clearTimeout(timer);
        socket.end();
        resolve(JSON.parse(data.slice(0, idx)));
      }
    });
    socket.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe("Vault socket bridge authentication", () => {
  let home = "";
  let priorHome: string | undefined;
  let priorSocket: string | undefined;
  let bridge: SocketBridge | null = null;

  beforeEach(async () => {
    priorHome = process.env.QORE_HOME;
    priorSocket = process.env.QORE_SOCKET_PATH;
    home = mkdtempSync(join(tmpdir(), "qore-socket-test-"));
    process.env.QORE_HOME = home;
    process.env.QORE_SOCKET_PATH = join(home, "custom", "qore.sock");
    bridge = new SocketBridge(fakeVault());
    expect(await bridge.start()).toBe(true);
  });

  afterEach(() => {
    bridge?.stop();
    bridge = null;
    if (priorHome === undefined) delete process.env.QORE_HOME;
    else process.env.QORE_HOME = priorHome;
    if (priorSocket === undefined) delete process.env.QORE_SOCKET_PATH;
    else process.env.QORE_SOCKET_PATH = priorSocket;
    rmSync(home, { recursive: true, force: true });
  });

  it("rejects requests without a token or with the wrong token", async () => {
    const sp = socketPath();
    expect((await rawRequest(sp, { v: 1, op: "ping" })).error).toBe("unauthorized");
    expect((await rawRequest(sp, { v: 1, op: "ping", token: "wrong" })).error).toBe("unauthorized");
  });

  it("accepts requests with the current token", async () => {
    const token = readFileSync(tokenPath(), "utf8");
    const resp = await rawRequest(socketPath(), { v: 1, op: "ping", token });
    expect(resp.ok).toBe(true);
    expect(resp.vault).toBe("unlocked");

    const client = new VaultClient();
    expect(await client.ping()).toBe(true);
  });

  it("creates socket and token with owner-only permissions", () => {
    expect(statSync(socketPath()).mode & 0o777).toBe(0o600);
    expect(statSync(tokenPath()).mode & 0o777).toBe(0o600);
    expect(statSync(home).mode & 0o777).toBe(0o700);
  });

  it("does not replace a live socket owned by another instance", async () => {
    const firstStat = statSync(socketPath());
    const second = new SocketBridge(fakeVault());
    expect(await second.start()).toBe(false);
    second.stop();
    const secondStat = statSync(socketPath());
    expect(secondStat.ino).toBe(firstStat.ino);

    const client = new VaultClient();
    expect(await client.ping()).toBe(true);
  });

  it("removes a stale socket before listening", async () => {
    bridge?.stop();
    writeFileSync(socketPath(), "stale");
    bridge = new SocketBridge(fakeVault());
    expect(await bridge.start()).toBe(true);
    expect(statSync(socketPath()).isSocket()).toBe(true);
  });

  it("removes the socket and token on stop", () => {
    const sp = socketPath();
    const tp = tokenPath();
    bridge?.stop();
    expect(existsSync(sp)).toBe(false);
    expect(existsSync(tp)).toBe(false);
    bridge = null;
  });

  it("scopes connection fields to those needed by the connection type", () => {
    const projected = connectionForBridge(conn);
    expect(projected.password).toBe(conn.password);
    expect(projected.apiKey).toBe(conn.apiKey);
    expect(projected.extra).toEqual({ keyPath: "~/.ssh/test-key" });
    expect((projected.extra as Record<string, string>).unexpected).toBeUndefined();
  });

  it("omits unused credentials from git connection projections", () => {
    const projected = connectionForBridge({
      ...conn,
      type: "git",
      extra: { repoPath: "/srv/repo", unexpected: "drop-me" },
    });
    expect(projected.username).toBeUndefined();
    expect(projected.password).toBeUndefined();
    expect(projected.apiKey).toBeUndefined();
    expect(projected.apiSecret).toBeUndefined();
    expect(projected.extra).toEqual({ repoPath: "/srv/repo" });
  });
});
