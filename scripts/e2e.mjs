#!/usr/bin/env node
/**
 * End-to-end smoke test (run `npm run build && npm run e2e`).
 *
 * Boots the built server (dist/server.cjs) in a temp directory against a fake
 * GitLab and a fake OpenAI-compatible LLM, then checks the main product flow:
 * MR URL -> auto-registered project -> multi-agent review -> index ->
 * index-aware review context -> RBAC for non-admin users.
 */
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(ROOT, "dist", "server.cjs");
if (!existsSync(SERVER)) {
  console.error("dist/server.cjs not found - run `npm run build` first.");
  process.exit(2);
}

const FILES = {
  "src/db.ts":
    "import { conn } from './conn';\nexport function q(id: string) {\n  return conn.query(`SELECT * FROM users WHERE id = ${id}`);\n}\n",
  "src/conn.ts": "export const conn = { query: (s: string) => s };\n",
  "src/app.ts":
    "import { q } from './db';\nimport { conn } from './conn';\nexport const run = () => q('1') && conn;\n",
};

const listen = (handler) =>
  new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
const send = (res, obj, status = 200) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
};

const llmPrompts = [];
let releaseBatch;
let markStarted;

const llm = await listen((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", async () => {
    if (markStarted) {
      markStarted();
      await releaseBatch;
    }
    try {
      const messages = JSON.parse(body).messages ?? [];
      llmPrompts.push(messages.map((m) => String(m.content)).join("\n"));
    } catch {}
    send(res, {
      id: "fake",
      model: "fake",
      choices: [
        {
          message: {
            role: "assistant",
            content: JSON.stringify({
              issues: [
                {
                  title: "SQL injection",
                  description: "id interpolated into SQL",
                  severity: "high",
                  confidence: 0.9,
                  reason: "string-built query",
                  suggestion: "use params",
                  file: "src/db.ts",
                  line: 3,
                  category: "security",
                },
              ],
              confidence: 0.9,
              summary: "ok",
            }),
          },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    });
  });
});
let approvals = 0,
  commits = [],
  comments = 0;
let writes = 0,
  hits = 0,
  personal = 0;
const denied = await listen((q, r) => {
  hits++;
  send(r, {});
});
const gitlab = await listen((req, res) => {
  if (req.method === "POST") writes++;
  if (req.headers["private-token"] === "lab-personal-token-123456") personal++;
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.endsWith("/merge_requests/7"))
    return send(res, {
      iid: 7,
      title: "Team",
      source_branch: "feature/x",
      target_branch: "main",
      state: "opened",
    });
  if (p.endsWith("/discussions")) {
    if (req.method === "GET") return send(res, []);
    comments++;
    return send(res, { id: "d", notes: [{ id: 1, body: "review" }] }, 201);
  }
  if (p.endsWith("/approve")) {
    approvals++;
    return send(res, {});
  }
  if (p.endsWith("/repository/commits")) {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      commits.push(JSON.parse(b));
      send(res, { id: "synthetic" }, 201);
    });
    return;
  }
  if (p.endsWith("/merge_requests/7/diffs")) {
    const diff =
      "@@ -0,0 +1,4 @@\n" +
      FILES["src/db.ts"]
        .split("\n")
        .filter(Boolean)
        .map((l) => "+" + l)
        .join("\n") +
      "\n";
    return send(res, [{ old_path: "src/db.ts", new_path: "src/db.ts", new_file: true, diff }]);
  }
  if (p === "/api/v4/projects/team/app" || p === "/api/v4/projects/team/other")
    return send(res, { default_branch: "main" });
  if (p.endsWith("/repository/branches"))
    return send(res, [{ name: "feature/x" }, { name: "main" }, { name: "develop" }]);
  if (p.endsWith("/repository/commits/main")) return send(res, { id: "a".repeat(40) });
  if (p.endsWith("/repository/tree"))
    return send(
      res,
      Object.keys(FILES).map((f, i) => ({ type: "blob", path: f, id: "blob" + i })),
    );
  const m = /\/repository\/files\/(.+)\/raw$/.exec(p);
  if (m && FILES[m[1]]) {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end(FILES[m[1]]);
  }
  send(res, { message: "not found" }, 404);
});

