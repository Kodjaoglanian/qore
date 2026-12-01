import type { VaultBroker } from "../core/vault/broker.js";
import { connectionForBridge } from "../core/vault/socket-bridge.js";
import { setToolConnectionRuntime } from "../mcp/tools/runtime.js";
import { createToolRegistry } from "../mcp/tools/index.js";
import { internalResourceTools } from "../mcp/tools/internal-resources.js";

export function createDaemonToolExecutor(broker: VaultBroker): (tool: string, args: Record<string, unknown>) => Promise<string> {
  setToolConnectionRuntime({
    async getConnection(name: string) {
      const vault = broker.requireVault();
      const conn = vault.getConnection(name) ?? vault.getConnections().find((c) => c.name === name);
      return conn ? connectionForBridge(conn) : undefined;
    },
    async listConnections() {
      const vault = broker.requireVault();
      return vault.getConnections().map((c) => ({ id: c.id, name: c.name, type: c.type, host: c.host, port: c.port }));
    },
  });

  const registry = createToolRegistry();
  for (const tool of internalResourceTools) registry.register(tool);
  return async (tool, args) => registry.call(tool, args);
}
