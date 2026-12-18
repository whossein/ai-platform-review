import type { AdjudicatedIssue } from "@ai-review/core";
import { redactSecrets } from "@ai-review/project-index";

export type Decision = "pending" | "useful" | "dismissed";

// Only server-produced findings enter this projection. Never persist the request,
// model transcript, raw diff, provider config, tool results or arbitrary issue fields.
export function savedReport(digest: string, issues: readonly AdjudicatedIssue[], secrets: readonly string[]) {
  const clean = (s?: string) => redactSecrets(s ?? "", secrets)
    .replace(/\bsk-[\w-]{12,}|\baa-[\w-]{32,}/g, "[REDACTED]")
    .replace(/((?:api[_-]?key|password|secret|token)\s*[:=]\s*["']?)[^"'\s,;]+/gi, "$1[REDACTED]");
  return {
    digest,
    findings: issues.map(i => ({
      title: clean(i.title), description: clean(i.description), reason: clean(i.reason),
      severity: i.severity, category: clean(i.category), confidence: i.confidence,
      file: clean(i.location?.file), line: i.location?.line, endLine: i.location?.endLine,
      producer: clean(i.producedBy), accepted: i.accepted, verdict: clean(i.adjudicationReason),
      suggestion: clean(i.suggestion?.description), patch: clean(i.suggestion?.patch),
      references: (i.references ?? []).map(ref => ({
        title: clean(ref.title), file: clean(ref.location?.file), line: ref.location?.line,
        url: clean(ref.url?.split(/[?#]/)[0]),
      })),
      decision: "pending" as Decision,
    })),
  };
}
export type SavedReport = ReturnType<typeof savedReport>;
