import type { ConnectionConfig, ConnectionGroup } from "./types.js";
import type { VaultBroker } from "./broker.js";
import { getManager, type QuickStatus } from "../connections/manager.js";
import type { SocketRequestContext } from "../socket/server.js";

export interface VaultSocketHandlerOptions {
  broker: VaultBroker;
  version: string;
  executeTool?: (tool: string, args: Record<string, unknown>) => Promise<string>;
  onLockedAccess?: (op: string) => void;
  onLock?: () => void;
}

const LOCKED_MESSAGE = 'Vault locked — run "qore unlock"';
const SECRET_KEY_RE = /^(password|privatekey|passphrase|apikey|apisecret|token|secret|connectionstring)$/i;

export function connectionMetadata(conn: ConnectionConfig): Record<string, unknown> {
  return {
    id: conn.id,
    name: conn.name,
    type: conn.type,
    host: conn.host,
    port: conn.port,
  };
}

function collectSecretValues(connections: ConnectionConfig[]): string[] {
  const values = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && value.length > 0) values.add(value);
  };
  for (const conn of connections) {
    add(conn.password);
    add(conn.apiKey);
    add(conn.apiSecret);
    for (const [key, value] of Object.entries(conn.extra ?? {})) {
      if (SECRET_KEY_RE.test(key)) add(value);
    }
  }
  return Array.from(values).sort((a, b) => b.length - a.length);
}

export function redactSecrets(input: string, connections: ConnectionConfig[]): string {
  let out = input;
  for (const secret of collectSecretValues(connections)) {
    out = out.split(secret).join("[redacted]");
  }
  return out;
}

function errorResponse(error: string, message: string): Record<string, unknown> {
  return { error, message };
}

function findConnection(vault: ReturnType<VaultBroker["requireVault"]>, req: any): ConnectionConfig | undefined {
  // req.id is the protocol correlation id, never a connection identifier.
  if (typeof req.connection === "string") {
    return vault.getConnection(req.connection) ?? vault.getConnections().find((c) => c.name === req.connection);
  }
  if (typeof req.connectionId === "string") return vault.getConnection(req.connectionId);
  if (typeof req.connectionName === "string") return vault.getConnections().find((c) => c.name === req.connectionName);
  return undefined;
}

