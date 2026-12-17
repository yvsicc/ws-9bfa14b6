import { safeStorage } from "electron";
import type { Store } from "../store";

/**
 * Small secrets (sign-in token, device private key, team keys), encrypted with the OS keychain
 * through Electron's safeStorage. Falls back to plain storage only where the OS has no keychain.
 */
export class Vault {
  constructor(private store: Store) {}

  private get encrypted() {
    // Automated tests run without the keychain so they never wait on a system prompt.
    if (process.env.ADAPT_NO_KEYCHAIN === "1") return false;
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  get<T>(name: string): T | null {
    const v = this.store.getSetting<{ enc: boolean; data: string } | null>(`vault:${name}`, null);
    if (!v) return null;
    try {
      const text = v.enc ? safeStorage.decryptString(Buffer.from(v.data, "base64")) : Buffer.from(v.data, "base64").toString("utf8");
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }

  set(name: string, value: unknown) {
    const text = JSON.stringify(value);
    const enc = this.encrypted;
    const data = enc ? safeStorage.encryptString(text).toString("base64") : Buffer.from(text, "utf8").toString("base64");
    this.store.setSetting(`vault:${name}`, { enc, data });
  }

  delete(name: string) {
    this.store.deleteSettingsWithPrefix(`vault:${name}`);
  }
}
