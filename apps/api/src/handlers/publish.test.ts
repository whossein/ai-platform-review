import { beforeEach, describe, expect, it, vi } from "vitest";
import { reviewDigest, resolveDiffInput, publishReview } from "@ai-review/git";
import { publishHandler } from "./publish.js";

vi.mock("@ai-review/git", async (importOriginal) => ({
  ...await importOriginal<typeof import("@ai-review/git")>(),
  resolveDiffInput: vi.fn(),
  publishReview: vi.fn(),
}));

const diff = "https://gitlab.com/group/project/-/merge_requests/42";
const digest = reviewDigest("current diff");

describe("publish handler", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(resolveDiffInput).mockResolvedValue("current diff");
    vi.mocked(publishReview).mockResolvedValue({
      ok: true,
      value: { published: 1, approved: false, blockingCount: 0, failed: [], skipped: 0, publishedIds: ["i"], skippedIds: [] },
    });
  });

  it("rejects an empty selection before fetching", async () => {
    await expect(publishHandler({ diff, issues: [], reviewDigest: digest })).rejects.toThrow("Select at least one");
    expect(resolveDiffInput).not.toHaveBeenCalled();
    expect(publishReview).not.toHaveBeenCalled();
  });

  it("rejects a changed diff before publishing", async () => {
    await expect(publishHandler({ diff, issues: [{ id: "i", accepted: true }], reviewDigest: reviewDigest("old diff") }))
      .rejects.toThrow("changed since review");
    expect(publishReview).not.toHaveBeenCalled();
  });

  it("publishes a matching digest and returns per-issue results", async () => {
    const result = await publishHandler({ diff, issues: [{ id: "i", accepted: true }], reviewDigest: digest });
    expect(result).toMatchObject({ success: true, result: { publishedIds: ["i"] } });
    expect(publishReview).toHaveBeenCalledOnce();
  });

  it("requires a review digest", async () => {
    await expect(publishHandler({ diff, issues: [{ id: "i", accepted: true }], reviewDigest: "" }))
      .rejects.toThrow("review digest");
    expect(publishReview).not.toHaveBeenCalled();
  });
});