export function createVaultSocketHandler(opts: VaultSocketHandlerOptions) {
  const startedAt = Date.now();

  const locked = (op: string) => {
    if (op === "exec" || op === "list_connections") opts.onLockedAccess?.(op);
    return errorResponse("vault_locked", LOCKED_MESSAGE);
  };

  return async function handleVaultRequest(req: any, ctx: SocketRequestContext): Promise<Record<string, unknown>> {
    const op = typeof req.op === "string" ? req.op : "";

    switch (op) {
      case "status":
        return {
          ok: true,
          vault: opts.broker.isUnlocked() ? "unlocked" : "locked",
          locked: !opts.broker.isUnlocked(),
          version: opts.version,
          pid: process.pid,
          uptime: Math.floor((Date.now() - startedAt) / 1000),
          peerUidVerified: ctx.peerUidVerified,
        };

      case "init": {
        if (typeof req.password !== "string" || req.password.length === 0) {
          return errorResponse("invalid_request", "Missing password");
        }
        try {
          opts.broker.init(req.password);
          return { ok: true };
        } catch (err) {
          return errorResponse("init_failed", err instanceof Error ? err.message : "Failed to initialize vault");
        }
      }

      case "unlock": {
        if (typeof req.password !== "string" || req.password.length === 0) {
          return errorResponse("invalid_request", "Missing password");
        }
        const result = opts.broker.unlock(req.password);
        if (!result.ok) {
          const message = result.error === "invalid_password"
            ? "Invalid master password"
            : result.error === "vault_not_initialized"
              ? "Vault is not initialized — create it in the qore TUI first"
              : "Failed to unlock vault";
          return errorResponse(result.error, message);
        }
        return { ok: true, vault: "unlocked" };
      }

      case "lock":
        opts.broker.lock();
        opts.onLock?.();
        return { ok: true, vault: "locked" };
    }

    if (!opts.broker.isUnlocked()) return locked(op);
    const vault = opts.broker.requireVault();

    switch (op) {
      case "ping":
        return { ok: true, vault: "unlocked" };

      case "list_connections":
        return { ok: true, connections: vault.getConnections().map(connectionMetadata) };

      case "exec": {
        if (!opts.executeTool) return errorResponse("unsupported_op", "Tool execution is not available on this socket");
        if (typeof req.tool !== "string" || !req.tool) return errorResponse("invalid_request", "Missing tool");
        const args = req.args && typeof req.args === "object" && !Array.isArray(req.args)
          ? req.args as Record<string, unknown>
          : {};
        try {
          const result = await opts.executeTool(req.tool, args);
          return { ok: true, result: redactSecrets(result, vault.getConnections()) };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return errorResponse("exec_failed", redactSecrets(message, vault.getConnections()));
        }
      }

      case "test_connection": {
        const conn = findConnection(vault, req);
        if (!conn) return errorResponse("connection_not_found", "Connection not found");
        const manager = getManager(conn.type);
        if (!manager) return errorResponse("unsupported_connection", `No manager for type: ${conn.type}`);
        const started = Date.now();
        try {
          let status: QuickStatus;
          if (manager.quickStatus) {
            status = await manager.quickStatus(conn);
          } else {
            const online = await manager.testConnection(conn);
            status = { online, info: online ? "Connected" : "Connection failed" };
          }
          return {
            ok: true,
            status: {
              online: status.online,
              info: redactSecrets(status.info, vault.getConnections()),
              latency: status.latency ?? Date.now() - started,
            },
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return errorResponse("test_failed", redactSecrets(message, vault.getConnections()));
        }
      }

      case "add_connection": {
        if (!req.config || typeof req.config !== "object" || Array.isArray(req.config)) {
          return errorResponse("invalid_request", "Missing connection config");
        }
        try {
          const conn = vault.addConnection(req.config as Omit<ConnectionConfig, "id">);
          return { ok: true, connection: connectionMetadata(conn) };
        } catch (err) {
          return errorResponse("write_failed", err instanceof Error ? err.message : "Failed to add connection");
        }
      }

      case "update_connection": {
        if (typeof req.connectionId !== "string" || !req.updates || typeof req.updates !== "object" || Array.isArray(req.updates)) {
          return errorResponse("invalid_request", "Missing connection id or updates");
        }
        const conn = vault.updateConnection(req.connectionId, req.updates as Partial<ConnectionConfig>);
        if (!conn) return errorResponse("connection_not_found", "Connection not found");
        return { ok: true, connection: connectionMetadata(conn) };
      }

      case "remove_connection": {
        if (typeof req.connectionId !== "string") return errorResponse("invalid_request", "Missing connection id");
        return { ok: true, removed: vault.removeConnection(req.connectionId) };
      }

      case "get_connection_for_edit": {
        // Deliberate TUI-only escape hatch: the socket cannot cryptographically
        // distinguish qore's interactive UI from another process owned by the
        // same user. It is documented as a trusted same-user exception.
        const conn = findConnection(vault, req);
        if (!conn) return errorResponse("connection_not_found", "Connection not found");
        return { ok: true, config: conn };
      }

      case "list_groups":
        return { ok: true, groups: vault.getGroups() };

      case "add_group": {
        if (typeof req.name !== "string" || !req.name) return errorResponse("invalid_request", "Missing group name");
        const group = vault.addGroup(req.name);
        return { ok: true, group };
      }

      case "remove_group": {
        if (typeof req.groupId !== "string") return errorResponse("invalid_request", "Missing group id");
        return { ok: true, removed: vault.removeGroup(req.groupId) };
      }

      case "add_to_group": {
        if (typeof req.groupId !== "string" || typeof req.connectionId !== "string") {
          return errorResponse("invalid_request", "Missing group or connection id");
        }
        return { ok: true, added: vault.addToGroup(req.groupId, req.connectionId) };
      }

      case "remove_from_group": {
        if (typeof req.groupId !== "string" || typeof req.connectionId !== "string") {
          return errorResponse("invalid_request", "Missing group or connection id");
        }
        return { ok: true, removed: vault.removeFromGroup(req.groupId, req.connectionId) };
      }

      case "change_password": {
        if (typeof req.oldPassword !== "string" || typeof req.newPassword !== "string") {
          return errorResponse("invalid_request", "Missing current or new password");
        }
        const changed = vault.changePassword(req.oldPassword, req.newPassword);
        return changed ? { ok: true } : errorResponse("invalid_password", "Invalid current master password");
      }

      case "export_connections": {
        if (typeof req.password !== "string" || req.password.length === 0) {
          return errorResponse("invalid_request", "Missing export password");
        }
        return { ok: true, bundle: vault.exportConnections(req.password) };
      }

      case "import_connections": {
        if (typeof req.bundle !== "string" || typeof req.password !== "string") {
          return errorResponse("invalid_request", "Missing bundle or password");
        }
        try {
          return { ok: true, count: vault.importConnections(req.bundle, req.password) };
        } catch (err) {
          return errorResponse("import_failed", err instanceof Error ? err.message : "Import failed");
        }
      }

      default:
        return errorResponse("unknown_op", `Unknown operation: ${op}`);
    }
  };
}
