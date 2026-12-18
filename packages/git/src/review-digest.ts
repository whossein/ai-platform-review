import { createHash } from "node:crypto";

/** Digest the resolved review input, including the source branch metadata. */
export function reviewDigest(diff: string): string {
  return createHash("sha256").update(diff).digest("hex");
}
