import { readDocument } from "../postgres-store.js";
/**
 * Persistent Session Store & Token Lifecycle.
 *
 * Persists in `./.data/sessions.json`.
 *
 * Guarantees:
 *  - 256-bit cryptographically secure session tokens.
 *  - Configurable expiration (default: 7 days).
 *  - Automatic pruning of expired sessions.
 *  - Targeted session revocation or all-session invalidation on password change.
 *  - Session listing never exposes secret session tokens to the client.
 */

import { AtomicJson } from "../atomic-json.js";
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { AuthSession, SafeSession, IsoTimestamp } from "@ai-review/core";
import { generateSessionToken } from "./crypto-utils.js";

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

interface SessionsFileSchema {
  sessions: Record<string, AuthSession>; // token -> session
}

export class SessionStore {
  private readonly filePath: string;
  private readonly dirPath: string;
  private sessions: Record<string, AuthSession> = {};
  private readonly storage = new AtomicJson<Record<string, AuthSession>>(
    () => this.load(),
    () => ({ ...this.sessions }),
    draft => { this.sessions = draft; },
    () => this.filePath,
    draft => ({ sessions: draft }),
  );

  constructor(storageDir = "./.data") {
    this.dirPath = path.resolve(storageDir);
    this.filePath = path.join(this.dirPath, "sessions.json");
  }

  private async load(): Promise<void> {
    try {
      await fs.mkdir(this.dirPath, { recursive: true });
      const raw = await readDocument(this.filePath);
      const parsed: SessionsFileSchema = JSON.parse(raw);
      this.sessions = parsed.sessions || {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.sessions = {};
    }
  }

  /**
   * Create and persist a new session.
   */
  async createSession(
    userId: string,
    meta?: { userAgent?: string; ipAddress?: string; ttlMs?: number }
  ): Promise<AuthSession> {
    return this.storage.update(async (draft, save) => {
      const token = generateSessionToken();
      const sessionId = `sess_${Date.now()}_${randomBytes(4).toString("hex")}`;
      const now = Date.now();
      const expiresAt = new Date(now + (meta?.ttlMs || DEFAULT_SESSION_TTL_MS)).toISOString() as IsoTimestamp;
      const nowIso = new Date(now).toISOString() as IsoTimestamp;

      const session: AuthSession = {
        id: sessionId,
        token,
        userId,
        userAgent: meta?.userAgent,
        ipAddress: meta?.ipAddress,
        createdAt: nowIso,
        expiresAt,
        lastActiveAt: nowIso,
      };

      draft[token] = session;
      save();
      return session;
    });
  }

  /**
   * Validate a session token. Returns null if invalid or expired.
   */
  async validateSession(token: string): Promise<AuthSession | null> {
    if (!token) return null;
    return this.storage.update(async (draft, save) => {
      const session = draft[token];
      if (!session) return null;

      const now = Date.now();
      const expires = new Date(session.expiresAt).getTime();
      if (now >= expires) {
        delete draft[token];
        save();
        return null;
      }

      // Update lastActiveAt periodically (e.g. if > 1 minute since last update)
      const lastActive = new Date(session.lastActiveAt).getTime();
      if (now - lastActive > 60_000) {
        draft[token] = {
          ...session,
          lastActiveAt: new Date(now).toISOString() as IsoTimestamp,
        };
        save();
      }

      return draft[token] ?? null;
    });
  }

  /**
   * Get an active session by session ID.
   */
  async getSessionById(sessionId: string): Promise<AuthSession | null> {
    await this.storage.ready();
    for (const sess of Object.values(this.sessions)) {
      if (sess.id === sessionId) {
        return sess;
      }
    }
    return null;
  }

  /**
   * Revoke a specific session by token or session ID.
   */
  async revokeSession(tokenOrId: string): Promise<void> {
    return this.storage.update(async (draft, save) => {
      if (draft[tokenOrId]) {
        delete draft[tokenOrId];
        save();
        return;
      }

      // Check by session ID
      for (const [tok, sess] of Object.entries(draft)) {
        if (sess.id === tokenOrId) {
          delete draft[tok];
          save();
          return;
        }
      }
    });
  }

  /**
   * Revoke all sessions belonging to a specific user.
   */
  async revokeAllUserSessions(userId: string): Promise<void> {
    return this.storage.update(async (draft, save) => {
      let changed = false;
      for (const [tok, sess] of Object.entries(draft)) {
        if (sess.userId === userId) {
          delete draft[tok];
          changed = true;
        }
      }
      if (changed) {
        save();
      }
    });
  }

  /**
   * List all active sessions for a user, sanitized without token secrets.
   */
  async listUserSessions(userId: string, currentToken?: string): Promise<SafeSession[]> {
    await this.storage.ready();
    const now = Date.now();
    const list: SafeSession[] = [];

    for (const [tok, sess] of Object.entries(this.sessions)) {
      if (sess.userId === userId) {
        if (new Date(sess.expiresAt).getTime() > now) {
          const { token: _, ...safe } = sess;
          list.push({
            ...safe,
            isCurrent: currentToken ? tok === currentToken : false,
          });
        }
      }
    }

    return list.sort(
      (a, b) => new Date(b.lastActiveAt).getTime() - new Date(a.lastActiveAt).getTime()
    );
  }
}
