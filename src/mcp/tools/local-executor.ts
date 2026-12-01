import type { Vault } from "../../core/vault/vault.js";
import { setToolConnectionRuntime, createVaultToolRuntime } from "./runtime.js";
import { createToolRegistry } from "./index.js";
import { internalResourceTools } from "./internal-resources.js";

/** Executes MCP tools in-process for the standalone TUI compatibility bridge. */
export function createLocalToolExecutor(vault: Vault): (tool: string, args: Record<string, unknown>) => Promise<string> {
  setToolConnectionRuntime(createVaultToolRuntime(vault));
  const registry = createToolRegistry();
  for (const tool of internalResourceTools) registry.register(tool);
  return async (tool, args) => registry.call(tool, args);
}
