import { Vault } from "./vault.js";

export type VaultUnlockResult =
  | { ok: true }
  | { ok: false; error: "vault_not_initialized" | "invalid_password" | "unlock_failed" };

/** Mutable owner for the process-local vault instance used by socket servers. */
export class VaultBroker {
  private vault: Vault | null;

  constructor(initialVault?: Vault | null) {
    this.vault = initialVault ?? null;
  }

  isUnlocked(): boolean {
    return this.vault?.isUnlocked() === true;
  }

  init(password: string): Vault {
    if (this.isUnlocked()) throw new Error("Vault already unlocked");
    this.vault = Vault.init(password);
    return this.vault;
  }

  unlock(password: string): VaultUnlockResult {
    if (this.isUnlocked()) return { ok: true };
    if (!Vault.isInitialized()) return { ok: false, error: "vault_not_initialized" };
    try {
      const unlocked = Vault.unlock(password);
      if (!unlocked) return { ok: false, error: "invalid_password" };
      this.vault = unlocked;
      return { ok: true };
    } catch {
      return { ok: false, error: "unlock_failed" };
    }
  }

  lock(): void {
    if (this.vault) this.vault.lock();
    this.vault = null;
  }

  requireVault(): Vault {
    if (!this.vault || !this.vault.isUnlocked()) throw new Error("Vault is locked");
    return this.vault;
  }

  current(): Vault | null {
    return this.vault;
  }
}
