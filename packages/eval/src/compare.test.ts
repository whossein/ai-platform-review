import { describe, expect, it } from "vitest";
import { compareRuns, type ComparisonRun } from "./compare.js";
import { findingDiagnostics } from "./finding-diagnostics.js";
import { loadDataset } from "./dataset.js";
import type { CandidateFinding } from "./types.js";

const run = (): ComparisonRun => ({
  valid: true,
  datasetSha256: "fixture",
  totalCostUsd: 1,
  cases: [
    {
      caseId: "case",
      counts: { tp: 1, fp: 0, fn: 0 },
      duplicateCount: 0,
      durationMs: 20,
      matchedExpectedIds: ["E1"],
      importantExpectedIds: ["E1"],
    },
  ],
});

describe("comparison", () => {
  it("reports cost and important findings lost across repetitions", () => {
    const candidate = run();
    candidate.cases[0]!.matchedExpectedIds = [];
    const result = compareRuns(
      [run(), run(), run()],
      [candidate, candidate, candidate],
    );
    expect(result.lostImportant).toEqual([["case", "E1"]]);
    expect(result.baseline.costPerConfirmedUsd).toBe(1);
    expect(result.baseline.p95Ms).toBe(20);
  });
  it("rejects incomplete or incomparable runs", () => {
    expect(() => compareRuns([run()], [run()])).toThrow();
    const other = { ...run(), datasetSha256: "other" };
    expect(() =>
      compareRuns([run(), run(), run()], [other, run(), run()]),
    ).toThrow();
    expect(() =>
      compareRuns(
        [run(), run(), run()],
        [{ ...run(), valid: false }, run(), run()],
      ),
    ).toThrow();
  });
});

it("counts duplicate deliveries for the v2-04 resource leak", () => {
  const c = loadDataset().find((c) => c.id === "v2-04-java-resource-leak")!;
  const e = c.expectedFindings[0]!;
  const finding: CandidateFinding = {
    id: "one",
    title: "Reader close leak",
    description: "Reader is never closed",
    reason: "Must close reader",
    category: e.category,
    severity: e.severity,
    location: { file: e.file, line: 9 },
  };
  const result = findingDiagnostics([finding, { ...finding, id: "two" }], [e]);
  const performance = { ...finding, category: "performance" as const };
  expect(findingDiagnostics([performance], [e]).matchedExpectedIds).toEqual([]);
  expect(
    findingDiagnostics(
      [{ ...performance, sourceCategories: [e.category] }],
      [e],
    ).matchedExpectedIds,
  ).toEqual([e.id]);
  expect(result.duplicateCount).toBe(1);
  expect(result.byCategory[e.category]).toMatchObject({
    expected: 1,
    matched: 1,
    delivered: 2,
    duplicates: 1,
  });
});
