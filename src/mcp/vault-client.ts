import { existsSync } from "node:fs";
import type { ConnectionConfig, ConnectionGroup } from "../core/vault/types.js";
import { daemonSocketPath, daemonTokenPath, vaultSocketPath, vaultTokenPath } from "../core/paths.js";
import { LineSocketClient } from "../core/socket/client.js";

export const DAEMON_STOPPED_MESSAGE = 'qore daemon is not running — start it with "systemctl --user start qore" (or run "qore daemon")';
export const VAULT_LOCKED_MESSAGE = 'Vault locked — run "qore unlock"';

function readErrorMessage(error: string, connectionName?: string): string {
  if (error === "vault_locked") return VAULT_LOCKED_MESSAGE;
  if (error === "unauthorized") return "Vault socket authentication failed — restart qore and the MCP client";
  if (error === "connection_not_found") return connectionName ? `Connection "${connectionName}" not found` : "Connection not found";
  if (error === "socket_unreachable" || error === "socket_closed" || error === "timeout") return DAEMON_STOPPED_MESSAGE;
  return `Vault socket error: ${error}`;
}

export function vaultErrorMessage(error: string, connectionName?: string): string {
  return readErrorMessage(error, connectionName);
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

export interface VaultErrorResponse {
  error: string;
  message?: string;
}

export interface DaemonStatusResponse {
  ok: true;
  vault: "locked" | "unlocked";
  locked: boolean;
  version: string;
  pid: number;
  uptime: number;
  peerUidVerified?: boolean;
}

function daemonClient(): LineSocketClient {
  return new LineSocketClient({ socketPath: daemonSocketPath(), tokenPath: daemonTokenPath() });
}

function legacyClient(): LineSocketClient {
  return new LineSocketClient({ socketPath: vaultSocketPath(), tokenPath: vaultTokenPath() });
}

function canFallbackToLegacy(resp: any): boolean {
  if (!resp || typeof resp !== "object") return false;
  if (resp.error === "socket_unreachable" || resp.error === "socket_closed" || resp.error === "timeout") return true;
  if (resp.error === "unauthorized" && !existsSync(daemonTokenPath()) && existsSync(vaultTokenPath())) return true;
  return false;
}

/**
 * Client for the secretless vault broker protocol. It prefers the session
 * daemon and falls back to a standalone TUI bridge only when no daemon socket
 * is reachable, preserving the single-writer model whenever the daemon exists.
 */
export class VaultClient {
  async request(op: string, extra?: Record<string, unknown>): Promise<any> {
    const daemon = daemonClient();
    const resp = await daemon.request(op, extra);
    if (!canFallbackToLegacy(resp)) return resp;
    return legacyClient().request(op, extra);
  }

  /** Daemon-only request: CLI lock/unlock/status must not silently target a TUI bridge. */
  async daemonRequest(op: string, extra?: Record<string, unknown>): Promise<any> {
    return daemonClient().request(op, extra);
  }

  async ping(): Promise<boolean> {
    const resp = await this.request("ping");
    return resp.ok === true && resp.vault === "unlocked";
  }

  async status(): Promise<DaemonStatusResponse | VaultErrorResponse> {
    return this.daemonRequest("status");
  }

  async unlock(password: string): Promise<{ ok?: boolean; error?: string; message?: string }> {
    return this.daemonRequest("unlock", { password });
  }

  init(password: string): Promise<{ ok?: boolean; error?: string; message?: string }> {
    return this.daemonRequest("init", { password });
  }

  lock(): Promise<{ ok?: boolean; error?: string; message?: string }> {
    return this.daemonRequest("lock");
  }

  async listConnections(): Promise<VaultListResponse | VaultErrorResponse> {
    return this.request("list_connections");
  }

  async listGroups(): Promise<{ groups: ConnectionGroup[] } | VaultErrorResponse> {
    return this.request("list_groups");
  }

  async exec(tool: string, args: Record<string, unknown>): Promise<string> {
    const resp = await this.request("exec", { tool, args });
    if ("error" in resp) {
      throw new Error(resp.message ?? readErrorMessage(resp.error));
    }
    return String(resp.result ?? "");
  }

  async testConnection(idOrName: string): Promise<{ online: boolean; info: string; latency?: number }> {
    const resp = await this.request("test_connection", { connection: idOrName });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error, idOrName));
    return resp.status;
  }

  async getConnectionForEdit(idOrName: string): Promise<ConnectionConfig> {
    const resp = await this.request("get_connection_for_edit", { connection: idOrName });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error, idOrName));
    return resp.config as ConnectionConfig;
  }

  async addConnection(config: Omit<ConnectionConfig, "id">): Promise<VaultListResponse["connections"][number]> {
    const resp = await this.request("add_connection", { config });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error));
    return resp.connection;
  }

  async updateConnection(id: string, updates: Partial<ConnectionConfig>): Promise<void> {
    const resp = await this.request("update_connection", { connectionId: id, updates });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error));
  }

  async removeConnection(id: string): Promise<boolean> {
    const resp = await this.request("remove_connection", { connectionId: id });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error));
    return resp.removed === true;
  }

  async addGroup(name: string): Promise<ConnectionGroup> {
    const resp = await this.request("add_group", { name });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error));
    return resp.group;
  }

  async removeGroup(id: string): Promise<boolean> {
    const resp = await this.request("remove_group", { groupId: id });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error));
    return resp.removed === true;
  }

  async addToGroup(groupId: string, connectionId: string): Promise<boolean> {
    const resp = await this.request("add_to_group", { groupId, connectionId });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error));
    return resp.added === true;
  }

  async removeFromGroup(groupId: string, connectionId: string): Promise<boolean> {
    const resp = await this.request("remove_from_group", { groupId, connectionId });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error));
    return resp.removed === true;
  }

  async changePassword(oldPassword: string, newPassword: string): Promise<boolean> {
    const resp = await this.request("change_password", { oldPassword, newPassword });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error));
    return resp.ok === true;
  }

  async exportConnections(password: string): Promise<string> {
    const resp = await this.request("export_connections", { password });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error));
    return String(resp.bundle ?? "");
  }

  async importConnections(bundle: string, password: string): Promise<number> {
    const resp = await this.request("import_connections", { bundle, password });
    if ("error" in resp) throw new Error(resp.message ?? readErrorMessage(resp.error));
    return Number(resp.count ?? 0);
  }
}

export { daemonSocketPath as socketPath, daemonTokenPath as tokenPath };
