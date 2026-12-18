import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { loadDataset } from "./dataset.js";

it("keeps the public project holdout distinct and provisionally labelled", () => {
  const dir = new URL("../datasets/team/v1/", import.meta.url);
  const cases = loadDataset(fileURLToPath(new URL("cases.json", dir)));
  const notes: Array<{ caseId: string; pr: number; resolution: string; reviewers: unknown[] }> =
    JSON.parse(readFileSync(new URL("annotations.json", dir), "utf8"));
  expect(cases).toHaveLength(20);
  expect(new Set(notes.map(row => row.pr)).size).toBe(20);
  expect(notes.map(row => row.caseId)).toEqual(cases.map(c => c.id));
  expect(notes.filter(row => row.resolution === "clean-excerpt").length).toBeGreaterThanOrEqual(5);
  for (const [i, c] of cases.entries()) {
    expect(c.origin).toBe("historical_mr");
    expect(c.status).toBe("unverified");
    expect(notes[i]?.reviewers).toHaveLength(2);
    expect(c.expectedFindings.length > 0).toBe(notes[i]?.resolution === "positive");
  }
});
