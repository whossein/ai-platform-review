import { describe, expect, it } from "vitest";
import type { ProjectMergeRequest } from "./api.js";
import { currentSuggestedGrade } from "./review-grade.js";

const mr: ProjectMergeRequest = {
  id: "mr", projectId: "p", mrNumber: "1", url: "", createdAt: "", updatedAt: "",
  suggestedGrade: { score: 8, reason: "", reviewId: "r1", computedAt: "" },
};
describe("current suggested grade", () => {
  it("treats legacy suggestions as unknown", () => expect(currentSuggestedGrade(mr)).toBeUndefined());
  it("uses a matching available review", () => expect(currentSuggestedGrade({
    ...mr, latestReviewGrade: { reviewId: "r1", computedAt: "" },
  })?.score).toBe(8));
  it("hides old or unavailable suggestions", () => {
    expect(currentSuggestedGrade({ ...mr, latestReviewGrade: { reviewId: "r2", computedAt: "" } })).toBeUndefined();
    expect(currentSuggestedGrade({ ...mr, latestReviewGrade: { reviewId: "r1", computedAt: "", unavailableReason: "partial" } })).toBeUndefined();
  });
});
