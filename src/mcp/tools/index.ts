import { ToolRegistry } from "../registry.js";
import { sshTools } from "./ssh.js";
import { discoverTools } from "./discover.js";
import { dockerTools } from "./docker.js";
import { databaseTools } from "./database.js";
import { systemTools } from "./system.js";
import { httpTools } from "./http.js";

export const allTools = [
  ...sshTools,
  ...discoverTools,
  ...dockerTools,
  ...databaseTools,
  ...systemTools,
  ...httpTools,
];

export function createToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  for (const tool of allTools) registry.register(tool);
  return registry;
}
