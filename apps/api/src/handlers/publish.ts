/**
 * Publish handler — Publish review issues to GitLab/GitHub as inline discussions.
 *
 * Takes a Merge Request/Pull Request URL and a list of review issues, and publishes
 * them as inline comments on the corresponding platform.
 */

import { buildEffectiveEnv } from "./client-env.js";
import { publishReview, resolveDiffInput, reviewDigest, parseChangeRequestUrl } from "@ai-review/git";

export interface PublishRequest {
  readonly diff: string; // MR/PR URL
  readonly issues: readonly any[];
  readonly reviewDigest: string;
  readonly env?: Record<string, string>;
  readonly options?: {
    approveWhenClean?: boolean;
    dryRun?: boolean;
  };
}

export interface PublishResponse {
  success: boolean;
  result?: any;
  error?: string;
}

export async function publishHandler(
  request: PublishRequest
): Promise<PublishResponse> {
  const { diff, issues, env = {}, options = {} } = request;

  if (!diff || typeof diff !== "string") {
    throw new Error('field "diff" (Merge Request URL) is required');
  }
  if (!issues || !Array.isArray(issues)) {
    throw new Error('field "issues" is required');
  }

  const mergedEnv = buildEffectiveEnv(process.env, env, { targetUrl: diff });
  const ref = parseChangeRequestUrl(diff);
  if (!ref || ref.id === "latest") {
    throw new Error("Publishing requires a specific merge or pull request URL");
  }
  if (!issues.length || !issues.some((issue) => issue?.accepted)) {
    throw new Error("Select at least one accepted issue to publish");
  }
  if (!request.reviewDigest || typeof request.reviewDigest !== "string") {
    throw new Error("A review digest is required. Run the review again before publishing.");
  }
  const currentDiff = await resolveDiffInput(diff, mergedEnv);
  if (reviewDigest(currentDiff) !== request.reviewDigest) {
    throw new Error("The merge or pull request changed since review. Run the review again before publishing.");
  }
  const result = await publishReview({
    diffUrl: diff,
    issues,
    env: mergedEnv,
    options: {
      approveWhenClean: options.approveWhenClean === true,
      dryRun: options.dryRun ?? false,
    },
  });

  if (result.ok) {
    return {
      success: true,
      result: result.value,
    };
  } else {
    const msg = result.error.message || "Failed to publish";
    throw new Error(msg);
  }
}
