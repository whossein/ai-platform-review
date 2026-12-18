import { describe, expect, it } from "vitest";
import type { ReviewExecution } from "@ai-review/core";
import { persistAndAuditReview } from "./review-audit.js";

const run: ReviewExecution = {
  reviewId: "r", mode: "ai", status: "completed", specialists: [], stages: [],
  reasons: [], workflowStatus: "completed", finalized: true,
};

describe("terminal review audit", () => {
  it.each(["completed", "partial", "failed", "cancelled"] as const)(
    "records %s only after persistence", async status => {
      const events: string[] = [];
      await persistAndAuditReview({ ...run, status },
        async () => { events.push("saved"); },
        async action => { events.push(action); });
      expect(events).toEqual(["saved", "REVIEW_" + status.toUpperCase()]);
    },
  );

  it("never logs success on an unsuccessful write", async () => {
    const events: string[] = [];
    await expect(persistAndAuditReview(run,
      async () => { throw new Error("write failed"); },
      async (action, reason) => { events.push(action, reason ?? ""); },
    )).rejects.toThrow("Could not persist review history");
    expect(events).toEqual(["REVIEW_FAILED", "history_persistence_failed"]);
  });
});
