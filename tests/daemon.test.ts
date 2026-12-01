import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createConnection } from "node:net";
import { Vault } from "../src/core/vault/vault.js";
import { daemonLockPath, daemonSocketPath, daemonTokenPath } from "../src/core/paths.js";
import { startDaemon, DaemonAlreadyRunningError, type DaemonHandle } from "../src/daemon/index.js";
import { generateSystemdUnit } from "../src/daemon/systemd.js";
import { createLockedNotifier } from "../src/daemon/notify.js";

const PASSWORD = "correct horse battery staple";
const SECRET = "daemon-test-secret-value";

function rawSocket(path: string): {
  write: (chunk: string) => void;
  nextLine: () => Promise<any>;
  close: () => void;
} {
  const socket = createConnection(path);
  let buffer = "";
  const lines: string[] = [];
  const waiters: Array<(line: string) => void> = [];
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    for (const line of parts) {
      const waiter = waiters.shift();
      if (waiter) waiter(line);
      else lines.push(line);
    }
  });
  return {
    write: (chunk) => socket.write(chunk),
    nextLine: () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for socket response")), 2000);
      const take = (line: string) => {
        clearTimeout(timer);
        resolve(JSON.parse(line));
      };
      const existing = lines.shift();
      if (existing !== undefined) take(existing);
      else waiters.push(take);
    }),
    close: () => socket.destroy(),
  };
}

async function connectRaw(path: string): Promise<ReturnType<typeof rawSocket>> {
  const raw = rawSocket(path);
  await new Promise<void>((resolve, reject) => {
    const probe = createConnection(path);
    probe.once("connect", () => {
      probe.end();
      resolve();
    });
    probe.once("error", reject);
  });
  return raw;
}

