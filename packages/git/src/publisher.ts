/**
 * Review publisher (Phase 9).
 *
 * Turns adjudicated review issues into inline GitLab discussions — the final
 * "GitLab Publisher" stage of the review flow. It only publishes ACCEPTED
 * issues (the Judge already filtered), posts one inline discussion per issue at
 * its file/line, and posts a single summary discussion. Optionally approves the
 * MR when no blocking (high/critical) issues remain.
 *
 * It depends only on the `GitProvider` contract, so it works with any provider
 * (GitLab today, GitHub/Azure/Bitbucket later) without change.
 */

import { createHash } from "node:crypto";
import type {
  AdjudicatedIssue,
  AsyncResult,
  ChangeRequestRef,
  GitProvider,
  Severity,
} from "@ai-review/core";
import { parseChangeRequestUrl, baseUrlFromChangeRequestUrl } from "./url.js";
import { FetchHttpClient } from "./http.js";
import { GitLabProvider } from "./gitlab.js";
import { GitHubProvider } from "./github.js";

const SEVERITY_EMOJI: Record<Severity, string> = {
  critical: "🔴",
  high: "🟠",
  medium: "🟡",
  low: "🔵",
  info: "⚪",
};

const BLOCKING: ReadonlySet<Severity> = new Set<Severity>(["high", "critical"]);

// Legacy marker retained for identifying review comments.
const BOT_MARKER = "<!-- ai-review:issue-comment -->";

function issueMarker(issue: AdjudicatedIssue): string {
  const key = createHash("sha256")
    .update(JSON.stringify([issue.location.file, issue.location.line ?? null, issue.category, issue.title, issue.description]))
    .digest("hex");
  return `<!-- ai-review:issue:${key} -->`;
}

export interface PublishOptions {
  /** Approve the MR when there are no blocking issues. Default: false. */
  readonly approveWhenClean?: boolean;
  /** Alias for approveWhenClean for backwards compatibility. */
  readonly approveIfClean?: boolean;
  /** Dry run mode (skip posting changes). Default: false. */
  readonly dryRun?: boolean;
  /** Skip inline comments and only post the summary. Default: false. */
  readonly summaryOnly?: boolean;
}

export interface PublishResult {
  readonly published: number;
  readonly approved: boolean;
  readonly blockingCount: number;
  /** Issues whose discussion failed to post even after the plain-comment fallback. */
  readonly failed: readonly {
    readonly issueId: string;
    readonly message: string;
  }[];
  /** Number of findings whose identity was already published. */
  readonly skipped: number;
  readonly publishedIds: readonly string[];
  readonly skippedIds: readonly string[];
  readonly summaryError?: string;
}

/** Renders a single issue as a GitLab-flavored Markdown comment body. */
export function renderIssueComment(issue: AdjudicatedIssue): string {
  const lines = [
    `${SEVERITY_EMOJI[issue.severity]} **${issue.severity.toUpperCase()}: ${issue.title}**`,
    "",
    issue.description,
    "",
    `_Why:_ ${issue.reason}`,
  ];
  if (issue.suggestion)
    lines.push("", `_Suggestion:_ ${issue.suggestion.description}`);
  lines.push(
    "",
    `<sub>${issue.category} · confidence ${(issue.confidence * 100).toFixed(0)}%</sub>`,
    BOT_MARKER,
    issueMarker(issue),
  );
  return lines.join("\n");
}

/** Renders the roll-up summary comment for the whole review. */
export function renderSummaryComment(
  issues: readonly AdjudicatedIssue[],
): string {
  if (issues.length === 0) {
    return "## 🤖 AI Code Review\n\nNo issues met the publish threshold. ";
  }
  const byCategory = new Map<string, number>();
  for (const i of issues)
    byCategory.set(i.category, (byCategory.get(i.category) ?? 0) + 1);
  const blocking = issues.filter((i) => BLOCKING.has(i.severity)).length;
  const breakdown = [...byCategory.entries()]
    .map(([c, n]) => `- ${c}: ${n}`)
    .join("\n");
  return [
    "## 🤖 AI Code Review",
    "",
    `Found **${issues.length}** issue(s)${blocking > 0 ? ` (**${blocking}** blocking)` : ""}.`,
    "",
    breakdown,
  ].join("\n");
}

export class ReviewPublisher {
  constructor(private readonly provider: GitProvider) {}

