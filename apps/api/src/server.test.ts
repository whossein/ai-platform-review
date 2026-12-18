import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "node:net";
import { createReviewServer } from "./server.js";
import { MockLLMProvider } from "@ai-review/llm";

let baseUrl: string;
let server: ReturnType<typeof createReviewServer>;

beforeAll(async () => {
  server = createReviewServer({ extraProviders: [new MockLLMProvider()] });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

const DIFF = `diff --git a/src/UserList.tsx b/src/UserList.tsx
--- a/src/UserList.tsx
+++ b/src/UserList.tsx
@@ -1,1 +1,2 @@
+const API_KEY = "sk-live-abcdef123456";
`;

describe("review API", () => {
  it("reports healthy", async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("rejects a request with no diff", async () => {
    const res = await fetch(`${baseUrl}/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it("runs a review and returns structured issues", async () => {
    const res = await fetch(`${baseUrl}/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ diff: DIFF }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      markdown: string;
      total: number;
      issues: unknown[];
    };
    expect(typeof body.markdown).toBe("string");
    expect(Array.isArray(body.issues)).toBe(true);
    expect(body.total).toBeGreaterThanOrEqual(0);
  });

  it("preserves rules-only coverage across the HTTP and report boundaries", async () => {
    const res = await fetch(`${baseUrl}/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ diff: DIFF, selectedSpecialists: [] }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as {
      execution: { reviewId: string };
      json: { execution: unknown };
      metrics: { reviewId: string; agents: unknown[] };
    };
    expect(body.execution).toMatchObject({ status: "completed", mode: "rules-only", grading: { unavailableReason: "rules-only" } });
    expect(body.json.execution).toEqual(body.execution);
    expect(body.metrics.reviewId).toBe(body.execution.reviewId);
    expect(body.metrics.agents).toHaveLength(0);
  });

  it("keeps manual selection consistent between estimate and review", async ({ onTestFinished }) => {
    vi.stubEnv("AI_REVIEW_REQUIRED_AGENTS", " agent.security-reviewer ");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const selection = {
      diff: DIFF,
      selectionMode: "manual",
      selectedSpecialists: ["agent.code-reviewer", "agent.code-reviewer"],
      disabledAgents: ["agent.security-reviewer"],
      requiredAgents: ["agent.react-reviewer"],
      env: { AI_REVIEW_REQUIRED_AGENTS: "agent.react-reviewer" },
    };
    const post = (path: string) => fetch(`${baseUrl}/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(selection),
    });
    const [estimate, review] = await Promise.all([post("estimate"), post("review")]);
    expect(estimate.status).toBe(200);
    expect(review.status).toBe(200);
    const estimated = await estimate.json() as { specialists: { id: string; selected: boolean }[]; selectionMode: string; totalAgents: number };
    const reviewed = await review.json() as { metrics: { agents: { agentId: string }[] } };
    expect(estimated.selectionMode).toBe("manual");
    const ids = estimated.specialists.filter(s => s.selected).map(s => s.id).sort();
    expect(ids).toEqual(["agent.code-reviewer", "agent.security-reviewer"]);
    expect(estimated.totalAgents).toBe(2);
    expect(reviewed.metrics.agents.map(a => a.agentId).sort()).toEqual(ids);
  });

  it.each(["estimate", "review"])("rejects invalid selection on %s", async (path) => {
    for (const selection of [
      { selectionMode: "unknown" },
      { selectionMode: "manual", selectedSpecialists: [] },
      { selectionMode: "manual", selectedSpecialists: ["agent.missing"] },
    ]) {
      const res = await fetch(`${baseUrl}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ diff: DIFF, ...selection }),
      });
      expect(res.status).toBe(400);
    }
  });

  it("preserves legacy empty selection and explicit rules-only on estimate", async ({ onTestFinished }) => {
    vi.stubEnv("AI_REVIEW_REQUIRED_AGENTS", "agent.security-reviewer");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    for (const selection of [{ selectedSpecialists: [] }, { selectionMode: "rules-only", requiredAgents: ["agent.security-reviewer"] }]) {
      const res = await fetch(`${baseUrl}/estimate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ diff: DIFF, ...selection }),
      });
      expect(res.status).toBe(200);
      const body = await res.json() as { selectionMode: string; totalAgents: number };
      expect(body.selectionMode).toBe("rules-only");
      expect(body.totalAgents).toBe(0);
    }
  });

  it("404s unknown routes", async () => {
    const res = await fetch(`${baseUrl}/nope`);
    expect(res.status).toBe(404);
  });
});
