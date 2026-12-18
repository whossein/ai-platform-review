import { describe, expect, it } from "vitest";
import { listPages } from "./pagination.js";

describe("discussion pagination", () => {
  it("fetches subsequent pages until a short page", async () => {
    const urls: string[] = [];
    const result = await listPages("https://example.test/comments?per_page=100", async (url) => {
      urls.push(url);
      return { ok: true, value: urls.length === 1 ? Array.from({ length: 100 }, (_, i) => i) : [100] };
    });
    expect(urls).toEqual([
      "https://example.test/comments?per_page=100",
      "https://example.test/comments?per_page=100&page=2",
    ]);
    expect(result.ok && result.value).toHaveLength(101);
  });

  it("reports errors on later pages", async () => {
    let calls = 0;
    const result = await listPages("https://example.test/comments?per_page=100", async () => {
      if (++calls === 1) return { ok: true, value: Array(100).fill({}) };
      return { ok: false, error: { category: "provider", code: "denied", message: "denied" } };
    });
    expect(result.ok).toBe(false);
  });
});
