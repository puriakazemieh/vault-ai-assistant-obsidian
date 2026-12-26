import type { App } from "obsidian";
import type { VaultAiMemorySettings } from "./types";

const SECRET_ID = "vault-ai-memory-api-key";

interface SecretStorageLike {
  getSecret(id: string): string | null;
  setSecret(id: string, value: string): void;
  deleteSecret?(id: string): void;
}

function getSecretStorage(app: App): SecretStorageLike | null {
  const candidate = (app as unknown as { secretStorage?: unknown }).secretStorage;
  if (
    candidate &&
    typeof candidate === "object" &&
    typeof (candidate as SecretStorageLike).getSecret === "function" &&
    typeof (candidate as SecretStorageLike).setSecret === "function"
  ) {
    return candidate as SecretStorageLike;
  }
  return null;
}

export function isSecureStorageAvailable(app: App): boolean {
  return getSecretStorage(app) !== null;
}

export function readApiKey(app: App, settings: VaultAiMemorySettings): string {
  if (settings.useSecretStorage) {
    const storage = getSecretStorage(app);
    if (storage) {
      const secret = storage.getSecret(SECRET_ID);
      if (typeof secret === "string" && secret.trim()) {
        return secret.trim();
      }
    }
  }
  return settings.apiKey.trim();
}

export function writeApiKey(app: App, settings: VaultAiMemorySettings, key: string): { storedSecurely: boolean } {
  const trimmed = key.trim();
  if (settings.useSecretStorage) {
    const storage = getSecretStorage(app);
    if (storage) {
      storage.setSecret(SECRET_ID, trimmed);
      settings.apiKey = "";
      return { storedSecurely: true };
    }
  }
  settings.apiKey = trimmed;
  return { storedSecurely: false };
}

export function clearApiKey(app: App, settings: VaultAiMemorySettings): void {
  const storage = getSecretStorage(app);
  if (storage) {
    if (typeof storage.deleteSecret === "function") {
      storage.deleteSecret(SECRET_ID);
    } else {
      storage.setSecret(SECRET_ID, "");
    }
  }
  settings.apiKey = "";
}
