import { randomUUID } from "node:crypto";
import type { ConnectionConfig, ConnectionGroup } from "./types.js";
import { VaultClient } from "../../mcp/vault-client.js";
import type { QuickStatus } from "../connections/manager.js";

/**
 * Synchronous-read facade over the daemon vault used by the TUI. Reads come
 * from a refreshed cache; writes are serialized through the daemon and then
 * refresh that cache. The class intentionally does not implement password or
 * bundle operations synchronously — use the explicit async methods for those.
 */
export class RemoteVault {
  private connections: ConnectionConfig[] = [];
  private groups: ConnectionGroup[] = [];
  private unlocked = false;
  private writeQueue: Promise<void> = Promise.resolve();
  private connectionAliases = new Map<string, Promise<string>>();
  private groupAliases = new Map<string, Promise<string>>();
  lastError: string | null = null;

  constructor(readonly client: VaultClient = new VaultClient()) {}

  isUnlocked(): boolean {
    return this.unlocked;
  }

  async refresh(): Promise<void> {
    const status = await this.client.status();
    if (!("ok" in status) || !status.ok || status.locked) {
      this.markLocked();
      return;
    }
    this.unlocked = true;
    const [connections, groups] = await Promise.all([
      this.client.listConnections(),
      this.client.listGroups(),
    ]);
    if (!("error" in connections)) {
      this.connections = connections.connections.map((c) => ({ ...c, useTls: false } as ConnectionConfig));
    }
    if (!("error" in groups)) {
      this.groups = groups.groups;
    }
  }

  async unlock(password: string): Promise<{ ok: boolean; error?: string }> {
    const resp = await this.client.unlock(password);
    if (!resp.ok) return { ok: false, error: resp.message ?? resp.error ?? "Failed to unlock vault" };
    await this.refresh();
    return { ok: this.unlocked };
  }

  async init(password: string): Promise<{ ok: boolean; error?: string }> {
    const resp = await this.client.init(password);
    if (!resp.ok) return { ok: false, error: resp.message ?? resp.error ?? "Failed to initialize vault" };
    await this.refresh();
    return { ok: this.unlocked };
  }

  lock(): void {
    void this.client.lock().catch(() => {});
    this.markLocked();
  }

  markLocked(): void {
    this.unlocked = false;
    this.connections = [];
    this.groups = [];
  }

  getConnections(): ConnectionConfig[] {
    return this.unlocked ? this.connections : [];
  }

  getConnection(id: string): ConnectionConfig | undefined {
    return this.getConnections().find((c) => c.id === id);
  }

  getGroups(): ConnectionGroup[] {
    return this.unlocked ? this.groups : [];
  }

  getGroupConnections(groupId: string): ConnectionConfig[] {
    const group = this.groups.find((g) => g.id === groupId);
    if (!group) return [];
    return group.connectionIds
      .map((id) => this.connections.find((c) => c.id === id))
      .filter((c): c is ConnectionConfig => c !== undefined);
  }

  private enqueue(operation: () => Promise<void>): void {
    this.writeQueue = this.writeQueue
      .then(operation)
      .then(() => {
        this.lastError = null;
      })
      .then(() => this.refresh())
      .then(() => undefined)
      .catch((err) => {
        this.lastError = err instanceof Error ? err.message : String(err);
      });
  }

  async flushWrites(): Promise<void> {
    await this.writeQueue;
    if (this.lastError) throw new Error(this.lastError);
  }

  private resolveConnectionId(id: string): Promise<string> {
    return this.connectionAliases.get(id) ?? Promise.resolve(id);
  }

  private resolveGroupId(id: string): Promise<string> {
    return this.groupAliases.get(id) ?? Promise.resolve(id);
  }

  addConnection(config: Omit<ConnectionConfig, "id">): ConnectionConfig {
    const temporaryId = `pending-${randomUUID()}`;
    const pending = Promise.withResolvers<string>();
    this.connectionAliases.set(temporaryId, pending.promise);
    this.enqueue(async () => {
      try {
        const conn = await this.client.addConnection(config);
        pending.resolve(conn.id);
      } catch (err) {
        pending.reject(err);
        throw err;
      }
    });
    return { ...config, id: temporaryId };
  }

  updateConnection(id: string, updates: Partial<ConnectionConfig>): ConnectionConfig | undefined {
    const existing = this.getConnection(id);
    this.enqueue(async () => {
      await this.client.updateConnection(await this.resolveConnectionId(id), updates);
    });
    return existing ? { ...existing, ...updates, id } : undefined;
  }

  removeConnection(id: string): boolean {
    const existed = this.getConnection(id) !== undefined;
    this.enqueue(async () => {
      await this.client.removeConnection(await this.resolveConnectionId(id));
    });
    return existed;
  }

  addGroup(name: string): ConnectionGroup {
    const temporaryId = `pending-${randomUUID()}`;
    const pending = Promise.withResolvers<string>();
    this.groupAliases.set(temporaryId, pending.promise);
    this.enqueue(async () => {
      try {
        const group = await this.client.addGroup(name);
        pending.resolve(group.id);
      } catch (err) {
        pending.reject(err);
        throw err;
      }
    });
    return { id: temporaryId, name, connectionIds: [], createdAt: new Date().toISOString() };
  }

  removeGroup(id: string): boolean {
    const existed = this.groups.some((g) => g.id === id);
    this.enqueue(async () => {
      await this.client.removeGroup(await this.resolveGroupId(id));
    });
    return existed;
  }

  addToGroup(groupId: string, connectionId: string): boolean {
    this.enqueue(async () => {
      await this.client.addToGroup(await this.resolveGroupId(groupId), await this.resolveConnectionId(connectionId));
    });
    return true;
  }

  removeFromGroup(groupId: string, connectionId: string): boolean {
    this.enqueue(async () => {
      await this.client.removeFromGroup(await this.resolveGroupId(groupId), await this.resolveConnectionId(connectionId));
    });
    return true;
  }

  async getConnectionForEdit(idOrName: string): Promise<ConnectionConfig> {
    return this.client.getConnectionForEdit(await this.resolveConnectionId(idOrName));
  }

  async testConnection(idOrName: string): Promise<QuickStatus> {
    return this.client.testConnection(await this.resolveConnectionId(idOrName));
  }

  async changePasswordAsync(oldPassword: string, newPassword: string): Promise<boolean> {
    return this.client.changePassword(oldPassword, newPassword);
  }

  async exportConnectionsAsync(password: string): Promise<string> {
    return this.client.exportConnections(password);
  }

  async importConnectionsAsync(bundle: string, password: string): Promise<number> {
    const count = await this.client.importConnections(bundle, password);
    await this.refresh();
    return count;
  }

  changePassword(): boolean {
    return false;
  }

  exportConnections(): string {
    throw new Error("Use exportConnectionsAsync with a daemon-backed vault");
  }

  importConnections(): number {
    throw new Error("Use importConnectionsAsync with a daemon-backed vault");
  }
}

export function isRemoteVault(value: unknown): value is RemoteVault {
  return value instanceof RemoteVault;
}
