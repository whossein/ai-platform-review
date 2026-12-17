import { describe, expect, it } from "vitest";
import { canCancelJob } from "./review-queue.js";
describe("review queue cancellation", () => {
  it("allows cancellation only before a job starts", () => {
    for (const status of ["pending", "queued"]) expect(canCancelJob({ status })).toBe(true);
    for (const status of ["running", "completed", "failed", "cancelled", "unknown"]) expect(canCancelJob({ status })).toBe(false);
  });
});
