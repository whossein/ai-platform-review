import { describe, expect, it } from "vitest";
import { estimateSpecialists, reconcileSelection, selectionCost } from "./specialistSelection.js";
import type { EstimateResponse } from "./api.js";

const estimate: EstimateResponse = {
  agents: ["Reviewer"], skipped: ["Other"], totalAgents: 1, estimatedTokens: 10, estimatedCostUsd: 1,
  specialists: [
    { id: "review", name: "Reviewer", selected: true, required: true, disabled: false },
    { id: "other", name: "Other", selected: false, required: false, disabled: false },
    { id: "off", name: "Off", selected: true, required: false, disabled: true },
  ],
};

describe("specialist selection", () => {
  it("uses IDs and enforces required and disabled specialists", () => {
    expect([...reconcileSelection(estimate, new Set(["other", "off"]), estimate)]).toEqual(["review", "other"]);
  });
  it("falls back to names for older estimates", () => {
    const { specialists: _, ...legacy } = estimate;
    expect(estimateSpecialists(legacy).map((s) => s.id)).toEqual(["Reviewer", "Other"]);
  });
  it("uses planner defaults for new specialists", () => {
    expect([...reconcileSelection(estimate, undefined, null)]).toEqual(["review"]);
  });
});

it("migrates old names to IDs and preserves choices across a display rename", () => {
  const { specialists: _, ...legacy } = estimate;
  const ids = reconcileSelection(estimate, new Set(["Other"]), legacy);
  expect([...ids]).toEqual(["review", "other"]);
  const renamed = { ...estimate, specialists: estimate.specialists!.map(s => ({ ...s, name: "Changed" })) };
  expect([...reconcileSelection(renamed, ids, estimate)]).toEqual(["review", "other"]);
  expect([...reconcileSelection(renamed, new Set(["Changed"]), renamed)]).toEqual(["review"]);
});

it("uses the costs of chosen tiers including mandatory specialists", () => {
  const priced = { ...estimate, specialists: estimate.specialists!.map(s => ({
    ...s, estimatedCostUsd: s.required ? 0.25 : 0.05,
  })) };
  expect(selectionCost(priced, new Set(["off"]))).toBe(0.25);
  expect(selectionCost(priced, new Set(["other"]))).toBeCloseTo(0.30);
});
