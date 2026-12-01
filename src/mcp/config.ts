import { version } from "../../package.json";
import { qoreDir as centralQoreDir, daemonSocketPath } from "../core/paths.js";

export function qoreDir(): string {
  return centralQoreDir();
}

export function socketPath(): string {
  return daemonSocketPath();
}

export type McpLogLevel = "debug" | "info" | "warn" | "error";

export interface McpConfig {
  socketPath: string;
  logLevel: McpLogLevel;
}

const LOG_LEVELS: McpLogLevel[] = ["debug", "info", "warn", "error"];
const LOG_PRIORITY: Record<McpLogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export function parseLogLevel(value: string | undefined): McpLogLevel {
  if (!value || !value.trim()) return "info";
  const normalized = value.trim().toLowerCase() as McpLogLevel;
  if (!LOG_LEVELS.includes(normalized)) {
    throw new Error(`Invalid QORE_LOG_LEVEL "${value}"; expected debug, info, warn, or error`);
  }
  return normalized;
}

export function getMcpConfig(): McpConfig {
  return {
    socketPath: daemonSocketPath(),
    logLevel: parseLogLevel(process.env.QORE_LOG_LEVEL),
  };
}

export interface McpLogger {
  debug: (message: string) => void;
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

/** Writes diagnostics to stderr only; stdout is reserved for JSON-RPC messages. */
export function createMcpLogger(level: McpLogLevel): McpLogger {
  const enabled = (candidate: McpLogLevel) => LOG_PRIORITY[candidate] >= LOG_PRIORITY[level];
  const write = (candidate: McpLogLevel, message: string) => {
    if (!enabled(candidate)) return;
    process.stderr.write(`[qore-mcp] [${candidate}] ${message}\n`);
  };
  return {
    debug: (message) => write("debug", message),
    info: (message) => write("info", message),
    warn: (message) => write("warn", message),
    error: (message) => write("error", message),
  };
}

export function getServerInfo(): { name: string; version: string } {
  return { name: "qore", version };
}

export function getClaudeDesktopConfig(): string {
  return `{
  "mcpServers": {
    "qore": {
      "command": "qore",
      "args": ["mcp"]
    }
  }
}`;
}

export function getCursorConfig(): string {
  return `{
  "mcp.servers": {
    "qore": {
      "command": "qore",
      "args": ["mcp"]
    }
  }
}`;
}

export function getWindsurfConfig(): string {
  return `{
  "mcpServers": {
    "qore": {
      "command": "qore",
      "args": ["mcp"]
    }
  }
}`;
}
