import { existsSync, unlinkSync, chmodSync, openSync, writeFileSync, closeSync, readFileSync } from "node:fs";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createConnection } from "node:net";
import type { Vault } from "./vault.js";
import type { ConnectionConfig } from "./types.js";
import { ensureQoreDir, ensureParentDir, vaultSocketPath, vaultTokenPath } from "../paths.js";

function socketPath(): string {
  return vaultSocketPath();
}

function tokenPath(): string {
  return vaultTokenPath();
}

function writeTokenFile(path: string, token: string): void {
  const fd = openSync(path, "w", 0o600);
  try {
    writeFileSync(fd, token, "utf-8");
  } finally {
    closeSync(fd);
  }
  chmodSync(path, 0o600);
}

export function tokenMatches(provided: unknown, expected: string): boolean {
  if (typeof provided !== "string" || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function isSocketListenerActive(path: string, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (active: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { probe.destroy(); } catch {}
      resolve(active);
    };

    const probe = createConnection(path);
    const timer = setTimeout(() => finish(false), timeoutMs);
    probe.once("connect", () => finish(true));
    probe.once("error", () => finish(false));
  });
}

function copyIfDefined<T extends object, K extends keyof T>(target: T, source: T, keys: K[]): void {
  for (const key of keys) {
    if (source[key] !== undefined) target[key] = source[key];
  }
}

/**
 * The MCP process runs outside the TUI and must receive the credentials needed
 * to open the protocol connection locally. Keep the response scoped to fields
 * consumed by each manager instead of serializing unrelated vault metadata.
 * Never log this object: it can contain passwords, private keys, or API tokens.
 */
export function connectionForBridge(conn: ConnectionConfig): ConnectionConfig {
  const out: ConnectionConfig = {
    id: conn.id,
    name: conn.name,
    type: conn.type,
    host: conn.host,
    port: conn.port,
    useTls: conn.useTls,
  };

  switch (conn.type) {
    case "redis":
    case "postgres":
    case "mysql":
    case "mongo":
      copyIfDefined(out, conn, ["database", "username", "password"]);
      break;
    case "ssh": {
      copyIfDefined(out, conn, ["username", "password", "apiKey", "apiSecret"]);
      if (conn.extra?.keyPath !== undefined) out.extra = { keyPath: conn.extra.keyPath };
      break;
    }
    case "http":
      copyIfDefined(out, conn, ["username", "password", "apiKey", "extra"]);
      break;
    case "s3":
      copyIfDefined(out, conn, ["username", "password", "apiKey", "apiSecret", "region"]);
      break;
    case "vmware": {
      copyIfDefined(out, conn, ["username", "password"]);
      if (conn.extra?.insecure !== undefined) out.extra = { insecure: conn.extra.insecure };
      break;
    }
    case "git":
      if (conn.extra?.repoPath !== undefined) out.extra = { repoPath: conn.extra.repoPath };
      break;
  }

  return out;
}

export class SocketBridge {
  private server: any = null;
  private vault: Vault;
  private token = "";
  private socketFile = "";
  private tokenFile = "";
  private buffers = new Map<any, string>();
  private stopping = false;
  private ownsSocket = false;
  private readonly onExit = () => this.stop();
  private readonly onSignal = () => this.stop();

  constructor(vault: Vault) {
    this.vault = vault;
  }

  async start(): Promise<boolean> {
    const sp = socketPath();
    this.tokenFile = tokenPath();

    if (existsSync(sp)) {
      if (await isSocketListenerActive(sp)) {
        this.socketFile = "";
        this.ownsSocket = false;
        return false;
      }
      try { unlinkSync(sp); } catch {}
    }
    this.socketFile = sp;

    try {
      ensureQoreDir();
      ensureParentDir(sp);
      this.token = randomBytes(32).toString("hex");
      writeTokenFile(this.tokenFile, this.token);

      const previousUmask = process.umask(0o077);
      try {
        this.server = Bun.listen({
          unix: sp,
          socket: {
            open: (socket: any) => this.buffers.set(socket, ""),
            data: (socket: any, data: Uint8Array) => this.handleData(socket, data),
            close: (socket: any) => this.buffers.delete(socket),
            error: (socket: any) => this.buffers.delete(socket),
          },
        } as any);
      } finally {
        process.umask(previousUmask);
      }

      chmodSync(sp, 0o600);
      this.ownsSocket = true;

      process.on("SIGTERM", this.onSignal);
      process.on("SIGINT", this.onSignal);
      process.on("exit", this.onExit);
      this.stopping = false;

      return true;
    } catch {
      if (this.server) {
        try { this.server.stop(true); } catch {}
        this.server = null;
        if (this.socketFile && existsSync(this.socketFile)) {
          try { unlinkSync(this.socketFile); } catch {}
        }
      }
      this.ownsSocket = false;
      this.removeTokenFile();
      return false;
    }
  }

  stop(): void {
    if (this.stopping) return;
    this.stopping = true;

    process.off("SIGTERM", this.onSignal);
    process.off("SIGINT", this.onSignal);
    process.off("exit", this.onExit);

    if (this.server) {
      try { this.server.stop(true); } catch {}
      this.server = null;
    }
    if (this.ownsSocket && this.socketFile && existsSync(this.socketFile)) {
      try { unlinkSync(this.socketFile); } catch {}
    }
    this.ownsSocket = false;
    this.removeTokenFile();
    this.buffers.clear();
  }

  private removeTokenFile(): void {
    if (!this.tokenFile || !existsSync(this.tokenFile)) return;
    try {
      // Avoid deleting a replacement token if another bridge was started after this one.
      const current = readFileSync(this.tokenFile, "utf8");
      if (current === this.token) unlinkSync(this.tokenFile);
    } catch {}
  }

  private handleData(socket: any, data: Uint8Array): void {
    const text = (this.buffers.get(socket) ?? "") + new TextDecoder().decode(data);
    const lines = text.split("\n");
    this.buffers.set(socket, lines.pop() ?? "");

    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const req = JSON.parse(line);
        if (!tokenMatches(req.token, this.token)) {
          socket.write(JSON.stringify({ error: "unauthorized" }) + "\n");
          try { socket.end(); } catch {}
          return;
        }
        const resp = this.handleRequest(req);
        socket.write(JSON.stringify(resp) + "\n");
      } catch {
        socket.write(JSON.stringify({ error: "parse_error" }) + "\n");
      }
    }
  }

  private handleRequest(req: any): any {
    if (!this.vault.isUnlocked()) {
      return { error: "vault_locked" };
    }

    switch (req.op) {
      case "ping":
        return { ok: true, vault: "unlocked" };

      case "list_connections": {
        const connections = this.vault.getConnections().map((c: ConnectionConfig) => ({
          id: c.id,
          name: c.name,
          type: c.type,
          host: c.host,
          port: c.port,
        }));
        return { connections };
      }

      case "get_connection": {
        const { name, id } = req;
        let conn: ConnectionConfig | undefined;
        if (id) {
          conn = this.vault.getConnection(id);
        } else if (name) {
          conn = this.vault.getConnections().find(c => c.name === name);
        }
        if (!conn) return { error: "connection_not_found" };
        return { config: connectionForBridge(conn) };
      }

      default:
        return { error: "unknown_op" };
    }
  }
}

export { socketPath, tokenPath };
