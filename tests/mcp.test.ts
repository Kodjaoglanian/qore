import { describe, it, expect, mock, afterEach } from "bun:test";
import { version as packageVersion } from "../package.json";
import { getServerInfo, getMcpConfig, parseLogLevel } from "../src/mcp/config.js";
import { ToolRegistry } from "../src/mcp/registry.js";

afterEach(() => {
  mock.restore();
  delete process.env.QORE_SOCKET_PATH;
  delete process.env.QORE_LOG_LEVEL;
});

describe("MCP configuration", () => {
  it("reports the real package version", () => {
    expect(getServerInfo()).toEqual({ name: "qore", version: packageVersion });
  });

  it("uses QORE_SOCKET_PATH and validates QORE_LOG_LEVEL", () => {
    process.env.QORE_SOCKET_PATH = "/tmp/qore-test-custom.sock";
    process.env.QORE_LOG_LEVEL = "debug";
    expect(getMcpConfig()).toEqual({ socketPath: "/tmp/qore-test-custom.sock", logLevel: "debug" });

    expect(parseLogLevel(undefined)).toBe("info");
    expect(parseLogLevel("WARN")).toBe("warn");
    expect(() => parseLogLevel("verbose")).toThrow(/Invalid QORE_LOG_LEVEL/);
  });
});

describe("MCP tools", () => {
  it("lists tools and executes a vault-backed call with a mocked vault client", async () => {
    mock.module("../src/mcp/vault-client.js", () => ({
      VaultClient: class {
        async listConnections() {
          return {
            connections: [
              { id: "1", name: "prod-ssh", type: "ssh", host: "example.internal", port: 22 },
              { id: "2", name: "prod-db", type: "postgres", host: "db.internal", port: 5432 },
            ],
          };
        }
        async getConnection() {
          return { error: "connection_not_found" };
        }
      },
      vaultErrorMessage: (error: string) => `mocked: ${error}`,
    }));

    const { sshTools } = await import("../src/mcp/tools/ssh.js");
    const registry = new ToolRegistry();
    for (const tool of sshTools) registry.register(tool);

    const listed = registry.list();
    expect(listed.map((tool) => tool.name)).toContain("ssh_list_connections");
    expect(listed.map((tool) => tool.name)).toContain("ssh_exec");

    const result = await registry.call("ssh_list_connections", {});
    expect(result).toContain("SSH Connections (1)");
    expect(result).toContain("prod-ssh → example.internal:22");
    expect(result).not.toContain("prod-db");
  });
});
