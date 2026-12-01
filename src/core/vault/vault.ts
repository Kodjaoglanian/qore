import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync, copyFileSync, renameSync, readdirSync, openSync, fsyncSync, closeSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { deriveKey, encrypt, decrypt, generateSalt, zeroKey, type EncryptedPayload } from "./crypto.js";
import type { ConnectionConfig, ConnectionGroup, VaultData, VaultMeta } from "./types.js";
import { qoreDir } from "../paths.js";

function vaultFile(): string { return join(qoreDir(), "vault.enc"); }
function metaFile(): string { return join(qoreDir(), "vault.meta.json"); }
function backupDir(): string { return join(qoreDir(), "backups"); }
function guardDir(): string { return join(qoreDir(), ".update-guard"); }
const MAX_BACKUPS = 5;

const VAULT_VERSION = 1;

function tryRestoreFromGuard(): void {
  const gd = guardDir();
  const vf = vaultFile();
  const mf = metaFile();
  const guardVault = join(gd, "vault.enc");
  const guardMeta = join(gd, "vault.meta.json");
  if (!existsSync(vf) && existsSync(guardVault) && existsSync(guardMeta)) {
    try {
      const dir = qoreDir();
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      copyFileSync(guardVault, vf);
      copyFileSync(guardMeta, mf);
    } catch {}
  }
}

export class Vault {
  private key: Buffer | null = null;
  private data: VaultData = { connections: [] };

  static isInitialized(): boolean {
    tryRestoreFromGuard();
    return existsSync(vaultFile()) && existsSync(metaFile());
  }

  static init(password: string): Vault {
    if (Vault.isInitialized()) {
      throw new Error("Vault already exists. Use Vault.unlock() instead. Call Vault.forceInit() to overwrite after backup.");
    }
    ensureDir();
    const vault = new Vault();
    const salt = generateSalt();
    vault.key = deriveKey(password, salt);
    vault.data = { connections: [] };
    vault.save(salt);
    return vault;
  }

  static forceInit(password: string): Vault {
    if (Vault.isInitialized()) {
      backupVault();
    }
    ensureDir();
    const vault = new Vault();
    const salt = generateSalt();
    vault.key = deriveKey(password, salt);
    vault.data = { connections: [] };
    vault.save(salt);
    return vault;
  }

  static unlock(password: string): Vault | null {
    if (!Vault.isInitialized()) return null;
    const vault = new Vault();
    const meta = vault.readMeta();
    const key = deriveKey(password, Buffer.from(meta.salt, "base64"));
    try {
      const payload = vault.readEncrypted();
      const json = decrypt(payload, key);
      vault.data = JSON.parse(json);
      if (!vault.data.groups) vault.data.groups = [];
      vault.key = key;
      return vault;
    } catch {
      zeroKey(key);
      return null;
    }
  }

  isUnlocked(): boolean {
    return this.key !== null;
  }

  lock(): void {
    if (this.key) {
      zeroKey(this.key);
      this.key = null;
    }
    zeroSecretBuffers(this.data);
    this.data = { connections: [], groups: [] };
  }

  getConnections(): ConnectionConfig[] {
    if (!this.isUnlocked()) return [];
    return this.data.connections;
  }

  getConnection(id: string): ConnectionConfig | undefined {
    if (!this.isUnlocked()) return undefined;
    return this.data.connections.find((c) => c.id === id);
  }

  addConnection(config: Omit<ConnectionConfig, "id">): ConnectionConfig {
    this.assertUnlocked();
    const conn: ConnectionConfig = { ...config, id: randomUUID() };
    this.data.connections.push(conn);
    this.save();
    return conn;
  }

  updateConnection(id: string, updates: Partial<ConnectionConfig>): ConnectionConfig | undefined {
    this.assertUnlocked();
    const idx = this.data.connections.findIndex((c) => c.id === id);
    if (idx === -1) return undefined;
    this.data.connections[idx] = { ...this.data.connections[idx], ...updates, id };
    this.save();
    return this.data.connections[idx];
  }

  removeConnection(id: string): boolean {
    this.assertUnlocked();
    const before = this.data.connections.length;
    this.data.connections = this.data.connections.filter((c) => c.id !== id);
    const removed = this.data.connections.length < before;
    if (removed) {
      if (this.data.groups) {
        for (const g of this.data.groups) {
          g.connectionIds = g.connectionIds.filter((cid) => cid !== id);
        }
      }
      this.save();
    }
    return removed;
  }