describe("qore daemon", () => {
  let home = "";
  let xdg = "";
  let priorHome: string | undefined;
  let priorXdg: string | undefined;
  let priorSocket: string | undefined;
  let daemon: DaemonHandle | null = null;
  let logs: string[];

  async function start(notify?: () => void): Promise<void> {
    daemon = await startDaemon({
      installSignalHandlers: false,
      notifyLocked: notify,
      log: (level, message) => logs.push(`${level}:${message}`),
    });
  }

  beforeEach(() => {
    priorHome = process.env.QORE_HOME;
    priorXdg = process.env.XDG_RUNTIME_DIR;
    priorSocket = process.env.QORE_SOCKET_PATH;
    home = mkdtempSync(join(tmpdir(), "qore-daemon-home-"));
    xdg = mkdtempSync(join(tmpdir(), "qore-daemon-xdg-"));
    process.env.QORE_HOME = home;
    process.env.XDG_RUNTIME_DIR = xdg;
    delete process.env.QORE_SOCKET_PATH;
    logs = [];

    const vault = Vault.init(PASSWORD);
    vault.addConnection({
      name: "prod-db",
      type: "postgres",
      host: "db.internal",
      port: 5432,
      username: "app",
      password: SECRET,
      useTls: false,
    });
    vault.lock();
  });

  afterEach(() => {
    daemon?.stop();
    daemon = null;
    if (priorHome === undefined) delete process.env.QORE_HOME;
    else process.env.QORE_HOME = priorHome;
    if (priorXdg === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = priorXdg;
    if (priorSocket === undefined) delete process.env.QORE_SOCKET_PATH;
    else process.env.QORE_SOCKET_PATH = priorSocket;
    rmSync(home, { recursive: true, force: true });
    rmSync(xdg, { recursive: true, force: true });
  });

  it("rejects a second daemon instance with the live pid", async () => {
    await start();
    await expect(startDaemon({ installSignalHandlers: false })).rejects.toThrow(DaemonAlreadyRunningError);
    await expect(startDaemon({ installSignalHandlers: false })).rejects.toThrow(`qore daemon already running (pid ${process.pid})`);
    expect(existsSync(daemonSocketPath())).toBe(true);
  });

  it("preserves a live socket and removes a stale socket before listening", async () => {
    await start();
    const liveStat = statSync(daemonSocketPath());
    expect(liveStat.isSocket()).toBe(true);
    daemon?.stop();
    daemon = null;

    writeFileSync(daemonSocketPath(), "stale");
    await start();
    expect(statSync(daemonSocketPath()).isSocket()).toBe(true);
  });

  it("rejects absent and wrong tokens", async () => {
    await start();
    const raw = await connectRaw(daemonSocketPath());
    const id = "auth-test";
    raw.write(JSON.stringify({ v: 1, id, op: "status" }) + "\n");
    expect((await raw.nextLine()).error).toBe("unauthorized");
    raw.close();

    const raw2 = await connectRaw(daemonSocketPath());
    raw2.write(JSON.stringify({ v: 1, id, op: "status", token: "wrong" }) + "\n");
    expect((await raw2.nextLine()).error).toBe("unauthorized");
    raw2.close();
  });

  it("keeps the vault locked after a wrong password and unlocks with the right one", async () => {
    await start();
    const token = readFileSync(daemonTokenPath(), "utf8");
    const raw = await connectRaw(daemonSocketPath());

    raw.write(JSON.stringify({ v: 1, id: "bad", op: "unlock", token, password: "wrong" }) + "\n");
    const bad = await raw.nextLine();
    expect(bad.error).toBe("invalid_password");

    raw.write(JSON.stringify({ v: 1, id: "status1", op: "status", token }) + "\n");
    expect((await raw.nextLine()).vault).toBe("locked");

    raw.write(JSON.stringify({ v: 1, id: "good", op: "unlock", token, password: PASSWORD }) + "\n");
    const good = await raw.nextLine();
    expect(good.ok).toBe(true);

    raw.write(JSON.stringify({ v: 1, id: "status2", op: "status", token }) + "\n");
    const status = await raw.nextLine();
    expect(status.vault).toBe("unlocked");
    expect(status.pid).toBe(process.pid);
    expect(typeof status.peerUidVerified).toBe("boolean");
    raw.close();
  });

  it("locks and discards access to decrypted connections", async () => {
    await start();
    const token = readFileSync(daemonTokenPath(), "utf8");
    const raw = await connectRaw(daemonSocketPath());
    raw.write(JSON.stringify({ v: 1, id: "unlock", op: "unlock", token, password: PASSWORD }) + "\n");
    expect((await raw.nextLine()).ok).toBe(true);
    raw.write(JSON.stringify({ v: 1, id: "lock", op: "lock", token }) + "\n");
    expect((await raw.nextLine()).ok).toBe(true);
    raw.write(JSON.stringify({ v: 1, id: "list", op: "list_connections", token }) + "\n");
    expect((await raw.nextLine()).error).toBe("vault_locked");
    raw.close();
  });

  it("handles messages split across chunks and multiple messages in one chunk", async () => {
    await start();
    const token = readFileSync(daemonTokenPath(), "utf8");
    const first = JSON.stringify({ v: 1, id: "split", op: "status", token }) + "\n";
    const second = JSON.stringify({ v: 1, id: "batch", op: "status", token }) + "\n";
    const raw = await connectRaw(daemonSocketPath());

    raw.write(first.slice(0, 9));
    raw.write(first.slice(9, 31));
    raw.write(first.slice(31) + second);
    const a = await raw.nextLine();
    const b = await raw.nextLine();
    expect(a.id).toBe("split");
    expect(a.ok).toBe(true);
    expect(b.id).toBe("batch");
    expect(b.ok).toBe(true);
    raw.close();
  });

  it("returns status and connection metadata without secret fields or values", async () => {
    await start();
    const token = readFileSync(daemonTokenPath(), "utf8");
    const raw = await connectRaw(daemonSocketPath());
    raw.write(JSON.stringify({ v: 1, id: "unlock", op: "unlock", token, password: PASSWORD }) + "\n");
    await raw.nextLine();
    raw.write(JSON.stringify({ v: 1, id: "status", op: "status", token }) + "\n");
    const status = await raw.nextLine();
    raw.write(JSON.stringify({ v: 1, id: "list", op: "list_connections", token }) + "\n");
    const list = await raw.nextLine();

    const serialized = JSON.stringify({ status, list });
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toMatch(/password|privateKey|passphrase|apiKey|apiSecret|token|secret|connectionString/i);
    expect(list.connections[0]).toEqual({
      id: list.connections[0].id,
      name: "prod-db",
      type: "postgres",
      host: "db.internal",
      port: 5432,
    });
    raw.close();
  });

  it("rate-limits locked-access notifications to one per minute", async () => {
    let now = 1_000_000;
    const sent: string[][] = [];
    const notifier = createLockedNotifier({
      now: () => now,
      send: (args) => sent.push(args),
      minIntervalMs: 60_000,
    });
    notifier();
    notifier();
    now += 59_999;
    notifier();
    expect(sent).toHaveLength(1);
    now += 2;
    notifier();
    expect(sent).toHaveLength(2);

    const daemonNotifications: string[][] = [];
    const daemonNotifier = createLockedNotifier({
      send: (args) => daemonNotifications.push(args),
      minIntervalMs: 60_000,
    });
    await start(daemonNotifier);
    const token = readFileSync(daemonTokenPath(), "utf8");
    const raw = await connectRaw(daemonSocketPath());
    for (let i = 0; i < 3; i++) {
      raw.write(JSON.stringify({ v: 1, id: `locked-${i}`, op: "list_connections", token }) + "\n");
      expect((await raw.nextLine()).error).toBe("vault_locked");
    }
    expect(daemonNotifications).toHaveLength(1);
    raw.close();
  });

  it("generates a hardened systemd unit with an absolute ExecStart", () => {
    const unit = generateSystemdUnit(["/usr/local/bin/qore", "daemon"]);
    expect(unit).toContain("ExecStart=/usr/local/bin/qore daemon");
    expect(unit).toContain("Restart=on-failure");
    expect(unit).toContain("RestartSec=2");
    expect(unit).toContain("UMask=0077");
    expect(unit).toContain("LimitCORE=0");
    expect(unit).toContain("NoNewPrivileges=yes");
    expect(unit).toContain("PrivateTmp=yes");
    expect(unit).toContain("WantedBy=default.target");
  });
});
