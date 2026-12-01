import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createConnection } from "node:net";
import { Vault } from "../src/core/vault/vault.js";
import { daemonTokenPath, daemonSocketPath } from "../src/core/paths.js";
import { startDaemon, type DaemonHandle } from "../src/daemon/index.js";
import { VaultClient, DAEMON_STOPPED_MESSAGE, VAULT_LOCKED_MESSAGE } from "../src/mcp/vault-client.js";
import { McpServer } from "../src/mcp/server.js";
import { SshManager } from "../src/core/connections/ssh.js";
import { PostgresManager } from "../src/core/connections/postgres.js";
import { HttpManager } from "../src/core/connections/http.js";

const PASSWORD = "correct horse battery staple";
const SSH_SECRET = "ssh-secret-7f3a";
const PG_SECRET = "pg-secret-91bc";
const HTTP_SECRET = "http-token-52de";

function rawRequest(path: string, payload: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let data = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("socket request timed out"));
    }, 2500);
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
    socket.on("error", reject);
  });
}

describe("MCP daemon proxy execution", () => {
  let home = "";
  let xdg = "";
  let priorHome: string | undefined;
  let priorXdg: string | undefined;
  let priorSocket: string | undefined;
  let daemon: DaemonHandle | null = null;
  let originals: Array<{ object: any; key: string; value: unknown }> = [];

  function patch(object: any, key: string, value: unknown): void {
    originals.push({ object, key, value: object[key] });
    object[key] = value;
  }

  async function start(): Promise<void> {
    daemon = await startDaemon({
      installSignalHandlers: false,
      notifyLocked: () => {},
      log: () => {},
    });
  }

  async function unlock(client = new VaultClient()): Promise<void> {
    const resp = await client.unlock(PASSWORD);
    expect(resp.ok).toBe(true);
  }

  beforeEach(() => {
    priorHome = process.env.QORE_HOME;
    priorXdg = process.env.XDG_RUNTIME_DIR;
    priorSocket = process.env.QORE_SOCKET_PATH;
    home = mkdtempSync(join(tmpdir(), "qore-mcp-proxy-home-"));
    xdg = mkdtempSync(join(tmpdir(), "qore-mcp-proxy-xdg-"));
    process.env.QORE_HOME = home;
    process.env.XDG_RUNTIME_DIR = xdg;
    delete process.env.QORE_SOCKET_PATH;

    const vault = Vault.init(PASSWORD);
    vault.addConnection({
      name: "sshbox",
      type: "ssh",
      host: "ssh.internal",
      port: 22,
      username: "deploy",
      password: SSH_SECRET,
      useTls: false,
    });
    vault.addConnection({
      name: "pgdb",
      type: "postgres",
      host: "pg.internal",
      port: 5432,
      database: "app",
      username: "app",
      password: PG_SECRET,
      useTls: false,
    });
    vault.addConnection({
      name: "api",
      type: "http",
      host: "api.internal",
      port: 443,
      apiKey: HTTP_SECRET,
      useTls: true,
    });
    vault.lock();
  });

  afterEach(() => {
    daemon?.stop();
    daemon = null;
    for (const item of originals.reverse()) item.object[item.key] = item.value;
    originals = [];
    if (priorHome === undefined) delete process.env.QORE_HOME;
    else process.env.QORE_HOME = priorHome;
    if (priorXdg === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = priorXdg;
    if (priorSocket === undefined) delete process.env.QORE_SOCKET_PATH;
    else process.env.QORE_SOCKET_PATH = priorSocket;
    rmSync(home, { recursive: true, force: true });
    rmSync(xdg, { recursive: true, force: true });
  });

  it("executes credential-backed ssh, database, and http tools inside the daemon", async () => {
    patch(SshManager.prototype, "exec", async () => ({ exitCode: 0, stdout: `remote ok ${SSH_SECRET}`, stderr: "" }));
    patch(PostgresManager.prototype, "query", async () => ({ columns: ["answer"], rows: [{ answer: 42 }] }));
    patch(HttpManager.prototype, "get", async () => ({ status: 200, statusText: "OK", headers: {}, body: `api ok ${HTTP_SECRET}` }));

    await start();
    const client = new VaultClient();
    await unlock(client);

    const ssh = await client.exec("ssh_exec", { connection: "sshbox", command: "echo hi" });
    expect(ssh).toContain("remote ok [redacted]");
    expect(ssh).not.toContain(SSH_SECRET);

    const db = await client.exec("db_query", { connection: "pgdb", database: "app", query: "select 42" });
    expect(db).toContain("answer");
    expect(db).toContain("42");

    const http = await client.exec("http_get", { connection: "api", path: "/health" });
    expect(http).toContain("Status: 200 OK");
    expect(http).toContain("api ok [redacted]");
    expect(http).not.toContain(HTTP_SECRET);
  });

  it("executes docker, system, and discover families through exec without network access", async () => {
    await start();
    const client = new VaultClient();
    await unlock(client);

    const docker = await client.exec("docker_status", {});
    expect(docker).toMatch(/Docker daemon is/);

    const system = await client.exec("sys_memory", {});
    expect(system).toMatch(/Memory:/);

    const discover = await client.exec("discover_system_info", {});
    expect(discover).toMatch(/Host:/);
  }, 10000);

  it("never returns stored secret values or secret-bearing fields in public responses", async () => {
    patch(SshManager.prototype, "exec", async () => ({ exitCode: 0, stdout: SSH_SECRET, stderr: PG_SECRET }));
    await start();
    const client = new VaultClient();
    await unlock(client);
    const token = readFileSync(daemonTokenPath(), "utf8");

    const responses: unknown[] = [];
    for (const [id, op, extra] of [
      ["status", "status", {}],
      ["list", "list_connections", {}],
      ["exec", "exec", { tool: "ssh_exec", args: { connection: "sshbox", command: "echo secret" } }],
    ] as const) {
      responses.push(await rawRequest(daemonSocketPath(), { v: 1, id, op, token, ...extra }));
    }

    const serialized = JSON.stringify(responses);
    expect(serialized).not.toContain(SSH_SECRET);
    expect(serialized).not.toContain(PG_SECRET);
    expect(serialized).not.toContain(HTTP_SECRET);
    expect(serialized).not.toMatch(/"(password|privateKey|passphrase|apiKey|apiSecret|token|secret|connectionString)"\s*:/i);
  });

  it("removed the public get_connection operation", async () => {
    await start();
    const client = new VaultClient();
    await unlock(client);
    const token = readFileSync(daemonTokenPath(), "utf8");
    const resp = await rawRequest(daemonSocketPath(), { v: 1, id: "get", op: "get_connection", token, name: "sshbox" });
    expect(resp.error).toBe("unknown_op");
    expect(JSON.stringify(resp)).not.toContain(SSH_SECRET);
  });

  it("returns clear proxy errors when the daemon is stopped or the vault is locked", async () => {
    const stoppedClient = new VaultClient();
    await expect(stoppedClient.exec("sys_memory", {})).rejects.toThrow(DAEMON_STOPPED_MESSAGE);

    await start();
    const lockedClient = new VaultClient();
    await expect(lockedClient.exec("sys_memory", {})).rejects.toThrow(VAULT_LOCKED_MESSAGE);

    const server = new McpServer();
    const response = await (server as any).handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "sys_memory", arguments: {} },
    });
    expect(response.result.isError).toBe(true);
    expect(response.result.content[0].text).toContain(VAULT_LOCKED_MESSAGE);
  });
});
