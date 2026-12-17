import { readDocument } from "../postgres-store.js";
/**
 * Encrypted Git Credential Storage & Management.
 *
 * Persists in `./.data/credentials.json`.
 *
 * Guarantees:
 *  - Sensitive Personal Access Tokens (PATs) are AES-256-GCM encrypted at rest.
 *  - Zero credential leakage: API contracts never expose raw tokens or encrypted blocks.
 *  - Only masked summaries (e.g. "ghp_••••••••1234") are returned to the user interface.
 *  - Decryption is strictly scoped to internal Git operations.
 */

import { AtomicJson } from "../atomic-json.js";
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  GitCredentialProvider,
  GitCredentialRecord,
  GitCredentialSummary,
  IsoTimestamp,
} from "@ai-review/core";
import { getMasterEncryptionKey, encryptSecret, decryptSecret, maskToken } from "./crypto-utils.js";

interface CredentialsFileSchema {
  credentials: Record<string, GitCredentialRecord>; // key: `${userId}:${provider}`
}

export class CredentialStore {
  private readonly filePath: string;
  private readonly dirPath: string;
  private credentials: Record<string, GitCredentialRecord> = {};
  private readonly storage = new AtomicJson<Record<string, GitCredentialRecord>>(
    () => this.load(),
    () => ({ ...this.credentials }),
    draft => { this.credentials = draft; },
    () => this.filePath,
    draft => ({ credentials: draft }),
  );

  constructor(storageDir = "./.data") {
    this.dirPath = path.resolve(storageDir);
    this.filePath = path.join(this.dirPath, "credentials.json");
  }

  private async load(): Promise<void> {
    try {
      await fs.mkdir(this.dirPath, { recursive: true });
      const raw = await readDocument(this.filePath);
      const parsed: CredentialsFileSchema = JSON.parse(raw);
      this.credentials = parsed.credentials || {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.credentials = {};
    }
  }

  async verifyEncryptionKey(): Promise<void> {
    await getMasterEncryptionKey(this.dirPath);
    await this.storage.ready();
    for (const record of Object.values(this.credentials)) {
      await decryptSecret(record.encryptedToken, this.dirPath);
    }
  }

  private makeKey(userId: string, provider: GitCredentialProvider): string {
    return `${userId}:${provider.toLowerCase()}`;
  }

  /**
   * Set or replace a user's Git Personal Access Token.
   */
  async setCredential(
    userId: string,
    provider: GitCredentialProvider,
    rawToken: string
  ): Promise<GitCredentialSummary> {
    return this.storage.update(async (draft, save) => {
      const token = rawToken.trim();
      if (!token) {
        const err = new Error("Token cannot be empty.");
        (err as any).status = 400;
        throw err;
      }

      const encrypted = await encryptSecret(token, this.dirPath);
      const masked = maskToken(token);
      const now = new Date().toISOString() as IsoTimestamp;
      const key = this.makeKey(userId, provider);

      const record: GitCredentialRecord = {
        id: `cred_${Date.now()}_${randomBytes(4).toString("hex")}`,
        userId,
        provider,
        encryptedToken: encrypted,
        maskedToken: masked,
        createdAt: draft[key]?.createdAt || now,
        updatedAt: now,
      };

      draft[key] = record;
      save();

      return {
        provider,
        connected: true,
        maskedToken: masked,
        updatedAt: now,
      };
    });
  }

  /**
   * Delete / revoke a user's stored credential.
   */
  async deleteCredential(userId: string, provider: GitCredentialProvider): Promise<void> {
    return this.storage.update(async (draft, save) => {
      const key = this.makeKey(userId, provider);
      if (draft[key]) {
        delete draft[key];
        save();
      }
    });
  }

  /**
   * List credential summaries for supported providers for a user.
   */
  async listUserCredentials(userId: string): Promise<GitCredentialSummary[]> {
    await this.storage.ready();
    const supportedProviders: GitCredentialProvider[] = ["github", "gitlab"];

    return supportedProviders.map((provider) => {
      const key = this.makeKey(userId, provider);
      const record = this.credentials[key];
      if (record) {
        return {
          provider,
          connected: true,
          maskedToken: record.maskedToken,
          updatedAt: record.updatedAt,
        };
      }
      return {
        provider,
        connected: false,
      };
    });
  }

  /**
   * Internal retrieval of decrypted token for executing Git requests.
   * NEVER exposed via API responses or client payloads.
   */
  async tokenForRepository(userId: string, provider: GitCredentialProvider, url: string) {
    const trusted = provider === "github"
      ? process.env.GITHUB_BASE_URL || "https://github.com"
      : process.env.GITLAB_BASE_URL || "https://gitlab.com";
    try {
      const target = new URL(url);
      if (target.username || target.password || !["https:", "http:"].includes(target.protocol) ||
          target.origin !== new URL(trusted).origin) return null;
    } catch {
      return null;
    }
    return this.getDecryptedToken(userId, provider);
  }

  async getDecryptedToken(
    userId: string,
    provider: GitCredentialProvider
  ): Promise<string | null> {

    await this.storage.ready();
    const key = this.makeKey(userId, provider);
    const record = this.credentials[key];
    if (!record) return null;

    try {
      return await decryptSecret(record.encryptedToken, this.dirPath);
    } catch (err) {
      console.error(`Failed to decrypt credential for user ${userId} and provider ${provider}:`, err);
      return null;
    }
  }
}
