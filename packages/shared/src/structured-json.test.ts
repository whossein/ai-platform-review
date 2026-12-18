import { expect, it } from "vitest";
import { parseStructuredJson } from "./structured-json.js";

it.each(["{}", " ```json\n{}\n``` ", "```\n{}\n```"])("accepts JSON in %s", (text) => {
  expect(parseStructuredJson(text)).toEqual({});
});

it("rejects incomplete fences even with long whitespace runs", () => {
  expect(parseStructuredJson("```" + " ".repeat(100_000) + "x")).toBeUndefined();
  expect(parseStructuredJson("```json\n{}\n``` extra")).toBeUndefined();
});
