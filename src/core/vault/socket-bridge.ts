import type { Vault } from "./vault.js";
import type { ConnectionConfig } from "./types.js";
import { vaultSocketPath, vaultTokenPath } from "../paths.js";
import { LineSocketServer, tokenMatches } from "../socket/server.js";
import { VaultBroker } from "./broker.js";
import { createVaultSocketHandler } from "./handler.js";
import { version } from "../../../package.json";

function socketPath(): string {
  return vaultSocketPath();
}

function tokenPath(): string {
  return vaultTokenPath();
}

function copyIfDefined<T extends object, K extends keyof T>(target: T, source: T, keys: K[]): void {
  for (const key of keys) {
    if (source[key] !== undefined) target[key] = source[key];
  }
}

/**
 * Projects a connection to the fields consumed by its manager. This helper is
 * process-internal; the public socket protocol no longer exposes a general
 * get_connection operation.
 * Never log the returned object: it can contain credentials.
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

/** Standalone TUI socket bridge using the same versioned protocol core as the daemon. */
export class SocketBridge {
  private server: LineSocketServer;

  constructor(vault: Vault, executeTool?: (tool: string, args: Record<string, unknown>) => Promise<string>) {
    const broker = new VaultBroker(vault);
    this.server = new LineSocketServer({
      socketPath: socketPath(),
      tokenPath: tokenPath(),
      handleMessage: createVaultSocketHandler({
        broker,
        version,
        executeTool,
      }),
    });
  }

  async start(): Promise<boolean> {
    return this.server.start();
  }

  stop(): void {
    this.server.stop();
  }
}

export { socketPath, tokenPath, tokenMatches };