  getGroups(): ConnectionGroup[] {
    if (!this.isUnlocked()) return [];
    return this.data.groups ?? [];
  }

  addGroup(name: string): ConnectionGroup {
    this.assertUnlocked();
    if (!this.data.groups) this.data.groups = [];
    const group: ConnectionGroup = {
      id: randomUUID(),
      name,
      connectionIds: [],
      createdAt: new Date().toISOString(),
    };
    this.data.groups.push(group);
    this.save();
    return group;
  }

  removeGroup(id: string): boolean {
    this.assertUnlocked();
    if (!this.data.groups) return false;
    const before = this.data.groups.length;
    this.data.groups = this.data.groups.filter((g) => g.id !== id);
    const removed = this.data.groups.length < before;
    if (removed) this.save();
    return removed;
  }

  addToGroup(groupId: string, connectionId: string): boolean {
    this.assertUnlocked();
    if (!this.data.groups) return false;
    const g = this.data.groups.find((g) => g.id === groupId);
    if (!g) return false;
    if (g.connectionIds.includes(connectionId)) return false;
    g.connectionIds.push(connectionId);
    this.save();
    return true;
  }

  removeFromGroup(groupId: string, connectionId: string): boolean {
    this.assertUnlocked();
    if (!this.data.groups) return false;
    const g = this.data.groups.find((g) => g.id === groupId);
    if (!g) return false;
    const before = g.connectionIds.length;
    g.connectionIds = g.connectionIds.filter((cid) => cid !== connectionId);
    const removed = g.connectionIds.length < before;
    if (removed) this.save();
    return removed;
  }

  getGroupConnections(groupId: string): ConnectionConfig[] {
    this.assertUnlocked();
    if (!this.data.groups) return [];
    const g = this.data.groups.find((g) => g.id === groupId);
    if (!g) return [];
    return g.connectionIds
      .map((cid) => this.data.connections.find((c) => c.id === cid))
      .filter((c): c is ConnectionConfig => c !== undefined);
  }

  changePassword(oldPassword: string, newPassword: string): boolean {
    if (!this.key) return false;
    const meta = this.readMeta();
    const oldKey = deriveKey(oldPassword, Buffer.from(meta.salt, "base64"));
    if (!oldKey.equals(this.key)) {
      zeroKey(oldKey);
      return false;
    }
    zeroKey(oldKey);
    const newSalt = generateSalt();
    const newKey = deriveKey(newPassword, newSalt);
    zeroKey(this.key);
    this.key = newKey;
    this.save(newSalt);
    return true;
  }

  exportConnections(password: string): string {
    const salt = generateSalt();
    const key = deriveKey(password, salt);
    const json = JSON.stringify({
      version: VAULT_VERSION,
      exportedAt: new Date().toISOString(),
      connections: this.data.connections,
    });
    const payload = encrypt(json, key);
    const bundle = Buffer.concat([
      Buffer.from("QOREX1\n"),
      salt,
      payload.nonce,
      payload.tag,
      payload.ciphertext,
    ]);
    zeroKey(key);
    return bundle.toString("base64");
  }

  importConnections(bundle: string, password: string): number {
    const raw = Buffer.from(bundle.trim(), "base64");
    const magic = raw.subarray(0, 7).toString("utf8");
    if (magic !== "QOREX1\n") {
      throw new Error("Invalid bundle format");
    }
    const salt = raw.subarray(7, 23);
    const nonce = raw.subarray(23, 35);
    const tag = raw.subarray(35, 51);
    const ciphertext = raw.subarray(51);
    const key = deriveKey(password, salt);
    try {
      const json = decrypt({ ciphertext: Buffer.from(ciphertext), nonce: Buffer.from(nonce), tag: Buffer.from(tag) }, key);
      const data = JSON.parse(json);
      if (!data.connections || !Array.isArray(data.connections)) {
        throw new Error("Invalid bundle content");
      }
      let added = 0;
      for (const conn of data.connections) {
        if (conn.id && conn.type && conn.host) {
          const existing = this.data.connections.find((c) => c.id === conn.id);
          if (existing) {
            Object.assign(existing, conn);
          } else {
            this.data.connections.push(conn);
          }
          added++;
        }
      }
      if (added > 0) this.save();
      zeroKey(key);
      return added;
    } catch (err) {
      zeroKey(key);
      throw new Error("Failed to decrypt bundle: wrong password or corrupted data");
    }
  }

