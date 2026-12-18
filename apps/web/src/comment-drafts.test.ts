import { expect, it } from "vitest";
import { batch, patchDraft, prepare, settle } from "./comment-drafts.js";
import type { ReviewIssue } from "./api.js";

const issue: ReviewIssue = { id: "a", title: "A", description: "", reason: "first", severity: "critical",
  confidence: .6, accepted: true, rankScore: 1, location: { file: "a" }, category: "code" };
it("starts a new report independently even if specialist IDs repeat", () => {
  const first = prepare([issue], .6);
  first.a = patchDraft(first.a!, { editedReason: "private" });
  const second = prepare([{ ...issue, confidence: .3, reason: "second" }], .6);
  expect(second.a).toMatchObject({ editedReason: "second", selected: false });
  expect(batch([issue], second)).toEqual([]);
});
it("recomputes defaults while preserving explicit choices and edits", () => {
  const drafts = prepare([issue], .6);
  expect(drafts.a!.selected).toBe(true);
  expect(prepare([issue], .7, drafts).a!.selected).toBe(false);
  drafts.a = patchDraft(drafts.a!, { selected: true, editedReason: "new", editedSuggestion: "fix" });
  expect(batch([issue], prepare([issue], .9, drafts))[0]).toMatchObject({ reason: "new", suggestion: { description: "fix" } });
  drafts.a = patchDraft(drafts.a!, { status: "rejected", selected: false });
  expect(batch([issue], prepare([issue], 0, drafts))).toEqual([]);
});
it("locks published and duplicate items and retries only selected failures", () => {
  const issues = ["a", "b", "c", "d"].map(id => ({ ...issue, id }));
  const drafts = settle(prepare(issues, .5), issues.slice(0,3), { publishedIds: ["a"], skippedIds: ["b"], failed: [{ issueId: "c", message: "timeout" }] });
  expect(batch(issues, drafts, true).map(i => i.id)).toEqual(["c"]);
  expect(batch(issues, drafts).map(i => i.id)).toEqual(["c", "d"]);
  expect(patchDraft(drafts.a!, {selected:true}).selected).toBe(false);
  expect(drafts.c?.error).toBe("timeout");
});
