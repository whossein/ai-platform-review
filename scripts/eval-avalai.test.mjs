import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  makeClient,
  openLedger,
  upperBound,
  runComparison,
} from "./eval-avalai.mjs";

test("ledger persists reservations before transport, including failures", async () => {
  const dir = mkdtempSync(join(tmpdir(), "avalai-test-"));
  try {
    let ledger = openLedger(dir);
    assert.throws(() => openLedger(dir));
    const client = makeClient({
      key: "fake",
      ledger,
      fetchImpl: async (url, opts) => {
        assert.equal(url, "https://api.avalai.ir/v1/chat/completions");
        assert.equal(opts.redirect, "error");
        assert.ok(
          readFileSync(join(dir, "ledger.jsonl"), "utf8").includes(
            "reservedNanoUsd",
          ),
        );
        throw new Error("network failure");
      },
    });
    await assert.rejects(
      client("gpt-5.6-luna", [{ role: "user", content: "test" }], 100),
    );
    const spent = ledger.reservedNanoUsd;
    ledger.close();
    ledger = openLedger(dir);
    assert.equal(ledger.reservedNanoUsd, spent);
    assert.throws(() => ledger.reserve(500_000_000, "gpt-5.6-luna", "hash"));
    ledger.close();
    assert.throws(() => upperBound("x", "other", 100));
    assert.throws(() => upperBound("x", "gpt-5-nano", 1601));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("three repetitions use identical outputs for dedup on and off", async () => {
  const cases = Array.from({ length: 20 }, (_, i) => ({
    id: String(i),
    diff: "diff",
    inputFiles: [{ path: "a.ts", content: "x" }],
    expectedFindings: [],
  }));
  const reports = new Map();
  let calls = 0;
  await runComparison({
    cases,
    datasetSha256: "fixture",
    client: async () => {
      calls++;
      return {
        content: JSON.stringify({
          findings: [
            {
              file: "a.ts",
              line: 1,
              category: "correctness",
              severity: "high",
              title: "Bug",
              description: "Problem",
            },
          ],
        }),
        costUsd: 0.001,
      };
    },
    dedup: async (issues) => ({ issues }),
    diagnose: () => ({
      duplicateCount: 0,
      matchedExpectedIds: [],
      importantExpectedIds: [],
    }),
    evaluate: (items) => ({ tp: 0, fp: items.length, fn: 0 }),
    save: (name, data) => reports.set(name, data),
  });
  assert.equal(calls, 120);
  assert.equal(reports.size, 12);
  assert.deepEqual(
    reports.get("gpt-5-nano-dedup-off-1.json").cases.map((c) => c.counts),
    reports.get("gpt-5-nano-dedup-on-1.json").cases.map((c) => c.counts),
  );
});
