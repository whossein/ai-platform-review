import { computeEdgeWeight, solveMaxWeightLexicographic } from "./matcher.js";
import type { CandidateFinding, ExpectedFinding } from "./types.js";

/** A duplicate is an unmatched delivery compatible with an already matched expectation. */
export function findingDiagnostics(
  candidates: CandidateFinding[],
  expected: ExpectedFinding[],
) {
  const match = solveMaxWeightLexicographic(candidates, expected);
  const matched = new Set(match.matches.map((m) => m.expectedId));
  const unmatched = new Set(match.unmatchedCandidates);
  const duplicates = candidates.filter(
    (c) =>
      unmatched.has(c.id) &&
      expected.some(
        (e) => matched.has(e.id) && computeEdgeWeight(c, e).feasible,
      ),
  );
  const byCategory: Record<
    string,
    { expected: number; matched: number; delivered: number; duplicates: number }
  > = Object.create(null);
  const bucket = (category: string) =>
    (byCategory[category] ??= {
      expected: 0,
      matched: 0,
      delivered: 0,
      duplicates: 0,
    });
  for (const e of expected) {
    bucket(e.category).expected++;
    if (matched.has(e.id)) bucket(e.category).matched++;
  }
  for (const c of candidates) bucket(c.category).delivered++;
  for (const c of duplicates) bucket(c.category).duplicates++;
  return {
    duplicateCount: duplicates.length,
    byCategory,
    matchedExpectedIds: [...matched].sort(),
    importantExpectedIds: expected
      .filter((e) => e.severity === "high" || e.severity === "critical")
      .map((e) => e.id)
      .sort(),
  };
}
