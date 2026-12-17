import { afterEach, expect, it, vi } from "vitest";
import { allowedLlmDestination, fetchLlm } from "./destination.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("denies unapproved origins, including fallback endpoints", async () => {
  const env = { AI_REVIEW_LLM_ALLOWED_ORIGINS: "https://approved.test,https://backup.test" };
  expect(allowedLlmDestination("https://backup.test/v1", env)).toBe(true);
  expect(allowedLlmDestination("https://approved.test:444", env)).toBe(false);
  expect(allowedLlmDestination("https://approved.test.evil.test", env)).toBe(false);
  expect(allowedLlmDestination("https://approved.test", {})).toBe(false);
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  vi.stubEnv("AI_REVIEW_LLM_ALLOWED_ORIGINS", env.AI_REVIEW_LLM_ALLOWED_ORIGINS);
  await expect(fetchLlm("https://other.test")).rejects.toThrow("not permitted");
  expect(send).not.toHaveBeenCalled();
  await fetchLlm("https://approved.test/v1", { redirect: "follow" });
  expect(send).toHaveBeenCalledWith("https://approved.test/v1", { redirect: "error" });
});
