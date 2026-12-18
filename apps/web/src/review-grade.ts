import type { ProjectMergeRequest } from "./api.js";

/** Only a suggestion from the latest successfully graded review is current. */
export function currentSuggestedGrade(mr: ProjectMergeRequest) {
  const latest = mr.latestReviewGrade;
  return latest && !latest.unavailableReason && mr.suggestedGrade?.reviewId === latest.reviewId
    ? mr.suggestedGrade : undefined;
}
