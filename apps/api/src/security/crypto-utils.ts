/**
 * Cryptographic and security primitives for user passwords, sessions, and encrypted credentials.
 *
 * Guarantees:
 *  - Password hashing with random salt and PBKDF2 (SHA-512, 100,000 iterations).
 *  - Constant-time password comparisons preventing timing attacks.
 *  - High-entropy cryptographic session tokens (256-bit).
 *  - Authenticated encryption (AES-256-GCM) for sensitive Git credentials at rest.
 *  - Automatic generation and persistent storage of encryption master key if not provided via environment.
 */

import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { EncryptedSecret } from "@ai-review/core";

const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_KEY_LEN = 64; // 512 bits
const PBKDF2_DIGEST = "sha512";
const SALT_BYTE_LENGTH = 16;

/**
 * Hash a plaintext password with a unique cryptographically secure salt.
 * Returns formatted string: `pbkdf2:100000:<saltHex>:<hashHex>`
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(SALT_BYTE_LENGTH);
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(
      password,
      salt,
      PBKDF2_ITERATIONS,
      PBKDF2_KEY_LEN,
      PBKDF2_DIGEST,
      (err, derivedKey) => {
        if (err) return reject(err);
        resolve(
          `pbkdf2:${PBKDF2_ITERATIONS}:${salt.toString("hex")}:${derivedKey.toString("hex")}`
        );
      }
    );
  });
}

/**
 * Verify a plaintext password against a stored hashed password in constant time.
 */
export async function verifyPassword(
  password: string,
  storedHash: string
): Promise<boolean> {
  try {
    const parts = storedHash.split(":");
    const iterStr = parts[1];
    const saltHex = parts[2];
    const hashHex = parts[3];
    if (parts.length !== 4 || parts[0] !== "pbkdf2" || !iterStr || !saltHex || !hashHex) {
      return false;
    }
    const iterations = parseInt(iterStr, 10);
    const salt = Buffer.from(saltHex, "hex");
    const originalHash = Buffer.from(hashHex, "hex");

    return new Promise((resolve) => {
      crypto.pbkdf2(
        password,
        salt,
        iterations,
        originalHash.length,
        PBKDF2_DIGEST,
        (err, derivedKey) => {
          if (err) return resolve(false);
          if (derivedKey.length !== originalHash.length) return resolve(false);
          resolve(crypto.timingSafeEqual(derivedKey, originalHash));
        }
      );
    });
  } catch {
    return false;
  }
}

/**
 * Generate a high-entropy 256-bit cryptographically secure session token.
 */
export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

// Publish a complete key atomically. Concurrent initializers must use the winner.
export async function getMasterEncryptionKey(storageDir = "./.data"): Promise<Buffer> {
  const secret = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (secret !== undefined) {
    if (!secret.trim()) throw new Error("Empty credential encryption key");
    return crypto.createHash("sha256").update(secret).digest();
  }

  const file = path.resolve(storageDir, "security.key");
  const read = async () => {
    const key = await fs.readFile(file);
    if (key.length !== 32) throw new Error("Invalid security.key");
    return key;
  };
  try {
    return await read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await fs.mkdir(storageDir, { recursive: true });
  let existing;
  try {
    existing = JSON.parse(await fs.readFile(path.resolve(storageDir, "credentials.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (existing !== undefined && Object.keys(existing.credentials).length) {
    throw new Error("Restore the missing credential encryption key");
  }
  const temporary = file + "." + crypto.randomUUID();
  await fs.writeFile(temporary, crypto.randomBytes(32), { mode: 0o600, flag: "wx" });
  try {
    await fs.link(temporary, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    await fs.unlink(temporary);
  }
  return read();
}

/**
 * Encrypt arbitrary sensitive plaintext using AES-256-GCM.
 */
export async function encryptSecret(
  plaintext: string,
  storageDir = "./.data"
): Promise<EncryptedSecret> {
  const masterKey = await getMasterEncryptionKey(storageDir);
  const iv = crypto.randomBytes(12); // Standard 96-bit IV for GCM
  const cipher = crypto.createCipheriv("aes-256-gcm", masterKey, iv);

  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return {
    encryptedData: encrypted.toString("hex"),
    iv: iv.toString("hex"),
    tag: tag.toString("hex"),
  };
}

/**
 * Decrypt an AES-256-GCM payload with authenticated tag verification.
 */
export async function decryptSecret(
  secret: EncryptedSecret,
  storageDir = "./.data"
): Promise<string> {
  const masterKey = await getMasterEncryptionKey(storageDir);
  const iv = Buffer.from(secret.iv, "hex");
  const tag = Buffer.from(secret.tag, "hex");
  const encryptedText = Buffer.from(secret.encryptedData, "hex");

  const decipher = crypto.createDecipheriv("aes-256-gcm", masterKey, iv);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([
    decipher.update(encryptedText),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

/**
 * Format a token for display so users can see connected state without exposing the secret.
 * Example: `ghp_1234567890abcdef` -> `ghp_••••••••cdef`
 */
export function maskToken(token: string): string {
  if (!token) return "";
  const trimmed = token.trim();
  if (trimmed.length <= 8) {
    return "••••••••";
  }
  const prefix = trimmed.slice(0, 4);
  const suffix = trimmed.slice(-4);
  return `${prefix}••••••••${suffix}`;
}