const gl = `http://127.0.0.1:${gitlab.address().port}`;
const llmUrl = `http://127.0.0.1:${llm.address().port}/v1`;
const port = 39000 + Math.floor(Math.random() * 900);
const base = `http://127.0.0.1:${port}`;
const cwd = mkdtempSync(path.join(os.tmpdir(), "ai-review-e2e-"));
let srv;
const start = (opts = {}) =>
  (srv = spawn(
    process.execPath,
    ["--require", path.join(ROOT, "scripts", "e2e-isolation.cjs"), SERVER, "--port", String(port)],
    {
      cwd,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        WEB_DIST: path.join(ROOT, "apps", "web", "dist"),
        GITLAB_BASE_URL: gl,
        AI_REVIEW_LLM_ALLOWED_ORIGINS: llmUrl,
        ...opts,
      },
      stdio: "ignore",
    },
  ));

async function stop() {
  if (srv.exitCode !== null || srv.signalCode !== null) return;
  const done = new Promise((resolve) => srv.once("exit", resolve));
  srv.kill();
  await done;
}
start();
const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failures.push(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (method, url, body, token) => {
  const r = await fetch(base + url, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const waitIndex = async (pid, token) => {
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    const s = (await api("GET", `/api/projects/${pid}/index`, null, token)).body;
    if (s.job && !["queued", "running"].includes(s.job.status)) return s;
  }
  return undefined;
};

try {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(base + "/api/health")).ok) break;
    } catch {}
    await sleep(200);
  }
  for (const route of ["/", "/reviews/example"]) {
    const page = await fetch(base + route);
    check(`serve app shell at ${route}`, page.ok && (await page.text()).includes('id="root"'));
  }
  const setup = await api("POST", "/api/auth/setup", {
    name: "Admin",
    email: "a@x.io",
    password: "AdminPass123!",
    passwordConfirmation: "AdminPass123!",
  });
  check("first-run admin setup", setup.status === 201, JSON.stringify(setup.body));
  const admin = (await api("POST", "/api/auth/login", { email: "a@x.io", password: "AdminPass123!" })).body
    .token;
  check(
    "unauthenticated review is rejected",
    (await api("POST", "/api/review", { diff: "x" })).status === 401,
  );

  const env = {
    AI_REVIEW_LLM_PROVIDER: "custom",
    AI_REVIEW_LLM_BASE_URL: llmUrl,
    AI_REVIEW_LLM_API_KEY: "k",
  };
  const mr = `${gl}/team/app/-/merge_requests/7`;

  const r1 = await api("POST", "/api/review", { diff: mr, env }, admin);
  check("review from MR URL succeeds", r1.status === 200, JSON.stringify(r1.body));
  check(
    "project auto-registered from URL",
    r1.body.project?.repositoryPath === "team/app" && r1.body.mergeRequest?.mrNumber === "7",
  );
  check(
    "multiple specialist agents ran",
    new Set(llmPrompts.map((p) => /You are the (.+?)\. FOCUS/.exec(p)?.[1])).size >= 2,
    `prompts=${llmPrompts.length}`,
  );
  check(
    "duplicate findings are consolidated",
    (r1.body.issues ?? []).filter((i) => /sql/i.test(i.title)).length === 1,
  );
  check(
    "cache metrics are reported",
    typeof r1.body.metrics?.cacheMisses === "number" && r1.body.metrics.cacheMisses > 0,
    JSON.stringify(r1.body.metrics),
  );

  const list = await api("GET", "/api/projects", null, admin);
  const pid = list.body.projects?.[0]?.id;
  check(
    "project listed with one MR",
    list.body.projects?.length === 1 && list.body.projects[0].mergeRequestCount === 1,
  );

  const first = await waitIndex(pid, admin);
  check(
    "auto-index ran after first review",
    first?.job?.status === "succeeded" && first.index?.stats.indexedFilesCount === 3,
    JSON.stringify(first?.job),
  );

  llmPrompts.length = 0;
  const r2 = await api(
    "POST",
    "/api/review",
    { diff: mr, env: { ...env, AI_REVIEW_LLM_MODEL: "other-model" } },
    admin,
  );
  check(
    "second review succeeds without duplicating project/MR",
    r2.status === 200 && (await api("GET", `/api/projects/${pid}`, null, admin)).body.reviews?.length === 2,
  );
  check(
    "index context reaches the reviewers",
    llmPrompts.some((p) => p.includes("PROJECT STRUCTURE") && p.includes("src/app.ts")),
    `prompts=${llmPrompts.length}`,
  );

  const br = await api("GET", `/api/projects/${pid}/index/branches`, null, admin);
  check(
    "branch list has the default branch first",
    br.body.defaultBranch === "main" &&
      JSON.stringify(br.body.branches) === JSON.stringify(["main", "develop", "feature/x"]),
    JSON.stringify(br.body),
  );

  const re = await api("POST", `/api/projects/${pid}/index`, {}, admin);
  check("manual re-index accepted", re.status === 202);
  const again = await waitIndex(pid, admin);
  check(
    "re-index reuses unchanged files",
    again?.index?.stats.reusedFilesCount === 3 && again.index.stats.downloadedFilesCount === 0,
    JSON.stringify(again?.index?.stats),
  );

  const cat = await api("GET", "/api/review-catalog", null, admin);
  check(
    "review catalog lists real agents and rules",
    cat.status === 200 &&
      cat.body.agents.some((a) => a.id === "agent.contributing-reviewer") &&
      !cat.body.agents.some((a) => a.id === "agent.dead-code-analyzer") &&
      cat.body.rules.length > 30,
    JSON.stringify(cat.body).slice(0, 200),
  );
  check("review catalog needs login", (await api("GET", "/api/review-catalog")).status === 401);
  check(
    "security reviewer cannot be disabled",
    (
      await api(
        "PUT",
        `/api/projects/${pid}/review-config`,
        { disabledAgents: ["agent.security-reviewer"] },
        admin,
      )
    ).status === 400,
  );
  check(
    "security rule cannot be silenced project-wide",
    (await api("PUT", `/api/projects/${pid}/review-config`, { disabledRules: ["secret.hardcoded"] }, admin))
      .status === 400,
  );
  const cfg = await api(
    "PUT",
    `/api/projects/${pid}/review-config`,
    {
      disabledAgents: ["agent.performance-reviewer"],
      agentInstructions: { "agent.code-reviewer": "E2E-GUIDANCE-MARK" },
      disabledRules: ["no-console"],
    },
    admin,
  );
  check(
    "review settings saved",
    cfg.status === 200 && cfg.body.project.disabledAgents?.[0] === "agent.performance-reviewer",
    JSON.stringify(cfg.body),
  );
  llmPrompts.length = 0;
  const r3 = await api(
    "POST",
    "/api/review",
    { diff: mr, env: { ...env, AI_REVIEW_LLM_MODEL: "model-three" } },
    admin,
  );
  const focusOf = (p) => /You are the (.+?)\. FOCUS/.exec(p)?.[1];
  check(
    "disabled agent does not run in a real review",
    r3.status === 200 &&
      llmPrompts.length > 0 &&
      !llmPrompts.some((p) => focusOf(p) === "Performance Reviewer"),
    `focus=${[...new Set(llmPrompts.map(focusOf))]}`,
  );
  check(
    "agent instructions reach only that agent",
    llmPrompts.filter((p) => p.includes("E2E-GUIDANCE-MARK")).every((p) => focusOf(p) === "Code Reviewer") &&
      llmPrompts.some((p) => p.includes("E2E-GUIDANCE-MARK")),
    `focus=${llmPrompts.filter((p) => p.includes("E2E-GUIDANCE-MARK")).map(focusOf)}`,
  );

  await api(
    "POST",
    "/api/users",
    { name: "Mem", email: "m@x.io", password: "MemberPass123!", role: "MEMBER" },
    admin,
  );
  const member = (await api("POST", "/api/auth/login", { email: "m@x.io", password: "MemberPass123!" })).body
    .token;
  for (const route of ["publish", "commit-suggestion", "apply-local"]) {
    check(
      route + " disabled even for admin",
      (
        await api(
          "POST",
          "/api/" + route,
          { diff: mr, options: { approveWhenClean: true }, localPath: cwd },
          admin,
        )
      ).status === 403,
    );
  }
  for (const route of ["suggest-code", "code-context", "estimate"]) {
    check(
      "non-member denied " + route,
      (await api("POST", "/api/" + route, { diff: mr }, member)).status === 403,
    );
  }
  check(
    "non-member cannot register MR on existing project",
    (await api("POST", "/api/projects/find-or-create", { url: mr + "9" }, member)).status === 403,
  );
  check(
    "project ID must match review URL",
    (
      await api(
        "POST",
        "/api/review",
        { projectId: pid, diff: gl + "/team/another/-/merge_requests/1", env },
        admin,
      )
    ).status === 403,
  );
  check(
    "non-member cannot list branches",
    (await api("GET", `/api/projects/${pid}/index/branches`, null, member)).status === 403,
  );
  check(
    "non-member cannot read project index",
    (await api("GET", `/api/projects/${pid}/index`, null, member)).status === 403,
  );
  check(
    "non-member cannot review an existing project",
    (await api("POST", "/api/review", { diff: mr, env }, member)).status === 403,
  );
  check(
    "non-member cannot change review settings",
    (await api("PUT", `/api/projects/${pid}/review-config`, { disabledAgents: [] }, member)).status === 403,
  );
  const mr8 = `${gl}/team/other/-/merge_requests/7`;
  const m1 = await api("POST", "/api/review", { diff: mr8, env }, member);
  check(
    "member can review a brand-new URL and owns the project",
    m1.status === 200 && (await api("GET", "/api/projects", null, member)).body.projects?.length === 1,
    `status=${m1.status} ${m1.body.error ?? ""}`,
  );
  const user = async (name) => {
    const login = { email: name + "@x.io", password: "Scenario123!" };
    const create = await api("POST", "/api/users", { ...login, name, role: "MEMBER" }, admin);
    const token = (await api("POST", "/api/auth/login", login)).body.token;
    check("create and login " + name, create.status === 201 && !!token);
    return { token, userId: create.body.user.id };
  };
  const lead = await user("Lead"),
    dev = await user("Developer"),
    qa = await user("Observer");
  const project = "/api/projects/" + pid,
    members = project + "/members";
  const status = async (name, expected, ...args) => {
    const r = await api(...args);
    check(name, r.status === expected, "got " + r.status);
    return r.body;
  };
  for (const [who, projectRole, actor] of [
    [lead, "MANAGER", admin],
    [dev, "REVIEWER", lead.token],
    [qa, "VIEWER", lead.token],
  ])
    await status("assign " + projectRole, 201, "POST", members, { userId: who.userId, projectRole }, actor);
  await status("viewer reads report", 200, "GET", project, null, qa.token);
  await status("viewer cannot review", 403, "POST", "/api/review", { diff: mr, env }, qa.token);
  await status(
    "reviewer cannot configure",
    403,
    "PUT",
    project + "/review-config",
    { disabledAgents: [] },
    dev.token,
  );
  await status(
    "manager edits settings",
    200,
    "PUT",
    project + "/review-config",
    { disabledAgents: [] },
    lead.token,
  );
  await status(
    "reviewer cannot read other team",
    403,
    "GET",
    "/api/projects/" + m1.body.project.id,
    null,
    dev.token,
  );
  await status("manager cannot read global audit", 403, "GET", "/api/audit-logs", null, lead.token);
  await status(
    "personal credential",
    200,
    "POST",
    "/api/me/git-credentials/gitlab",
    { token: "lab-personal-token-123456" },
    dev.token,
  );
  const queuePath = "/api/review-jobs";
  await status("queue requires login",401,"GET",queuePath);
  await status("webhook disabled by default",404,"POST","/api/hooks/gitlab",{});
  await status("queue checks membership",403,"POST",queuePath,{mrUrl:mr},member);
  await status("viewer cannot enqueue",403,"POST",queuePath,{mrUrl:mr},qa.token);
  await status("queue rejects query-bearing URL",403,"POST",queuePath,{mrUrl:mr+"?private=1"},dev.token);
  const queued = await status("reviewer queues a registered MR",202,"POST",queuePath,{mrUrl:mr},dev.token);
  const otherJobs = await status("queue scoped to signed-in account",200,"GET",queuePath,null,member);
  check("job hidden from other team",otherJobs.jobs.length===0);
  await status("other user cannot cancel job",404,"DELETE",queuePath+"/"+queued.job.id,null,member);
  let jobState;
  for(let n=0;n<80;n++){
    const list=(await api("GET",queuePath,null,dev.token)).body.jobs;
    jobState=list.find(job=>job.id===queued.job.id)?.status;
    if(jobState==="completed"||jobState==="failed") break;
    await sleep(100);
  }
  check("queued review completed",jobState==="completed",jobState);
  const job = (await api("GET",queuePath,null,dev.token)).body.jobs.find(j => j.id === queued.job.id);
  const savedPath = project + "/reviews/" + job.execution.reviewId;
  const callsBefore = llmPrompts.length;
  const saved = await status("queue opens persisted report",200,"GET",savedPath,null,qa.token);
  check("report matches queue execution",saved.execution?.reviewId === job.execution.reviewId && saved.digest?.length === 64);
  check("read does not rerun model",llmPrompts.length === callsBefore);
  await status("viewer cannot decide",403,"PATCH",savedPath,{index:0,decision:"useful"},qa.token);
  await status("legacy or expired report",404,"GET",project+"/reviews/missing",null,dev.token);
  const before = (await api("GET", project, null, admin)).body.reviews.length;
  const now = Date.now();
  const results = await Promise.all(
    [dev.token, lead.token, admin, dev.token, qa.token, member].map(async (t, i) => {
      const r = await api(
        "POST",
        "/api/review",
        { projectId: pid, diff: mr, env: { ...env, AI_REVIEW_LLM_MODEL: "team-" + i } },
        t,
      );
      return [r.status, Date.now() - now, r.body.project?.id === pid, r.body.issues?.length];
    }),
  );
  console.log("BATCH", JSON.stringify(results));
  check(
    "parallel review permissions and findings",
    results.every(([code, ms, ok, n], i) => (i < 4 ? code === 200 && ok && n > 0 : code === 403)),
  );
  await status(
    "team manager cannot read server metrics",
    403,
    "GET",
    "/api/admin/review-metrics",
    null,
    lead.token,
  );
  const metrics = await status(
    "admin can monitor reviews",
    200,
    "GET",
    "/api/admin/review-metrics",
    null,
    admin,
  );
  check(
    "review slots released and denials counted",
    metrics.active === 0 && metrics.completed >= 4 && metrics.denied >= 2,
  );
  const after = (await api("GET", project, null, admin)).body.reviews.length;
  console.log("REVIEWS", before, after);
  const decisionPath = project + "/reviews/" + (await api("GET",project,null,admin)).body.reviews[0].id;
  await status("reviewer decides on finding",204,"PATCH",decisionPath,{index:0,decision:"useful"},dev.token);
  check("four reviews recorded", after === before + 4);
  check("personal token delivered to local Git", personal > 0);
  await status(
    "demote reviewer",
    200,
    "PATCH",
    members + "/" + dev.userId,
    { projectRole: "VIEWER" },
    lead.token,
  );
  await status("existing session loses review", 403, "POST", "/api/review", { diff: mr, env }, dev.token);
  await status("remove observer", 200, "DELETE", members + "/" + qa.userId, null, lead.token);
  await status("removed user loses read", 403, "GET", project, null, qa.token);
  await status("removed user loses report",403,"GET",savedPath,null,qa.token);
  const bad = "http://127.0.0.1:" + denied.address().port + "/v1";
  const badRes = await api(
    "POST",
    "/api/test-provider",
    { provider: "custom", baseUrl: bad, apiKey: "dummy", model: "test" },
    admin,
  );
  check("unapproved provider blocked", hits === 0 && badRes.body.ok !== true);
  check("no Git write", writes === 0);
  const audit = await status("admin reads audit", 200, "GET", "/api/audit-logs", null, admin);
  check("audit has records", audit.logs?.length > 0);
  check("audit contains no raw credential", !JSON.stringify(audit).includes("lab-personal-token-123456"));
  const fs = await import("node:fs");
  check(
    "no plaintext in credential file",
    !fs.readFileSync(cwd + "/.data/credentials.json", "utf8").includes("lab-personal-token-123456"),
  );

  await stop();
  // Cold backup drill with disposable data. Boot from a copy, never the original.
  const original = path.join(cwd, "offline-copy");
  fs.renameSync(path.join(cwd, ".data"), original);
  fs.cpSync(original, path.join(cwd, ".data"), { recursive: true });
  start({ CREDENTIAL_ENCRYPTION_KEY: "different-key" });
  const code = await Promise.race([new Promise((r) => srv.once("exit", r)), sleep(2500)]);
  check("wrong key prevents startup", code === 1);
  if (code === undefined) await stop();
  start();
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(base + "/api/health")).ok) break;
    } catch {}
    await sleep(100);
  }
  const restored = await status("session after restart", 200, "GET", project, null, admin);
  const reopened = await status("reopen report after restart",200,"GET",decisionPath,null,dev.token);
  check("finding decision survives restart",reopened.findings?.[0]?.decision==="useful");
  check("history survives backup and restart", restored.reviews.length === after);
  check("job history survives backup and restart",(await api("GET",queuePath,null,dev.token)).body.jobs.some(j=>j.id===queued.job.id && j.status==="completed"));
  const restoredAudit = await status("restored audit readable", 200, "GET", "/api/audit-logs", null, admin);
  check("audit records survive restore", restoredAudit.total >= audit.total);
  const credentials = await status(
    "restored credentials readable",
    200,
    "GET",
    "/api/me/git-credentials",
    null,
    dev.token,
  );
  check("credential is present after restore", JSON.stringify(credentials).includes("gitlab"));
  await status("removal survives restart", 403, "GET", project, null, qa.token);
  await status("demotion survives restart", 403, "POST", "/api/review", { diff: mr, env }, dev.token);

  check(
    "second team owns its review",
    (await api("GET", "/api/projects/" + m1.body.project.id, null, member)).body.reviews.length === 1,
  );
  fs.writeFileSync(cwd + "/fail-once", "1");
  await status(
    "simulated write failure reported",
    500,
    "PUT",
    project + "/review-config",
    { disabledAgents: ["agent.performance-reviewer"] },
    lead.token,
  );
  check(
    "failed update rolled back in memory",
    !(await api("GET", project, null, admin)).body.project.disabledAgents?.includes(
      "agent.performance-reviewer",
    ),
  );
  await status(
    "queue resumes on unrelated project",
    200,
    "PUT",
    "/api/projects/" + m1.body.project.id + "/review-config",
    { disabledAgents: [] },
    admin,
  );
  await stop();
  const repo = cwd + "/fixture";
  fs.mkdirSync(repo);
  fs.writeFileSync(repo + "/x.ts", "let x=1;");
  start({ AI_REVIEW_ALLOW_PUBLISH: "true", AI_REVIEW_ALLOW_COMMIT: "true", AI_REVIEW_LOCAL_ROOT: repo });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(base + "/api/health")).ok) break;
    } catch {}
    await sleep(100);
  }
  check(
    "failed update absent after unrelated save and restart",
    !(await api("GET", project, null, admin)).body.project.disabledAgents?.includes(
      "agent.performance-reviewer",
    ),
  );
  const hints = async (token, body) => (await api("POST", "/api/review-actions", body, token)).body;
  const managerHints = await hints(lead.token, { diff: mr });
  check(
    "manager UI hides restricted actions",
    managerHints.publish === false && managerHints.commit === false,
  );
  const adminHints = await hints(admin, { diff: mr });
  check("admin UI offers enabled Git actions", adminHints.publish && adminHints.commit);
  check(
    "admin UI offers local action only for allowed root",
    (await hints(admin, { localPath: repo })).local && !(await hints(admin, { localPath: cwd })).local,
  );
  const git = { diff: mr, env: { GITLAB_TOKEN: "lab-only" }, issues: [] };
  const local = {
    localPath: repo,
    issues: [
      {
        accepted: true,
        title: "Review",
        severity: "high",
        reason: "test",
        location: { file: "x.ts", line: 1 },
      },
    ],
  };
  const commit = {
    ...git,
    file: "src/db.ts",
    startLine: 1,
    endLine: 1,
    original: FILES["src/db.ts"].split("\n")[0],
    code: "// test only",
  };
  for (const [route, body] of [
    ["apply-local", local],
    ["publish", git],
    ["commit-suggestion", commit],
  ])
    await status("manager denied " + route + " when enabled", 403, "POST", "/api/" + route, body, lead.token);
  await status(
    "approval remains off",
    403,
    "POST",
    "/api/publish",
    { ...git, options: { approveWhenClean: true } },
    admin,
  );
  const publication = { ...git, reviewDigest: r1.body.reviewDigest, issues: [{ ...r1.body.issues[0], accepted: true }] };
  const published = await api("POST", "/api/publish", publication, admin);
  check("admin publishes selected finding", published.status === 200 &&
    published.body.result?.publishedIds?.[0] === publication.issues[0].id, JSON.stringify(published.body));
  check("only comment, no approval", comments > 0 && approvals === 0);
  await status("admin commits to simulator", 200, "POST", "/api/commit-suggestion", commit, admin);
  check("one simulated source branch commit", commits.length === 1 && commits[0].branch === "feature/x");
  await status("admin applies to fixture", 200, "POST", "/api/apply-local", local, admin);
  check("fixture changed", fs.readFileSync(repo + "/x.ts", "utf8").includes("Review"));
  await stop();
  start({ AI_REVIEW_MAX_ACTIVE_REVIEWS: "1" });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(base + "/api/health")).ok) break;
    } catch {}
    await sleep(100);
  }
  let release;
  releaseBatch = new Promise((resolve) => {
    release = resolve;
  });
  const began = new Promise((resolve) => {
    markStarted = resolve;
  });
  const slow = api("POST", "/api/review", { diff: mr, env }, admin);
  try {
    if (!(await Promise.race([began.then(() => true), sleep(3000).then(() => false)])))
      throw Error("Slow provider not reached");
    const busy = await status(
      "reject excess simultaneous review",
      429,
      "POST",
      "/api/review",
      { diff: mr, env },
      lead.token,
    );
    check("capacity response offers queue for registered MR", busy.queueEligible === true);
    const handoff = { mrUrl:mr, idempotencyKey:"test-retry" };
    const firstJob = await api("POST",queuePath,handoff,lead.token);
    const nextJob = await api("POST",queuePath,handoff,lead.token);
    check("retry creates only one job", firstJob.status === 202 && firstJob.body.job.id === nextJob.body.job.id);
  } finally {
    markStarted = undefined;
    release();
  }
  check("in-flight review completes normally", (await slow).status === 200);
  await status(
    "accept another review after slot release",
    200,
    "POST",
    "/api/review",
    { diff: mr, env },
    lead.token,
  );
  console.log("MOCK_WRITES", writes, comments, approvals, commits.length);
} catch (e) {
  check("no unexpected exception", false, String(e) + " " + e.stack.split("\n")[1]);
} finally {
  await stop();
  gitlab.close();
  llm.close();
  denied.close();
  rmSync(cwd, { recursive: true, force: true });
}
process.exitCode = failures.length ? 1 : 0;
