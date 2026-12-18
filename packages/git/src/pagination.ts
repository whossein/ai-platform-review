import type { AsyncResult } from "@ai-review/core";

/** Fetch all pages of a list endpoint using its per_page=100 convention. */
export async function listPages(
  url: string,
  fetchPage: (url: string) => AsyncResult<unknown>,
): AsyncResult<unknown[]> {
  const items: unknown[] = [];
  for (let page = 1; ; page++) {
    const result = await fetchPage(page === 1 ? url : `${url}&page=${page}`);
    if (!result.ok) return result;
    if (!Array.isArray(result.value)) {
      return { ok: false, error: { category: "provider", code: "invalid_list", message: "Expected a discussion list" } };
    }
    items.push(...result.value);
    if (result.value.length < 100) return { ok: true, value: items };
  }
}
