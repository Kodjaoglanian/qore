import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Vault } from "../src/core/vault/vault.js";
import { RemoteVault } from "../src/core/vault/remote-vault.js";
import { SocketBridge } from "../src/core/vault/socket-bridge.js";
import { startDaemon, type DaemonHandle } from "../src/daemon/index.js";
import { VaultClient } from "../src/mcp/vault-client.js";
import { createLocalToolExecutor } from "../src/mcp/tools/local-executor.js";

const PASSWORD = "correct horse battery staple";

describe("TUI daemon client and standalone compatibility bridge", () => {
  let home = "";
  let xdg = "";
  let priorHome: string | undefined;
  let priorXdg: string | undefined;
  let priorSocket: string | undefined;
  let daemon: DaemonHandle | null = null;
  let bridge: SocketBridge | null = null;

  beforeEach(() => {
    priorHome = process.env.QORE_HOME;
    priorXdg = process.env.XDG_RUNTIME_DIR;
    priorSocket = process.env.QORE_SOCKET_PATH;
    home = mkdtempSync(join(tmpdir(), "qore-tui-home-"));
    xdg = mkdtempSync(join(tmpdir(), "qore-tui-xdg-"));
    process.env.QORE_HOME = home;
    process.env.XDG_RUNTIME_DIR = xdg;
    delete process.env.QORE_SOCKET_PATH;
  });

  afterEach(() => {
    bridge?.stop();
    bridge = null;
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

  it("unlocks, edits, groups, and locks the daemon vault through RemoteVault", async () => {
    const initial = Vault.init(PASSWORD);
    initial.addConnection({
      name: "first",
      type: "redis",
      host: "localhost",
      port: 6379,
      password: "first-secret",
      useTls: false,
    });
    initial.lock();
    daemon = await startDaemon({ installSignalHandlers: false, notifyLocked: () => {}, log: () => {} });

    const remote = new RemoteVault(new VaultClient());
    expect(remote.isUnlocked()).toBe(false);
    expect((await remote.unlock("wrong")).ok).toBe(false);
    expect((await remote.unlock(PASSWORD)).ok).toBe(true);
    expect(remote.isUnlocked()).toBe(true);
    expect(remote.getConnections().map((c) => c.name)).toEqual(["first"]);

    const pending = remote.addConnection({
      name: "second",
      type: "postgres",
      host: "pg.internal",
      port: 5432,
      username: "app",
      password: "second-secret",
      useTls: false,
    });
    expect(pending.id).toMatch(/^pending-/);
    await remote.flushWrites();
    expect(remote.getConnections().map((c) => c.name)).toEqual(["first", "second"]);

    const second = remote.getConnections().find((c) => c.name === "second")!;
    remote.updateConnection(second.id, { host: "pg2.internal" });
    await remote.flushWrites();
    expect(remote.getConnection(second.id)?.host).toBe("pg2.internal");

    const group = remote.addGroup("production");
    remote.addToGroup(group.id, second.id);
    await remote.flushWrites();
    expect(remote.getGroups().map((g) => g.name)).toEqual(["production"]);
    expect(remote.getGroupConnections(remote.getGroups()[0].id).map((c) => c.name)).toEqual(["second"]);

    const editable = await remote.getConnectionForEdit(second.id);
    expect(editable.password).toBe("second-secret");

    remote.lock();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const status = await new VaultClient().status();
    expect("ok" in status && status.vault).toBe("locked");
    expect(remote.getConnections()).toEqual([]);
  });

  it("serves exec through the standalone TUI bridge when no daemon exists", async () => {
    const vault = Vault.init(PASSWORD);
    expect(vault.isUnlocked()).toBe(true);
    bridge = new SocketBridge(vault, createLocalToolExecutor(vault));
    expect(await bridge.start()).toBe(true);

    const result = await new VaultClient().exec("sys_memory", {});
    expect(result).toMatch(/Memory:/);
  });
});
