import type { AuditAction, ReviewExecution } from "@ai-review/core";

const outcomes = {
  completed: "REVIEW_COMPLETED",
  partial: "REVIEW_PARTIAL",
  failed: "REVIEW_FAILED",
  cancelled: "REVIEW_CANCELLED",
} as const satisfies Record<ReviewExecution["status"], AuditAction>;

/** Both the HTTP and queued paths commit history before recording the outcome. */
export async function persistAndAuditReview(
  execution: ReviewExecution,
  persist: () => Promise<void>,
  audit: (action: AuditAction, failure?: string) => Promise<void>,
): Promise<void> {
  try {
    await persist();
  } catch {
    await audit("REVIEW_FAILED", "history_persistence_failed");
    throw new Error("Could not persist review history");
  }
  await audit(outcomes[execution.status]);
}