  async publish(
    ref: ChangeRequestRef,
    issues: readonly AdjudicatedIssue[],
    opts: PublishOptions = {},
  ): AsyncResult<PublishResult> {
    const accepted = issues.filter((i) => i.accepted);
    let published = 0;
    let skipped = 0;
    const publishedIds: string[] = [];
    const skippedIds: string[] = [];
    const failed: { issueId: string; message: string }[] = [];

    // Dedup by finding identity, including plain fallback comments. Best-effort —
    // if listing existing discussions fails (permissions, transient error), we
    // fall back to publishing everything rather than losing the review.
    const existingRes = await this.provider.listDiscussions(ref);
    const alreadyCommented = new Set<string>();
    if (existingRes.ok) {
      for (const d of existingRes.value) {
        for (const marker of d.body.match(/<!-- ai-review:issue:[a-f0-9]{64} -->/g) ?? []) {
          alreadyCommented.add(marker);
        }
      }
    }

    if (!opts.summaryOnly && !opts.dryRun) {
      for (const issue of accepted) {
        const location = issue.location.file
          ? {
              file: issue.location.file,
              ...(issue.location.line !== undefined
                ? { line: issue.location.line }
                : {}),
            }
          : undefined;

        if (alreadyCommented.has(issueMarker(issue))) {
          skipped++;
          skippedIds.push(issue.id);
          continue;
        }

        try {
          const res = await this.provider.createDiscussion(ref, renderIssueComment(issue), location);
          if (!res.ok) {
            failed.push({ issueId: issue.id, message: res.error.message });
            continue;
          }
          published++;
          publishedIds.push(issue.id);
          alreadyCommented.add(issueMarker(issue));
        } catch (error) {
          failed.push({ issueId: issue.id, message: error instanceof Error ? error.message : String(error) });
        }
      }
    }

    let summaryError: string | undefined;
    if (!opts.dryRun && (published > 0 || (opts.summaryOnly && accepted.length > 0))) {
      try {
        const delivered = opts.summaryOnly ? accepted : accepted.filter(i => publishedIds.includes(i.id));
        const summaryRes = await this.provider.createDiscussion(ref, renderSummaryComment(delivered));
        if (!summaryRes.ok) summaryError = summaryRes.error.message;
      } catch (error) {
        summaryError = error instanceof Error ? error.message : String(error);
      }
    }

    const blockingCount = accepted.filter((i) =>
      BLOCKING.has(i.severity),
    ).length;
    let approved = false;
    const shouldApprove = (opts.approveWhenClean ?? opts.approveIfClean) ?? false;
    if (shouldApprove && blockingCount === 0 && failed.length === 0 && !summaryError && !opts.dryRun) {
      const approveRes = await this.provider.approve(ref);
      if (!approveRes.ok) summaryError = approveRes.error.message;
      approved = approveRes.ok;
    }

    return {
      ok: true,
      value: { published, approved, blockingCount, failed, skipped, publishedIds, skippedIds, ...(summaryError ? { summaryError } : {}) },
    };
  }
}

export interface PublishReviewParams {
  readonly diffUrl: string;
  readonly issues: readonly AdjudicatedIssue[];
  readonly env?: Record<string, string | undefined>;
  readonly options?: PublishOptions;
  readonly fetchImpl?: typeof fetch;
}

/**
 * High-level function to publish adjudicated review findings directly to
 * the change request provider (e.g. GitLab MR).
 */
export async function publishReview({
  diffUrl,
  issues,
  env = {},
  options = {},
  fetchImpl = fetch,
}: PublishReviewParams): AsyncResult<PublishResult> {
  const ref = parseChangeRequestUrl(diffUrl);
  if (!ref) {
    return {
      ok: false,
      error: {
        category: "validation",
        code: "invalid_change_request_url",
        message:
          "The provided input is not a recognized Merge Request URL. You can only publish if you started the review from an MR URL.",
      },
    };
  }

  if (ref.provider === "gitlab") {
    const token = env.GITLAB_TOKEN || env.GIT_TOKEN;
    if (!token) {
      return {
        ok: false,
        error: {
          category: "validation",
          code: "missing_token",
          message:
            "GITLAB_TOKEN is not configured in settings or environment",
        },
      };
    }

    const baseUrl =
      env.GITLAB_BASE_URL ||
      baseUrlFromChangeRequestUrl(diffUrl) ||
      "https://gitlab.com";

    const http = new FetchHttpClient(fetchImpl);
    const gitProvider = new GitLabProvider(http, { baseUrl, token });
    const publisher = new ReviewPublisher(gitProvider);

    return await publisher.publish(ref, issues, options);
  }

  if (ref.provider === "github") {
    const token = env.GITHUB_TOKEN || env.GIT_TOKEN;
    if (!token) {
      return {
        ok: false,
        error: {
          category: "validation",
          code: "missing_token",
          message:
            "GITHUB_TOKEN is not configured in settings or environment",
        },
      };
    }
    const baseUrl =
      baseUrlFromChangeRequestUrl(diffUrl) || "https://github.com";
    const http = new FetchHttpClient(fetchImpl);
    const publisher = new ReviewPublisher(
      new GitHubProvider(http, { baseUrl, token }),
    );
    return await publisher.publish(ref, issues, options);
  }

  return {
    ok: false,
    error: {
      category: "validation",
      code: "unsupported_provider",
      message: `Provider ${ref.provider} is not currently supported for publishing`,
    },
  };
}

