import type { ReviewExecution } from "@ai-review/core";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

export type ReviewJobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export interface ReviewJob {
  id: string;
  userId: string;
  projectId: string;
  mrUrl: string;
  status: ReviewJobStatus;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  idempotencyHash?: string;
  execution?: ReviewExecution;
}
export interface QueueOptions {
  file: string;
  concurrency?: number;
  maxWaiting?: number;
  historyMs?: number;
}
export interface EnqueueReview {
  userId: string;
  projectId: string;
  mrUrl: string;
  idempotencyKey?: string;
}
export class QueueFullError extends Error {
  constructor() { super("Review queue is full"); }
}
export type ReviewWorker = (job: Readonly<ReviewJob>) => Promise<ReviewExecution | void>;

function cleanUrl(input: string): string {
  const url = new URL(input);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      !/\/(?:-\/merge_requests|merge_requests|pull)\/\d+\/?$/.test(url.pathname)) {
    throw new Error("Invalid merge request URL");
  }
  url.search = "";
  url.hash = "";
  return url.toString();
}
function terminal(job: ReviewJob): boolean {
  return job.status !== "queued" && job.status !== "running";
}

/** Single-process queue. The file must have exactly one owning instance. */
export class ReviewQueue {
  private jobs: ReviewJob[] = [];
  private tail: Promise<void> = Promise.resolve();
  private worker?: ReviewWorker;
  private running = new Set<string>();
  private tasks = new Set<Promise<void>>();
  private closed = false;
  private readonly concurrency: number;
  private readonly maxWaiting: number;
  private readonly historyMs: number;
  private constructor(private readonly options: QueueOptions) {
    this.concurrency = options.concurrency ?? 4;
    this.maxWaiting = options.maxWaiting ?? 100;
    this.historyMs = options.historyMs ?? 86400000;
    for (const n of [this.concurrency, this.maxWaiting, this.historyMs]) {
      if (!Number.isSafeInteger(n) || n < 1) throw new Error("Invalid queue limits");
    }
  }
  static async open(options: QueueOptions): Promise<ReviewQueue> {
    const q = new ReviewQueue(options);
    await fs.mkdir(path.dirname(options.file), { recursive: true });
    try {
      const data: unknown = JSON.parse(await fs.readFile(options.file, "utf8"));
      if (!Array.isArray(data)) throw new Error("Invalid queue file");
      q.jobs = data.map((v: ReviewJob) => {
        if (!v || typeof v.id !== "string" || typeof v.userId !== "string" ||
            typeof v.projectId !== "string" || !Number.isFinite(v.createdAt) ||
            !["queued", "running", "succeeded", "failed", "cancelled"].includes(v.status)) {
          throw new Error("Invalid queue job");
        }
        // Copy only the supported fields, including when reading older files.
        return { id: v.id, userId: v.userId, projectId: v.projectId, mrUrl: cleanUrl(v.mrUrl),
          status: v.status === "running" ? "queued" : v.status, createdAt: v.createdAt,
          ...(v.status !== "running" && Number.isFinite(v.startedAt) ? { startedAt: v.startedAt } : {}),
          ...(Number.isFinite(v.finishedAt) ? { finishedAt: v.finishedAt } : {}),
          ...(v.execution && typeof v.execution.reviewId === "string" ? { execution: v.execution } : {}),
          ...(typeof v.idempotencyHash === "string" && /^[a-f0-9]{64}$/.test(v.idempotencyHash)
            ? { idempotencyHash: v.idempotencyHash } : {}) };
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await q.change(() => undefined);
    return q;
  }
  private change<T>(fn: (draft: ReviewJob[]) => T): Promise<T> {
    const op = this.tail.then(async () => {
      const draft = this.jobs.map(j => ({ ...j }));
      const cutoff = Date.now() - this.historyMs;
      for (let i = draft.length - 1; i >= 0; i--) {
        if (terminal(draft[i]!) && (draft[i]!.finishedAt ?? draft[i]!.createdAt) < cutoff) draft.splice(i, 1);
      }
      const result = fn(draft);
      const tmp = this.options.file + ".tmp." + randomUUID();
      try {
        await fs.writeFile(tmp, JSON.stringify(draft), { flag: "wx", mode: 0o600 });
        await fs.rename(tmp, this.options.file);
      } catch (error) {
        await fs.unlink(tmp).catch(() => undefined);
        throw error;
      }
      this.jobs = draft;
      return result;
    });
    this.tail = op.then(() => undefined, () => undefined);
    return op;
  }
  async enqueue(input: EnqueueReview): Promise<ReviewJob> {
    if (this.closed) throw new Error("Queue closed");
    if (!input.userId || !input.projectId) throw new Error("User and project required");
    const mrUrl = cleanUrl(input.mrUrl);
    const hash = input.idempotencyKey === undefined ? undefined :
      createHash("sha256").update(input.idempotencyKey).digest("hex");
    const job = await this.change(draft => {
      const existing = hash && draft.find(j => j.userId === input.userId && j.idempotencyHash === hash);
      if (existing) return { ...existing };
      if (draft.filter(j => j.status === "queued").length >= this.maxWaiting) throw new QueueFullError();
      const created: ReviewJob = { id: randomUUID(), userId: input.userId, projectId: input.projectId,
        mrUrl, status: "queued", createdAt: Date.now(), ...(hash ? { idempotencyHash: hash } : {}) };
      draft.push(created);
      return { ...created };
    });
    this.pump();
    return job;
  }
  async get(id: string): Promise<ReviewJob | undefined> {
    await this.tail;
    const j = this.jobs.find(j => j.id === id);
    return j && { ...j };
  }
  async list(userId: string): Promise<ReviewJob[]> {
    await this.tail;
    return this.jobs.filter(j => j.userId === userId).map(j => ({ ...j }));
  }
  async cancel(id: string, userId: string): Promise<boolean> {
    return this.change(draft => {
      const j = draft.find(j => j.id === id && j.userId === userId && j.status === "queued");
      if (!j) return false;
      j.status = "cancelled";
      j.finishedAt = Date.now();
      return true;
    });
  }
  async start(worker: ReviewWorker): Promise<void> {
    if (this.closed || this.worker) throw new Error("Queue already started or closed");
    this.worker = worker;
    this.pump();
  }
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private persistenceFailures = 0;
  private unsaved = new Set<string>();
  /** Operational health without exposing file paths or job contents. */
  health() { return { persistenceRetrying: this.persistenceFailures > 0 || this.unsaved.size > 0 }; }
  private retryDispatch(): void {
    this.persistenceFailures++;
    if (this.closed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.pump();
    }, Math.min(30000, 1000 * 2 ** Math.min(this.persistenceFailures - 1, 5)));
  }
  private pumping = false;
  private wakeRequested = false;
  private pump(): void {
    if (!this.worker || this.closed) return;
    if (this.pumping) { this.wakeRequested = true; return; }
    this.pumping = true;
    void this.dispatch().catch(() => {
      this.retryDispatch();
    }).finally(() => {
      this.pumping = false;
      if (this.wakeRequested) { this.wakeRequested = false; this.pump(); }
    });
  }
  private async dispatch(): Promise<void> {
    while (!this.closed && this.running.size < this.concurrency) {
      const job = await this.change(draft => {
        const next = draft.find(j => j.status === "queued");
        if (!next) return undefined;
        next.status = "running";
        next.startedAt = Date.now();
        return { ...next };
      });
      this.persistenceFailures = 0;
      if (!job) return;
      this.running.add(job.id);
      const task = Promise.resolve().then(() => this.worker!(job)).then(
        execution => ({ status: execution?.status === "failed" ? "failed" as const : execution?.status === "cancelled" ? "cancelled" as const : "succeeded" as const, execution }),
        () => ({ status: "failed" as const, execution: undefined }),
      ).then(async ({ status, execution }) => {
        // Keep the worker result in memory until it is durably recorded.
        // Never invoke the worker again just because the disk write failed.
        let failures = 0;
        for (;;) {
          try {
            await this.change(draft => {
              const j = draft.find(j => j.id === job.id)!;
              j.status = status;
              if (execution) j.execution = execution;
              j.finishedAt = Date.now();
            });
            this.unsaved.delete(job.id);
            break;
          } catch {
            this.unsaved.add(job.id);
            failures++;
            if (this.closed) throw new Error("Queue closed before result could be saved");
            await new Promise(resolve => setTimeout(resolve, Math.min(30000, 1000 * 2 ** Math.min(failures - 1, 5))));
          }
        }
      }).finally(() => {
        this.running.delete(job.id);
      });
      this.tasks.add(task);
      void task.then(() => this.finished(task), () => this.finished(task));
    }
  }
  private finished(task: Promise<void>): void {
    this.tasks.delete(task);
    // Dispatch may still be finishing its current pass.
    setImmediate(() => this.pump());
  }
  async close(): Promise<void> {
    this.closed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    while (this.pumping || this.tasks.size) {
      await Promise.allSettled([...this.tasks]);
      await new Promise<void>(r => setImmediate(r));
    }
    await this.tail;
  }
}
