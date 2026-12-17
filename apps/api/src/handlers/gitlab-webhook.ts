import { createHash, timingSafeEqual } from "node:crypto";

type WebhookInput = {
  token: unknown;
  secret: string | undefined;
  event: unknown;
  payload: unknown;
  project: { id: string; repositoryUrl: string; gitlabProjectId: string | number };
  authorized: boolean;
};

export type GitLabWebhookResult =
  | { kind: "review"; projectId: string; mrIid: number; sha: string; mergeRequestUrl: string; idempotencyKey: string }
  | { kind: "ignored" }
  | { kind: "rejected"; status: 400 | 401 | 403 };

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function validSecret(token: unknown, secret: string | undefined): boolean {
  if (typeof token !== "string" || !token || !secret) return false;
  // Hash first so comparison length is independent of token length.
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(token), digest(secret));
}

function positiveId(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  if (!/^[1-9]\d*$/.test(String(value))) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** Parse only after the caller resolves the configured project and its authorization. */
export function parseGitLabWebhook(input: WebhookInput): GitLabWebhookResult {
  if (!validSecret(input.token, input.secret)) return { kind: "rejected", status: 401 };
  if (input.authorized !== true) return { kind: "rejected", status: 403 };
  if (input.event !== "Merge Request Hook") return { kind: "ignored" };
  const payload = record(input.payload);
  const project = record(payload?.project);
  const attrs = record(payload?.object_attributes);
  if (!payload || payload.object_kind !== "merge_request" || !project || !attrs) {
    return { kind: "rejected", status: 400 };
  }
  const expectedId = positiveId(input.project.gitlabProjectId);
  if (!expectedId || positiveId(project.id) !== expectedId ||
      (attrs.target_project_id !== undefined && positiveId(attrs.target_project_id) !== expectedId) ||
      (attrs.project_id !== undefined && positiveId(attrs.project_id) !== expectedId)) {
    return { kind: "rejected", status: 403 };
  }
  const oldrev = attrs.oldrev ?? payload.oldrev;
  if (attrs.action !== "open" && attrs.action !== "reopen" &&
      !(attrs.action === "update" && typeof oldrev === "string" &&
        /^[a-f\d]{40,64}$/i.test(oldrev))) return { kind: "ignored" };
  const iid = positiveId(attrs.iid);
  const sha = record(attrs.last_commit)?.id;
  if (!iid || typeof sha !== "string" || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(sha) ||
      /^0+$/.test(sha) || (attrs.action === "update" && sha.toLowerCase() === String(oldrev).toLowerCase())) {
    return { kind: "rejected", status: 400 };
  }
  let repo: URL;
  try {
    repo = new URL(input.project.repositoryUrl);
    if (repo.protocol !== "https:" || repo.username || repo.password || repo.search || repo.hash ||
        !/^\/(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\/?$/.test(repo.pathname) ||
        repo.pathname.split("/").some(p => p === "." || p === "..")) throw new Error();
  } catch { return { kind: "rejected", status: 403 }; }
  const base = repo.origin + repo.pathname.replace(/\/$/, "").replace(/\.git$/, "");
  const normalizedSha = sha.toLowerCase();
  const idempotencyKey = createHash("sha256")
    .update(JSON.stringify([input.project.id, iid, normalizedSha])).digest("hex");
  return {
    kind: "review", projectId: input.project.id, mrIid: iid, sha: normalizedSha,
    mergeRequestUrl: `${base}/-/merge_requests/${iid}`, idempotencyKey,
  };
}
