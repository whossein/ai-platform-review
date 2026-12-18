import { describe, expect, it } from "vitest";
import { executionLabel, ReviewExecutionDetails } from "./ReviewExecution.js";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

describe("review execution", () => {
  it("marks legacy coverage unknown", () => {
    expect(executionLabel()).toBe("Coverage unknown");
  });
  it("shows partial coverage and reasons", () => {
    const execution = { reviewId: "r1", mode: "ai", status: "partial", grading: { unavailableReason: "partial" }, reasons: ["budget-exhausted"], specialists: [{ agentId: "security", status: "failed", attempts: 1 }] } as const;
    const html = renderToStaticMarkup(createElement(ReviewExecutionDetails, { execution }));
    expect(html).toContain("Partial");
    expect(html).toContain("Incomplete review");
    expect(html).toContain("budget-exhausted");
    expect(html).toContain("security");
    expect(executionLabel(execution, "fa")).toBe("ناقص");
  });
});