  private save(saltOverride?: Buffer): void {
    if (!this.key) throw new Error("Vault is locked");
    const vf = vaultFile();
    const mf = metaFile();
    if (existsSync(vf)) {
      backupVault();
    }
    const salt = saltOverride ?? this.readMetaSalt();
    const json = JSON.stringify(this.data);
    const payload = encrypt(json, this.key);
    atomicWriteFile(vf, Buffer.concat([payload.nonce, payload.tag, payload.ciphertext]));
    const existingMeta = existsSync(mf) ? this.readMeta() : null;
    const meta: VaultMeta = {
      version: VAULT_VERSION,
      salt: salt.toString("base64"),
      nonce: payload.nonce.toString("base64"),
      createdAt: existingMeta?.createdAt ?? new Date().toISOString(),
    };
    atomicWriteFile(mf, JSON.stringify(meta, null, 2));
  }

  private assertUnlocked(): void {
    if (!this.key) throw new Error("Vault is locked");
  }

  private readMeta(): VaultMeta {
    return JSON.parse(readFileSync(metaFile(), "utf8"));
  }

  private readMetaSalt(): Buffer {
    return Buffer.from(this.readMeta().salt, "base64");
  }

  private readEncrypted(): EncryptedPayload {
    const raw = readFileSync(vaultFile());
    const nonce = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    return { ciphertext: Buffer.from(ciphertext), nonce: Buffer.from(nonce), tag: Buffer.from(tag) };
  }
}

function zeroSecretBuffers(value: unknown, seen = new Set<object>()): void {
  if (!value || typeof value !== "object") return;
  if (seen.has(value as object)) return;
  seen.add(value as object);
  if (Buffer.isBuffer(value)) {
    value.fill(0);
    return;
  }
  for (const child of Object.values(value as Record<string, unknown>)) {
    zeroSecretBuffers(child, seen);
  }
}

function fsyncDirectory(filePath: string): void {
  try {
    const fd = openSync(dirname(filePath), "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } catch {}
}

function atomicWriteFile(filePath: string, data: string | Buffer): void {
  const tmp = `${filePath}.tmp`;
  let fd: number | null = null;
  try {
    fd = openSync(tmp, "w", 0o600);
    writeFileSync(fd, data);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
    chmodSync(filePath, 0o600);
    fsyncDirectory(filePath);
  } catch (err) {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch {}
    throw err;
  }
}

function ensureDir(): void {
  const dir = qoreDir();
  const bd = backupDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o700);
  }
  if (!existsSync(bd)) {
    mkdirSync(bd, { recursive: true });
    chmodSync(bd, 0o700);
  }
}

function backupVault(): void {
  const vf = vaultFile();
  const mf = metaFile();
  const bd = backupDir();
  if (!existsSync(vf) || !existsSync(mf)) return;
  ensureDir();
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const prefix = `vault-${ts}`;
  copyFileSync(vf, join(bd, `${prefix}.enc`));
  copyFileSync(mf, join(bd, `${prefix}.meta.json`));
  pruneBackups();
}

function pruneBackups(): void {
  const bd = backupDir();
  if (!existsSync(bd)) return;
  const files = readdirSync(bd)
    .filter(f => f.startsWith("vault-") && f.endsWith(".enc"))
    .sort()
    .reverse();
  for (const file of files.slice(MAX_BACKUPS)) {
    const base = file.replace(/\.enc$/, "");
    try {
      const fs = require("node:fs");
      fs.unlinkSync(join(bd, file));
      fs.unlinkSync(join(bd, `${base}.meta.json`));
    } catch {}
  }
}

export function listBackups(): { vault: string; meta: string; date: Date }[] {
  const bd = backupDir();
  if (!existsSync(bd)) return [];
  const files = readdirSync(bd)
    .filter(f => f.startsWith("vault-") && f.endsWith(".enc"))
    .sort()
    .reverse();
  return files.map(f => {
    const meta = f.replace(/\.enc$/, ".meta.json");
    const dateStr = f.replace(/^vault-/, "").replace(/\.enc$/, "").replace(/-/g, ":").replace(/:(\d{2})$/, ".\$1");
    return { vault: join(bd, f), meta: join(bd, meta), date: new Date(dateStr) };
  });
}

export function restoreBackup(vaultPath: string, metaPath: string): boolean {
  if (!existsSync(vaultPath) || !existsSync(metaPath)) return false;
  backupVault();
  const vf = vaultFile();
  const mf = metaFile();
  copyFileSync(vaultPath, vf);
  copyFileSync(metaPath, mf);
  chmodSync(vf, 0o600);
  chmodSync(mf, 0o600);
  return true;
}
