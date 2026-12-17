#!/usr/bin/env node
// Isolated burst test. Run after npm run build. All services and data are disposable.
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = path.join(root, "dist/server.cjs");
if (!existsSync(server)) throw Error("Run npm run build first");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const send = (res, body, status = 200) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
async function listen(handler) {
  const s = http.createServer(handler);
  await new Promise(r => s.listen(0, "127.0.0.1", r));
  return s;
}
let llmCalls = 0;
const llm = await listen((req, res) => {
  req.resume();
  req.on("end", async () => {
    llmCalls++;
    await sleep(80);
    send(res, { id: "mock", model: "mock", choices: [{ message: { role: "assistant",
      content: JSON.stringify({ issues: [{ title: "Synthetic SQL injection", description: "Synthetic finding",
        severity: "high", confidence: 0.9, reason: "test", suggestion: "parameterize",
        file: "src/db.ts", line: 1, category: "security" }], confidence: 0.9, summary: "test" })
    }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } });
  });
});
const source = "export const query = (id: string) => 'SELECT ' + id;\n";
const git = await listen((req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  if (p.endsWith("/merge_requests/7")) return send(res, { iid: 7, title: "Synthetic", source_branch: "feature", target_branch: "main", state: "opened" });
  if (p.endsWith("/merge_requests/7/diffs")) return send(res, [{ old_path: "src/db.ts", new_path: "src/db.ts", new_file: true, diff: "@@ -0,0 +1 @@\n+" + source }]);
  if (p.endsWith("/repository/tree")) return send(res, [{ type: "blob", path: "src/db.ts", id: "blob" }]);
  if (p.endsWith("/raw")) { res.writeHead(200, { "content-type": "text/plain" }); return res.end(source); }
  if (p.includes("/repository/commits/")) return send(res, { id: "a".repeat(40) });
  if (p.endsWith("/repository/branches")) return send(res, [{ name: "main" }]);
  if (p === "/api/v4/projects/team/app") return send(res, { default_branch: "main" });
  return send(res, {}, 404);
});
const portProbe = await listen((_req, res) => res.end());
const port = portProbe.address().port;
await new Promise(r => portProbe.close(r));
const base = `http://127.0.0.1:${port}`;
const gl = `http://127.0.0.1:${git.address().port}`;
const env = { AI_REVIEW_LLM_PROVIDER: "custom", AI_REVIEW_LLM_BASE_URL: `http://127.0.0.1:${llm.address().port}/v1`, AI_REVIEW_LLM_API_KEY: "synthetic" };
const cwd = mkdtempSync(path.join(os.tmpdir(), "team-load-"));
const child = spawn(process.execPath, ["--require", path.join(root, "scripts/e2e-isolation.cjs"), server, "--port", String(port)], {
  cwd, env: { PATH: process.env.PATH, NODE_ENV: "production", GITLAB_BASE_URL: gl,
    AI_REVIEW_LLM_ALLOWED_ORIGINS: env.AI_REVIEW_LLM_BASE_URL }, stdio: "ignore"
});
async function api(method, url, body, token) {
  const r = await fetch(base + url, { method, signal: AbortSignal.timeout(120000),
    headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})), retry: r.headers.get("retry-after") };
}
function expect(ok, message) { if (!ok) throw Error(message); }
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + "/api/health")).ok) { ready = true; break; } } catch {}
    await sleep(100);
  }
  expect(ready, "server did not start");
  const password = "SyntheticPass123!";
  const setup = await api("POST", "/api/auth/setup", { name: "Admin", email: "admin@example.test", password, passwordConfirmation: password });
  expect(setup.status === 201, "setup failed");
  const admin = (await api("POST", "/api/auth/login", { email: "admin@example.test", password })).body.token;
  const mr = gl + "/team/app/-/merge_requests/7";
  const initial = await api("POST", "/api/review", { diff: mr, env }, admin);
  expect(initial.status === 200, "initial review failed " + initial.status);
  const pid = initial.body.project.id;
  const users = [];
  for (let i = 0; i < 50; i++) {
    const email = `user${i}@example.test`;
    const created = await api("POST", "/api/users", { name: "User " + i, email, password, role: "MEMBER" }, admin);
    expect(created.status === 201, "create user " + i);
    const membership = await api("POST", `/api/projects/${pid}/members`, { userId: created.body.user.id, projectRole: "REVIEWER" }, admin);
    expect(membership.status === 201, "membership " + i);
    const token = (await api("POST", "/api/auth/login", { email, password })).body.token;
    expect(token, "login " + i);
    users.push(token);
  }
  let expectedHistory = 1;
  for (const size of [10, 25, 50]) {
    const start = performance.now();
    const results = await Promise.all(users.slice(0, size).map(async (token, i) => {
      const t = performance.now();
      const r = await api("POST", "/api/review", { projectId: pid, diff: mr, env: { ...env, AI_REVIEW_LLM_MODEL: `load-${size}-${i}` } }, token);
      return { status: r.status, ms: Math.round(performance.now() - t), valid: r.status === 200
        ? r.body.project?.id === pid && r.body.issues?.length > 0 : r.status === 429 && r.retry === "5" };
    }));
    const elapsed = Math.round(performance.now() - start);
    const statuses = {};
    for (const r of results) statuses[r.status] = (statuses[r.status] || 0) + 1;
    const times = results.map(r => r.ms).sort((a,b) => a-b);
    const percentile = p => times[Math.ceil(p * times.length) - 1];
    expectedHistory += statuses[200] || 0;
    const detail = await api("GET", `/api/projects/${pid}`, undefined, admin);
    const metrics = (await api("GET", "/api/admin/review-metrics", undefined, admin)).body;
    console.log(JSON.stringify({ users: size, statuses, elapsedMs: elapsed, p50Ms: percentile(.5), p95Ms: percentile(.95), history: detail.body.reviews?.length, active: metrics.active, peak: metrics.peak, llmCalls }));
    expect(results.every(r => r.valid), "unexpected status or invalid result");
    expect((statuses[200] || 0) > 0 && (statuses[429] || 0) > 0, "expected success and capacity rejection");
    expect(detail.body.reviews?.length === expectedHistory, "history mismatch");
    expect(metrics.active === 0 && metrics.peak <= metrics.maxActive, "slot integrity");
  }
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const ended = new Promise(r => child.once("exit", r));
    child.kill();
    await ended;
  }
  git.close(); llm.close();
  rmSync(cwd, { recursive: true, force: true });
}
