import { describe, expect, it } from "vitest";
import { filterComments } from "./CommentControls.js";
import type { ReviewIssue } from "./api.js";
import type { Draft } from "./comment-drafts.js";

const issue: ReviewIssue = {
  id: "a", title: "Issue", description: "Description", severity: "high",
  confidence: 0.8, reason: "Reason", location: { file: "src/a.ts" },
  category: "correctness", producedBy: "agent.test", accepted: true, rankScore: 1,
};
const draft: Draft = { selected: true, editedReason: "Reason", status: "failed" };
const defaults = { severity: "", confidence: 0, file: "", specialist: "", status: "" };

describe("comment filters", () => {
  it("combines severity, confidence, file, specialist and status", () => {
    expect(filterComments([issue], { a: draft }, {
      severity: "high", confidence: 0.8, file: "src/a.ts", specialist: "agent.test", status: "failed",
    })).toEqual([issue]);
    for (const change of [
      { severity: "low" }, { confidence: 0.85 }, { file: "other" },
      { specialist: "other" }, { status: "published" },
    ]) {
      expect(filterComments([issue], { a: draft }, { ...defaults, ...change })).toEqual([]);
    }
  });
  it("distinguishes selected and unselected drafts without publication status", () => {
    expect(filterComments([issue], { a: { selected: true, editedReason: "" } }, { ...defaults, status: "selected" })).toEqual([issue]);
    expect(filterComments([issue], {}, { ...defaults, status: "unselected" })).toEqual([issue]);
  });
});
