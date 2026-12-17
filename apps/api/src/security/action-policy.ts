import { realpath } from "node:fs/promises";
import { parseChangeRequestUrl } from "@ai-review/git";
import type { SafeUser, Project } from "@ai-review/core";
import type { SecurityContext } from "./security-context.js";

export async function localWriteAllowed(user: SafeUser, root: unknown, env = process.env) {
  if (user.role !== "ADMIN" || typeof root !== "string" || !env.AI_REVIEW_LOCAL_ROOT) return false;
  return (await realpath(root)) === (await realpath(env.AI_REVIEW_LOCAL_ROOT));
}

export async function gitActionAllowed(
  action: "read" | "publish" | "commit",
  user: SafeUser,
  project: Project | undefined,
  diff: string,
  approve: boolean,
  security: SecurityContext,
  env = process.env,
) {
  const ref = parseChangeRequestUrl(diff);
  if (!project || !ref || !/^\d+$/.test(ref.id)) return false;
  const target = new URL(diff);
  if (
    target.origin !== new URL(project.repositoryUrl).origin ||
    target.username ||
    target.password ||
    ref.projectId.toLowerCase() !== project.repositoryPath.toLowerCase()
  )
    return false;
  if (
    ref.provider === "gitlab" &&
    env.GITLAB_BASE_URL &&
    new URL(env.GITLAB_BASE_URL).origin !== target.origin
  )
    return false;
  if (action === "read") return security.canAccessProject(user, project.id, "project:review");
  if (user.role !== "ADMIN" || !(await security.canAccessProject(user, project.id, "project:manage")))
    return false;
  if (action === "commit") return env.AI_REVIEW_ALLOW_COMMIT === "true";
  return env.AI_REVIEW_ALLOW_PUBLISH === "true" && (!approve || env.AI_REVIEW_ALLOW_APPROVE === "true");
}
