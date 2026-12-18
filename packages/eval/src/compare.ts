import { readFileSync } from "fs";

export interface ComparisonRun {
  valid: boolean;
  datasetSha256: string;
  totalCostUsd: number;
  cases: Array<{
    caseId: string;
    counts?: { tp: number; fp: number; fn: number };
    duplicateCount?: number;
    durationMs?: number;
    dedupCalled?: boolean;
    dedupFailed?: boolean;
    matchedExpectedIds?: string[];
    importantExpectedIds?: string[];
  }>;
}

function percentile95(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null;
}

export function compareRuns(
  baseline: ComparisonRun[],
  candidate: ComparisonRun[],
) {
  if (baseline.length !== 3 || candidate.length !== 3)
    throw new Error("Provide three runs per configuration");
  const all = [...baseline, ...candidate];
  const hash = all[0]?.datasetSha256;
  if (
    !hash ||
    all.some(
      (r) =>
        !r.valid ||
        r.datasetSha256 !== hash ||
        !Number.isFinite(r.totalCostUsd) ||
        r.totalCostUsd < 0,
    )
  )
    throw new Error("Runs must be valid and use the same dataset");
  const ids = (r: ComparisonRun) =>
    r.cases
      .map((c) => c.caseId)
      .sort()
      .join("\0");
  if (
    !all[0]?.cases.length ||
    all.some(
      (r) =>
        ids(r) !== ids(all[0]!) ||
        r.cases.some(
          (c) =>
            !c.counts ||
            !Array.isArray(c.matchedExpectedIds) ||
            !Array.isArray(c.importantExpectedIds) ||
            !Number.isFinite(c.durationMs) ||
            !Number.isFinite(c.duplicateCount),
        ),
    )
  )
    throw new Error("Runs require identical cases and complete diagnostics");
  function summarize(runs: ComparisonRun[]) {
    const totals = runs.map((r) => ({
      tp: r.cases.reduce((s, c) => s + c.counts!.tp, 0),
      fp: r.cases.reduce((s, c) => s + c.counts!.fp, 0),
      fn: r.cases.reduce((s, c) => s + c.counts!.fn, 0),
      duplicates: r.cases.reduce((s, c) => s + c.duplicateCount!, 0),
      costUsd: r.totalCostUsd,
      dedupCalls: r.cases.filter((c) => c.dedupCalled).length,
      dedupFailures: r.cases.filter((c) => c.dedupFailed).length,
    }));
    const totalCost = totals.reduce((s, r) => s + r.costUsd, 0);
    const tp = totals.reduce((s, r) => s + r.tp, 0);
    const range = (key: "tp" | "fp" | "fn" | "duplicates" | "costUsd") => [
      Math.min(...totals.map((r) => r[key])),
      Math.max(...totals.map((r) => r[key])),
    ];
    return {
      runs: totals,
      ranges: {
        tp: range("tp"),
        fp: range("fp"),
        fn: range("fn"),
        duplicates: range("duplicates"),
        costUsd: range("costUsd"),
      },
      p95Ms: percentile95(
        runs.flatMap((r) => r.cases.map((c) => c.durationMs!)),
      ),
      costPerConfirmedUsd: tp ? totalCost / tp : null,
    };
  }
  const importantHits = (runs: ComparisonRun[]) =>
    new Set(
      runs.flatMap((r) =>
        r.cases.flatMap((c) =>
          c
            .matchedExpectedIds!.filter((id) =>
              c.importantExpectedIds!.includes(id),
            )
            .map((id) => JSON.stringify([c.caseId, id])),
        ),
      ),
    );
  const oldHits = importantHits(baseline);
  const newHits = importantHits(candidate);
  const lostImportant = [...oldHits]
    .filter((id) => !newHits.has(id))
    .map((id) => JSON.parse(id) as string[]);
  return {
    datasetSha256: hash,
    baseline: summarize(baseline),
    candidate: summarize(candidate),
    lostImportant,
    recommendation: lostImportant.length
      ? "Keep baseline: important findings lost"
      : "Human review required before changing defaults",
  };
}

if (
  process.argv[1]?.endsWith("compare.ts") ||
  process.argv[1]?.endsWith("compare.js")
) {
  const paths = process.argv.slice(2);
  if (paths.length !== 6)
    throw new Error(
      "Usage: compare baseline1 baseline2 baseline3 candidate1 candidate2 candidate3",
    );
  const runs = paths.map(
    (p) => JSON.parse(readFileSync(p, "utf8")) as ComparisonRun,
  );
  console.log(
    JSON.stringify(compareRuns(runs.slice(0, 3), runs.slice(3)), null, 2),
  );
}
