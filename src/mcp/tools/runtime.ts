import type { ConnectionConfig } from "../../core/vault/types.js";
import type { Vault } from "../../core/vault/vault.js";
import { connectionForBridge } from "../../core/vault/socket-bridge.js";

export interface ToolConnectionRuntime {
  getConnection(name: string): Promise<ConnectionConfig | undefined>;
  listConnections(): Promise<Array<Pick<ConnectionConfig, "id" | "name" | "type" | "host" | "port">>>;
}

let runtime: ToolConnectionRuntime = {
  async getConnection() {
    throw new Error("Tool execution is only available inside the qore daemon or an unlocked qore TUI bridge");
  },
  async listConnections() {
    throw new Error("Tool execution is only available inside the qore daemon or an unlocked qore TUI bridge");
  },
};

export function setToolConnectionRuntime(next: ToolConnectionRuntime): void {
  runtime = next;
}

export function createVaultToolRuntime(vault: Vault): ToolConnectionRuntime {
  return {
    async getConnection(name: string) {
      const conn = vault.getConnection(name) ?? vault.getConnections().find((c) => c.name === name);
      return conn ? connectionForBridge(conn) : undefined;
    },
    async listConnections() {
      return vault.getConnections().map((c) => ({ id: c.id, name: c.name, type: c.type, host: c.host, port: c.port }));
    },
  };
}

export async function resolveToolConnection(name: string): Promise<ConnectionConfig> {
  const conn = await runtime.getConnection(name);
  if (!conn) throw new Error(`Connection "${name}" not found`);
  return conn;
}

export async function listToolConnections(): Promise<Array<Pick<ConnectionConfig, "id" | "name" | "type" | "host" | "port">>> {
  return runtime.listConnections();
}
