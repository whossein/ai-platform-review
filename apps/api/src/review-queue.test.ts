import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, writeFile, rm, mkdir, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ReviewQueue, QueueFullError } from "./review-queue.js";

const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(test: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) { if (await test()) return; await delay(10); }
  throw Error("Timed out");
}
const input = (key: string, userId = "u") => ({
  userId, projectId: "p", mrUrl: "https://git.example/g/p/-/merge_requests/7?token=secret#x",
  idempotencyKey: key,
});

describe("ReviewQueue", () => {
  it("bounds waiting jobs, deduplicates per user, cancels and runs FIFO", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "queue-"));
    const q = await ReviewQueue.open({ file: path.join(dir, "jobs.json"), concurrency: 1, maxWaiting: 3 });
    try {
      const a = await q.enqueue(input("a"));
      expect((await q.enqueue(input("a"))).id).toBe(a.id);
      const b = await q.enqueue(input("b"));
      const c = await q.enqueue(input("a", "other"));
      await expect(q.enqueue(input("d"))).rejects.toBeInstanceOf(QueueFullError);
      expect(await q.cancel(b.id, "other")).toBe(false);
      expect(await q.cancel(b.id, "u")).toBe(true);
      const order: string[] = [];
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      await q.start(async j => { order.push(j.id); if (j.id === a.id) await gate; });
      await until(async () => (await q.get(a.id))?.status === "running");
      expect(await q.cancel(a.id, "u")).toBe(false);
      release();
      await until(async () => (await q.get(c.id))?.status === "succeeded");
      expect(order).toEqual([a.id, c.id]);
      expect(await q.list("u")).toHaveLength(2);
      const data = await readFile(path.join(dir, "jobs.json"), "utf8");
      expect(data).not.toContain("secret");
      expect(data).not.toContain("?token");
    } finally { await q.close(); await rm(dir, { recursive: true, force: true }); }
  });
  it("persists execution metadata for partial reviews", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "queue-"));
    const file = path.join(dir, "jobs.json");
    const q = await ReviewQueue.open({ file });
    const execution = { reviewId: "review-1", mode: "ai" as const, status: "partial" as const,
      reasons: ["budget-exhausted"], specialists: [], stages: [], workflowStatus: "completed" as const, finalized: true };
    try {
      const job = await q.enqueue(input("partial"));
      await q.start(async () => execution);
      await until(async () => (await q.get(job.id))?.status === "succeeded");
      expect((await q.get(job.id))?.execution).toEqual(execution);
      expect(JSON.parse(await readFile(file, "utf8"))[0].execution).toEqual(execution);
    } finally { await q.close(); await rm(dir, { recursive: true, force: true }); }
  });
  it("recovers interrupted work and expires old history", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "queue-"));
    const file = path.join(dir, "jobs.json");
    await writeFile(file, JSON.stringify([
      { id: "a", userId: "u", projectId: "p", mrUrl: input("a").mrUrl, status: "running", createdAt: Date.now(), startedAt: Date.now() },
      { id: "b", userId: "u", projectId: "p", mrUrl: input("b").mrUrl, status: "failed", createdAt: 1, finishedAt: 1 },
    ]));
    const q = await ReviewQueue.open({ file, historyMs: 1000 });
    try {
      expect((await q.get("a"))?.status).toBe("queued");
      expect(await q.get("b")).toBeUndefined();
      await q.start(async () => { throw Error("secret"); });
      await until(async () => (await q.get("a"))?.status === "failed");
      expect(await readFile(file, "utf8")).not.toContain("secret");
    } finally { await q.close(); await rm(dir, { recursive: true, force: true }); }
  });
  it("retries saving a completed result without running the worker again", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "queue-"));
    const live = path.join(dir, "live");
    await mkdir(live);
    const q = await ReviewQueue.open({ file: path.join(live, "jobs.json") });
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    try {
      const job = await q.enqueue(input("retry"));
      await q.start(async () => { calls++; await gate; });
      await until(async () => (await q.get(job.id))?.status === "running");
      await rename(live, live + "-off");
      release();
      await until(async () => q.health().persistenceRetrying);
      await rename(live + "-off", live);
      await until(async () => (await q.get(job.id))?.status === "succeeded");
      expect(calls).toBe(1);
      expect(q.health().persistenceRetrying).toBe(false);
    } finally { release(); await q.close(); await rm(dir, { recursive: true, force: true }); }
  });
  it("rejects credentials and non-MR URLs", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "queue-"));
    const q = await ReviewQueue.open({ file: path.join(dir, "jobs.json") });
    try {
      await expect(q.enqueue({ ...input("a"), mrUrl: "https://user:pass@git.example/pull/1" })).rejects.toThrow();
      await expect(q.enqueue({ ...input("a"), mrUrl: "https://git.example/repo" })).rejects.toThrow();
    } finally { await q.close(); await rm(dir, { recursive: true, force: true }); }
  });
});
