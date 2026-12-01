import { readFileSync } from "node:fs";
import type { ConnectionConfig } from "../core/vault/types.js";
import { vaultSocketPath, vaultTokenPath } from "../core/paths.js";

function socketPath(): string {
  return vaultSocketPath();
}

function tokenPath(): string {
  return vaultTokenPath();
}

function readSocketToken(): string | null {
  try {
    return readFileSync(tokenPath(), "utf8").trim() || null;
  } catch {
    return null;
  }
}

export function vaultErrorMessage(error: string, connectionName?: string): string {
  if (error === "vault_locked") return "Vault locked — unlock in qore TUI first";
  if (error === "unauthorized") return "Vault socket authentication failed — restart qore and the MCP client";
  if (error === "connection_not_found") return `Connection "${connectionName}" not found`;
  return `Vault socket error: ${error}`;
}

export interface VaultListResponse {
  connections: Array<{
    id: string;
    name: string;
    type: string;
    host: string;
    port: number;
  }>;
}

export interface VaultGetResponse {
  config: ConnectionConfig;
}

export interface VaultErrorResponse {
  error: string;
}

export class VaultClient {
  private socket: any = null;

  async request(op: string, extra?: Record<string, unknown>): Promise<any> {
    return new Promise((resolve) => {
      let data = "";
      let settled = false;
      const done = (val: any) => {
        if (!settled) { settled = true; resolve(val); }
      };

      try {
        const token = readSocketToken();
        if (!token) {
          done({ error: "unauthorized" });
          return;
        }

        Bun.connect({
          unix: socketPath(),
          socket: {
            open(s: any) {
              const msg = JSON.stringify({ op, token, ...extra }) + "\n";
              s.write(msg);
            },
            data(_s: any, chunk: Uint8Array) {
              data += new TextDecoder().decode(chunk);
              if (data.includes("\n")) {
                try {
                  const resp = JSON.parse(data.trim());
                  done(resp);
                } catch {
                  done({ error: "socket_parse_error" });
                }
              }
            },
            end(s: any) {
              try { s.end(); } catch {}
              if (!settled) {
                try {
                  const resp = JSON.parse(data.trim());
                  done(resp);
                } catch {
                  done({ error: "socket_closed" });
                }
              }
            },
            error(_s: any, _err: Error) {
              done({ error: "vault_locked" });
            },
          },
        } as any);
      } catch {
        done({ error: "vault_locked" });
      }

      setTimeout(() => done({ error: "timeout" }), 5000);
    });
  }

  async ping(): Promise<boolean> {
    const resp = await this.request("ping");
    return resp.ok === true && resp.vault === "unlocked";
  }

  async listConnections(): Promise<VaultListResponse | VaultErrorResponse> {
    return this.request("list_connections");
  }

  async getConnection(name: string): Promise<VaultGetResponse | VaultErrorResponse> {
    return this.request("get_connection", { name });
  }

  close(): void {
    if (this.socket) {
      try { this.socket.end(); } catch {}
      this.socket = null;
    }
  }
}

export { socketPath, tokenPath };
