import { expect, it } from "vitest";
import { accountStorage } from "./account-storage.js";
import { clearHistory, getHistory, saveReviewToHistory } from "./history.js";
import type { ReviewResponse } from "./api.js";

it("separates account settings, drafts and history including late writes", () => {
  const map = new Map([["ai-review-config", "legacy"]]);
  const backend = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
  const alice = accountStorage("alice", backend);
  const bob = accountStorage("bob", backend);
  const guest = accountStorage(undefined, backend);
  expect(alice.getItem("ai-review-config")).toBeNull();
  for (const key of ["ai-review-config", "rv_diff", "rv_result"]) {
    alice.setItem(key, "a");
    expect(bob.getItem(key)).toBeNull();
    bob.setItem(key, "b");
    guest.setItem(key, "guest");
    expect(guest.getItem(key)).toBeNull();
    expect(alice.getItem(key)).toBe("a");
  }
  saveReviewToHistory(alice, "diff", "repo-a", "mock", {} as ReviewResponse);
  expect(getHistory(bob)).toHaveLength(0);
  clearHistory(bob);
  expect(getHistory(accountStorage("alice", backend))[0]?.target).toBe("repo-a");
  expect(map.get("ai-review-config")).toBe("legacy");
});
