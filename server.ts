import { createHash } from "node:crypto";
import { savedReport } from "./apps/api/src/saved-report.js";
import { persistAndAuditReview } from "./apps/api/src/review-audit.js";
import { repositoryFiles } from "./apps/api/src/handlers/repository-files.js";
import { ReviewQueue, QueueFullError, type ReviewJob } from "./apps/api/src/review-queue.js";
import { parseGitLabWebhook } from "./apps/api/src/handlers/gitlab-webhook.js";
import express from "express";
import { rateLimit } from "express-rate-limit";
import path from "path";
import {
  SPECIALISTS,
  makeSpecialistDefinition,
  makeSpecialistHandler,
  loadDotEnv,
} from "@ai-review/shared";
import { MapAgentRegistry } from "@ai-review/agent-runtime";
import { PersistentMemoryStore } from "@ai-review/memory";
import type { GitCredentialProvider, Project, ProjectId, ProjectMergeRequest, SafeUser } from "@ai-review/core";
import {
  buildEffectiveEnv,
  estimateHandler,
  reviewHandler,
  publishHandler,
  applyLocalHandler,
  codeContextHandler,
  suggestCodeHandler,
  commitSuggestionHandler,
  modelsHandler,
  testProviderHandler,
  testGitConnectionHandler,
  listProjectsHandler,
  getProjectDetailsHandler,
  createProjectHandler,
  updateProjectHandler,
  optimizeProjectInstructionsHandler,
  findOrCreateProjectHandler,
  recordReviewHandler,
  submitFeedbackHandler,
  removeSuppressedRuleHandler,
  reviewCatalogHandler,
  updateReviewConfigHandler,
  deleteProjectHandler,
  attachMergeRequestMeta,
  gradeMergeRequestHandler,
  clearMergeRequestGradeHandler,
  listProjectDevelopersHandler,
  estimateMergeRequestAiUsageHandler,
  getAuthStatusHandler,
  setupFirstAdminHandler,
  loginHandler,
  logoutHandler,
  updateProfileHandler,
  changePasswordHandler,
  listSessionsHandler,
  revokeSessionHandler,
  listUsersHandler,
  getUserHandler,
  createUserHandler,
  updateUserHandler,
  setUserStatusHandler,
  setUserRoleHandler,
  resetUserPasswordHandler,
  deleteUserHandler,
  getGitCredentialsHandler,
  setGitCredentialHandler,
  deleteGitCredentialHandler,
  listProjectMembersHandler,
  addProjectMemberHandler,
  updateProjectMemberRoleHandler,
  removeProjectMemberHandler,
  getAuditLogsHandler,
  startProjectIndexHandler,
  cancelProjectIndexHandler,
  listProjectBranchesHandler,
  getProjectIndexHandler,
  getProjectIndexHistoryHandler,
  startProjectScanHandler,
  cancelProjectScanHandler,
  getProjectScanHandler,
  ensureProjectIndexed,
  buildProjectReviewContext,
} from "./apps/api/src/handlers/index.js";
import { ProjectIndexStore, IndexJobManager } from "@ai-review/project-index";
import { ProjectStore, instructionsForPrompt } from "./apps/api/src/project-store.js";
import { ScanStore, ScanJobManager } from "./apps/api/src/scan-manager.js";
import { gitActionAllowed, localWriteAllowed } from "./apps/api/src/security/action-policy.js";
import { SecurityContext } from "./apps/api/src/security/index.js";

/** Request with the signed-in user attached by requireAuth (or populateAuth on optional routes). */
type AuthedRequest = express.Request & { user: SafeUser; session: unknown };

const getUser = (req: express.Request): SafeUser => (req as AuthedRequest).user;

/** Fields the route handlers read from a thrown error. */
interface HttpError {
  status?: number;
  code?: string;
  message?: string;
  existingProject?: unknown;
  latencyMs?: number;
}

loadDotEnv();

// Map AI Studio's default Gemini API key to this project's expected variables
if (process.env.GEMINI_API_KEY) {
  if (!process.env.AI_REVIEW_LLM_API_KEY) {
    process.env.AI_REVIEW_LLM_API_KEY = process.env.GEMINI_API_KEY;
  }
  if (!process.env.AI_REVIEW_LLM_PROVIDER) {
    process.env.AI_REVIEW_LLM_PROVIDER = "gemini";
  }
}

if (process.env.AVALAI_API_KEY && !process.env.AI_REVIEW_AVALAI_API_KEY) {
  process.env.AI_REVIEW_AVALAI_API_KEY = process.env.AVALAI_API_KEY;
}

async function startServer() {
  const app = express();
  const portArgIndex = process.argv.indexOf("--port");
  const cliPort = portArgIndex !== -1 ? parseInt(process.argv[portArgIndex + 1], 10) : undefined;
  const envPort = parseInt(process.env.PORT || "", 10);
  const PORT = cliPort || (Number.isNaN(envPort) ? 4000 : envPort);

  // Build and populate the agent registry at startup (composition root)
  const agentRegistry = new MapAgentRegistry();
  for (const spec of SPECIALISTS) {
    agentRegistry.register({
      definition: makeSpecialistDefinition(spec, process.env as Record<string, string>),
      handler: makeSpecialistHandler(spec, process.env as Record<string, string>),
    });
  }

  // Language (and other prompt-affecting env) is chosen per request, so review
  // requests get their own registry built from the effective env. The shared one
  // above only serves definition-only consumers (e.g. estimate).
  const buildRequestRegistry = (env: Record<string, string>): MapAgentRegistry => {
    const registry = new MapAgentRegistry();
    for (const spec of SPECIALISTS) {
      registry.register({
        definition: makeSpecialistDefinition(spec, env),
        handler: makeSpecialistHandler(spec, env),
      });
    }
    return registry;
  };

  const databaseUrl = process.env.AI_REVIEW_DATABASE_URL;
  if (databaseUrl) {
    if (!process.env.CREDENTIAL_ENCRYPTION_KEY?.trim()) throw new Error("PostgreSQL requires CREDENTIAL_ENCRYPTION_KEY");
    const { bindDatabase } = await import("./apps/api/src/postgres-store.js");
    await bindDatabase(databaseUrl, "./.data");
  }

  // Persistent storage injection at composition root
  const memoryStore = new PersistentMemoryStore("./.data/memory");
  const projectStore = new ProjectStore("./.data");
  const security = new SecurityContext("./.data");
  await security.credentialStore.verifyEncryptionKey();
  const indexStore = new ProjectIndexStore("./.data/index");
  const indexJobs = new IndexJobManager(indexStore);
  const scanStore = new ScanStore("./.data/scans");
  const scanJobs = new ScanJobManager(scanStore, indexJobs);
  const indexDeps = { projectStore, security, indexStore, indexJobs };
  const scanDeps = { ...indexDeps, scanStore, scanJobs };

  // ponytail: in-memory per-IP limit, generous enough for the UI's 2s polling.
  // Behind a reverse proxy set `trust proxy`, or every client shares one bucket.
  app.use(rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: "draft-8", legacyHeaders: false }));
  app.use(express.json({ limit: "50mb" }));

  // Helper middleware for optional authentication (populates req.user if token valid)
  const populateAuth = async (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    try {
      const auth = await security.authenticateRequest(req);
      if (auth) {
        const authed = req as AuthedRequest;
        authed.user = auth.user;
        authed.session = auth.session;
      }
    } catch {
      // Ignored for optional auth
    }
    next();
  };

  // Git destinations come from the repository URL and operator configuration.
  app.use("/api", (req, _res, next) => {
    for (const overrides of [req.body?.env, req.body?.envOverrides]) {
      if (overrides && typeof overrides === "object") {
        for (const key of ["GITLAB_BASE_URL", "GITHUB_BASE_URL", "GIT_BASE_URL"]) delete overrides[key];
      }
    }
    next();
  });

  const requireAuth = security.requireAuth();
  const requireAdmin = security.requireAdmin();

  // Public Health Endpoint
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // ==========================================
  // AUTHENTICATION & SESSION ROUTES
  // ==========================================

  app.get("/api/auth/status", async (req, res) => {
    try {
      const result = await getAuthStatusHandler(security, req);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ error: err.message || "Failed to check auth status" });
    }
  });

  app.post("/api/auth/setup", async (req, res) => {
    try {
      const ip = req.ip || req.socket.remoteAddress || "unknown";
      const result = await setupFirstAdminHandler(security, req.body || {}, ip);
      res.status(201).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({
        error: err.message || "First-run setup failed",
        code: err.code,
      });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const ip = req.ip || req.socket.remoteAddress || "unknown";
      const userAgent = req.headers["user-agent"] || "";
      const result = await loginHandler(security, req.body || {}, ip, userAgent);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 401).json({
        error: err.message || "Login failed",
        code: err.code,
      });
    }
  });

  app.post("/api/auth/logout", populateAuth, async (req, res) => {
    try {
      const token = security.extractToken(req);
      const user = getUser(req);
      const result = await logoutHandler(security, token, user);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ error: err.message || "Logout failed" });
    }
  });

  app.get("/api/auth/me", requireAuth, (req, res) => {
    res.status(200).json({ user: getUser(req) });
  });

  app.patch("/api/auth/me", requireAuth, async (req, res) => {
    try {
      const updated = await updateProfileHandler(security, getUser(req), req.body || {});
      res.status(200).json({ user: updated });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to update profile" });
    }
  });

  app.post("/api/auth/change-password", requireAuth, async (req, res) => {
    try {
      const result = await changePasswordHandler(security, getUser(req), req.body || {});
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 400).json({
        error: err.message || "Failed to change password",
        code: err.code,
      });
    }
  });

  app.get("/api/auth/sessions", requireAuth, async (req, res) => {
    try {
      const token = security.extractToken(req) || undefined;
      const sessions = await listSessionsHandler(security, getUser(req), token);
      res.status(200).json({ sessions });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ error: err.message || "Failed to list sessions" });
    }
  });

  app.delete("/api/auth/sessions/:id", requireAuth, async (req, res) => {
    try {
      const result = await revokeSessionHandler(security, getUser(req), req.params.id);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ error: err.message || "Failed to revoke session" });
    }
  });

  // ==========================================
  // USER MANAGEMENT ROUTES (ADMIN ONLY)
  // ==========================================

  app.get("/api/users", requireAdmin, async (_req, res) => {
    try {
      const users = await listUsersHandler(security);
      res.status(200).json({ users });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ error: err.message || "Failed to list users" });
    }
  });

  app.post("/api/users", requireAdmin, async (req, res) => {
    try {
      const created = await createUserHandler(security, getUser(req), req.body || {});
      res.status(201).json({ user: created });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({
        error: err.message || "Failed to create user",
        code: err.code,
      });
    }
  });

  app.get("/api/users/:id", requireAdmin, async (req, res) => {
    try {
      const user = await getUserHandler(security, req.params.id);
      res.status(200).json({ user });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 404).json({ error: err.message || "User not found" });
    }
  });

  app.patch("/api/users/:id", requireAdmin, async (req, res) => {
    try {
      const updated = await updateUserHandler(security, getUser(req), req.params.id, req.body || {});
      res.status(200).json({ user: updated });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to update user" });
    }
  });

  app.patch("/api/users/:id/status", requireAdmin, async (req, res) => {
    try {
      const updated = await setUserStatusHandler(
        security,
        getUser(req),
        req.params.id,
        req.body?.status
      );
      res.status(200).json({ user: updated });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 400).json({
        error: err.message || "Failed to change user status",
        code: err.code,
      });
    }
  });

  app.patch("/api/users/:id/role", requireAdmin, async (req, res) => {
    try {
      const updated = await setUserRoleHandler(
        security,
        getUser(req),
        req.params.id,
        req.body?.role
      );
      res.status(200).json({ user: updated });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 400).json({
        error: err.message || "Failed to change user role",
        code: err.code,
      });
    }
  });

  app.post("/api/users/:id/reset-password", requireAdmin, async (req, res) => {
    try {
      const result = await resetUserPasswordHandler(
        security,
        getUser(req),
        req.params.id,
        req.body || {}
      );
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 400).json({ error: err.message || "Failed to reset password" });
    }
  });

  app.delete("/api/users/:id", requireAdmin, async (req, res) => {
    try {
      const result = await deleteUserHandler(security, getUser(req), req.params.id);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 400).json({
        error: err.message || "Failed to delete user",
        code: err.code,
      });
    }
  });

  // ==========================================
  // GIT CREDENTIALS ROUTES (USER SCOPED)
  // ==========================================

  app.get("/api/me/git-credentials", requireAuth, async (req, res) => {
    try {
      const credentials = await getGitCredentialsHandler(security, getUser(req));
      res.status(200).json({ credentials });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ error: err.message || "Failed to list credentials" });
    }
  });

  app.post("/api/me/git-credentials/:provider", requireAuth, async (req, res) => {
    try {
      const provider = req.params.provider.toLowerCase() as GitCredentialProvider;
      if (provider !== "github" && provider !== "gitlab") {
        return res.status(400).json({ error: "Unsupported provider. Must be 'github' or 'gitlab'." });
      }
      const summary = await setGitCredentialHandler(
        security,
        getUser(req),
        provider,
        req.body || {}
      );
      res.status(200).json({ credential: summary });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to save credential" });
    }
  });

  app.delete("/api/me/git-credentials/:provider", requireAuth, async (req, res) => {
    try {
      const provider = req.params.provider.toLowerCase() as GitCredentialProvider;
      const result = await deleteGitCredentialHandler(
        security,
        getUser(req),
        provider
      );
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ error: err.message || "Failed to revoke credential" });
    }
  });

  // ==========================================
  // AUDIT LOGS ROUTE (ADMIN ONLY)
  // ==========================================

  app.get("/api/audit-logs", requireAdmin, async (req, res) => {
    try {
      const result = await getAuditLogsHandler(security, req.query);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ error: err.message || "Failed to fetch audit logs" });
    }
  });

  // ==========================================
  // PROJECT REGISTRY & TEAM MEMBERS ROUTES
  // ==========================================

  // What a review is made of: the AI specialists and deterministic rules that really exist
  app.get("/api/review-catalog", requireAuth, (_req, res) => {
    res.status(200).json(reviewCatalogHandler());
  });

  app.get("/api/projects", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await listProjectsHandler(projectStore, security, user);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ error: err.message || "Failed to list projects" });
    }
  });

  app.get("/api/projects/:id", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await getProjectDetailsHandler(projectStore, req.params.id, security, user);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to fetch project" });
    }
  });

  const reportRoute = "/api/projects/:id/reviews/:reviewId";
  app.get(reportRoute, requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const id = req.params.id as ProjectId;
    const user = getUser(req);
    if (!await security.canAccessProject(user, id, "project:view")) return res.sendStatus(403);
    const report = await projectStore.getReport(id, req.params.reviewId);
    if (!report) return res.sendStatus(404);
    res.json({ ...report, canDecide: await security.canAccessProject(user, id, "project:review") });
  });
  app.patch(reportRoute, requireAuth, async (req, res) => {
    const id = req.params.id as ProjectId;
    if (!await security.canAccessProject(getUser(req), id, "project:review")) return res.sendStatus(403);
    const { index, decision } = req.body ?? {};
    if (!Number.isSafeInteger(index) || index < 0 || !["pending", "useful", "dismissed"].includes(decision)) {
      return res.sendStatus(400);
    }
    res.sendStatus(await projectStore.decide(id, req.params.reviewId, index, decision) ? 204 : 404);
  });

  app.post("/api/projects", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await createProjectHandler(projectStore, req.body || {}, security, user);
      res.status(201).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({
        error: err.message || "Failed to create project",
        code: err.code,
        existingProject: err.existingProject,
      });
    }
  });

  app.post("/api/projects/find-or-create", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await findOrCreateProjectHandler(projectStore, req.body || {}, security, user);

      // Fetch the MR author with the caller's Git token (request env first, then stored credential)
      if (result.mergeRequest && !result.mergeRequest.author) {
        const gitEnv: Record<string, string> = {};
        for (const [k, v] of Object.entries(req.body?.env || {})) {
          if (/^(GITLAB|GITHUB|GIT)_(TOKEN|BASE_URL)$/.test(k) && typeof v === "string" && v) gitEnv[k] = v;
        }
        if (user) {
          try {
            const provider = result.project.gitHost.toLowerCase().includes("github") ? "github" : "gitlab";
            const key = provider === "github" ? "GITHUB_TOKEN" : "GITLAB_TOKEN";
            const token = await security.credentialStore.tokenForRepository(user.id, provider, result.mergeRequest.url);
            if (token && !gitEnv[key]) gitEnv[key] = token;
          } catch {
            // no stored credential
          }
        }
        await attachMergeRequestMeta(projectStore, security, result.project.id, result.mergeRequest, gitEnv);
        const fresh = await projectStore.getProject(result.project.id);
        const mr = fresh?.mergeRequests.find((m) => m.id === result.mergeRequest!.id);
        if (mr) result.mergeRequest = mr;
      }
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 400).json({ error: err.message || "Failed to resolve project" });
    }
  });

  app.post("/api/projects/:id/reviews", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await recordReviewHandler(projectStore, req.params.id, req.body || {}, security, user);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to record review" });
    }
  });

  app.put("/api/projects/:id/merge-requests/:mrId/grade", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await gradeMergeRequestHandler(
        projectStore, req.params.id, req.params.mrId, req.body || {}, security, user
      );
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to grade merge request" });
    }
  });

  app.delete("/api/projects/:id/merge-requests/:mrId/grade", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await clearMergeRequestGradeHandler(projectStore, req.params.id, req.params.mrId, security, user);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to clear grade" });
    }
  });

  app.post("/api/projects/:id/merge-requests/:mrId/ai-usage", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.body?.env || {})) {
        if (typeof v === "string" && v) env[k] = v;
      }
      // Fall back to the caller's stored Git credential when the request has no token
      const details = await projectStore.getProject(req.params.id);
      if (user && details) {
        try {
          const provider = details.project.gitHost.toLowerCase().includes("github") ? "github" : "gitlab";
          const key = provider === "github" ? "GITHUB_TOKEN" : "GITLAB_TOKEN";
          const token = await security.credentialStore.tokenForRepository(user.id, provider, details.project.repositoryUrl);
          if (token && !env[key]) env[key] = token;
        } catch {
          // no stored credential
        }
      }
      res.status(200).json(
        await estimateMergeRequestAiUsageHandler(projectStore, req.params.id, req.params.mrId, env, security, user)
      );
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to estimate AI usage" });
    }
  });

  app.get("/api/projects/:id/developers", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      res.status(200).json(await listProjectDevelopersHandler(projectStore, req.params.id, security, user));
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to list developers" });
    }
  });

  app.post("/api/projects/:id/feedback", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await submitFeedbackHandler(projectStore, req.params.id, req.body || {}, security, user);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to save feedback" });
    }
  });

  app.delete("/api/projects/:id/suppressed-rules", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await removeSuppressedRuleHandler(projectStore, req.params.id, req.body || {}, security, user);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to remove suppressed rule" });
    }
  });

  app.put("/api/projects/:id/review-config", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await updateReviewConfigHandler(projectStore, req.params.id, req.body || {}, security, user);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to save review settings" });
    }
  });

  app.patch("/api/projects/:id", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await updateProjectHandler(projectStore, req.params.id, req.body || {}, security, user);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to update project" });
    }
  });

  app.post("/api/projects/:id/instructions/optimize", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.body?.env || {})) {
        if (typeof v === "string" && v) env[k] = v;
      }
      res.status(200).json(
        await optimizeProjectInstructionsHandler(projectStore, req.params.id, { text: req.body?.text, english: req.body?.english, env }, security, user)
      );
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to optimize guidelines" });
    }
  });

  app.put("/api/projects/:id", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await updateProjectHandler(projectStore, req.params.id, req.body || {}, security, user);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to update project" });
    }
  });

  app.delete("/api/projects/:id", requireAuth, async (req, res) => {
    try {
      const user = getUser(req);
      const result = await deleteProjectHandler(projectStore, req.params.id, security, user);
      indexJobs.cancelJob(req.params.id);
      scanJobs.cancelJob(req.params.id);
      await indexStore.deleteProjectIndex(req.params.id).catch(() => undefined);
      await scanStore.deleteProject(req.params.id).catch(() => undefined);
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to delete project" });
    }
  });

  // Project Structural Index
  app.get("/api/projects/:id/index", requireAuth, async (req, res) => {
    try {
      res.status(200).json(await getProjectIndexHandler(indexDeps, req.params.id, getUser(req)));
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to read project index" });
    }
  });

  app.get("/api/projects/:id/index/history", requireAuth, async (req, res) => {
    try {
      res.status(200).json(await getProjectIndexHistoryHandler(indexDeps, req.params.id, getUser(req)));
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to read index history" });
    }
  });

  app.get("/api/projects/:id/index/branches", requireAuth, async (req, res) => {
    try {
      res.status(200).json(await listProjectBranchesHandler(indexDeps, req.params.id, getUser(req), req.get("x-git-token") || undefined));
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to list branches" });
    }
  });

  app.post("/api/projects/:id/index", requireAuth, async (req, res) => {
    try {
      const result = await startProjectIndexHandler(indexDeps, req.params.id, getUser(req), req.body || {}, req.get("x-git-token") || undefined);
      res.status(202).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to start indexing" });
    }
  });

  app.delete("/api/projects/:id/index/job", requireAuth, async (req, res) => {
    try {
      res.status(200).json(await cancelProjectIndexHandler(indexDeps, req.params.id, getUser(req)));
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to cancel indexing" });
    }
  });

  // Project rule scan (no AI)
  app.get("/api/projects/:id/scan", requireAuth, async (req, res) => {
    try {
      res.status(200).json(await getProjectScanHandler(scanDeps, req.params.id, getUser(req), { ref: req.query.ref }));
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to read scan" });
    }
  });

  app.post("/api/projects/:id/scan", requireAuth, async (req, res) => {
    try {
      const result = await startProjectScanHandler(scanDeps, req.params.id, getUser(req), req.body || {}, req.get("x-git-token") || undefined);
      res.status(202).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to start scan" });
    }
  });

  app.delete("/api/projects/:id/scan/job", requireAuth, async (req, res) => {
    try {
      res.status(200).json(await cancelProjectScanHandler(scanDeps, req.params.id, getUser(req)));
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to cancel scan" });
    }
  });

  // Project Members
  app.get("/api/projects/:id/members", requireAuth, async (req, res) => {
    try {
      const members = await listProjectMembersHandler(
        security,
        req.params.id as ProjectId,
        getUser(req)
      );
      res.status(200).json({ members });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to list members" });
    }
  });

  app.post("/api/projects/:id/members", requireAuth, async (req, res) => {
    try {
      const member = await addProjectMemberHandler(
        security,
        req.params.id as ProjectId,
        getUser(req),
        req.body || {}
      );
      res.status(201).json({ member });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({
        error: err.message || "Failed to add member",
        code: err.code,
      });
    }
  });

  app.patch("/api/projects/:id/members/:userId", requireAuth, async (req, res) => {
    try {
      const member = await updateProjectMemberRoleHandler(
        security,
        req.params.id as ProjectId,
        getUser(req),
        req.params.userId,
        req.body || {}
      );
      res.status(200).json({ member });
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to update member" });
    }
  });

  app.delete("/api/projects/:id/members/:userId", requireAuth, async (req, res) => {
    try {
      const result = await removeProjectMemberHandler(
        security,
        req.params.id as ProjectId,
        getUser(req),
        req.params.userId
      );
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(err.status || 500).json({ error: err.message || "Failed to remove member" });
    }
  });

  // ==========================================
  // CODE REVIEW & PIPELINE ROUTES
  // ==========================================

  // UI hints only. Every write still runs its own authorization check.
  app.post("/api/review-actions", requireAuth, async (req, res) => {
    const denied = { publish: false, commit: false, local: false };
    res.set("Cache-Control", "no-store");
    const user = getUser(req);
    if (user.role !== "ADMIN") return res.json(denied);
    try {
      const diff = typeof req.body?.diff === "string" ? req.body.diff : "";
      if (!diff) return res.json({ ...denied, local: await localWriteAllowed(user, req.body?.localPath) });
      const project = await projectStore.lookupRepository(diff);
      const publish = await gitActionAllowed("publish", user, project, diff, false, security);
      const commit = diff.includes("/-/merge_requests/") &&
        await gitActionAllowed("commit", user, project, diff, false, security);
      return res.json({ publish, commit, local: false });
    } catch {
      return res.json(denied);
    }
  });

  // Resolve authorization against the URL actually used by the Git provider.
  const gitGuard = (action: "read" | "publish" | "commit"): express.RequestHandler =>
    async (req, res, next) => {
      try {
        const diff = req.body?.diff;
        if (typeof diff !== "string") return res.sendStatus(400);
        const project = await projectStore.lookupRepository(diff);
        if (!await gitActionAllowed(action, getUser(req), project, diff,
          req.body?.options?.approveWhenClean === true, security)) return res.sendStatus(403);
        next();
      } catch {
        res.sendStatus(403);
      }
    };

  app.post("/api/repository-files", requireAuth, async (req, res) => {
    try {
      if (typeof req.body?.url !== "string") return res.status(400).json({error: "Repository URL is required."});
      return res.json({files: await repositoryFiles(req.body.url)});
    } catch (caught) {
      return res.status(400).json({error: caught instanceof Error ? caught.message : "Could not read repository."});
    }
  });

  app.post("/api/estimate", requireAuth, async (req, res) => {
    try {
      const diff = req.body?.diff;
      let project: Project | undefined;
      if (typeof diff === "string" && /^https?:\/\//i.test(diff.trim())) {
        const target = await projectStore.lookupRepository(diff.trim());
        if ((req.body.projectId && target?.id !== req.body.projectId) ||
          (target && !await security.canAccessProject(getUser(req), target.id, "project:review"))) {
          return res.sendStatus(403);
        }
        project = target;
      }
      // With a project the estimate follows its settings (switched-off specialists, guidelines).
      if (!project && typeof req.body?.projectId === "string") {
        const user = getUser(req);
        const fetched = await projectStore.getProject(req.body.projectId);
        if (fetched) {
          if (user && !(await security.canAccessProject(user, fetched.project.id, "project:review"))) {
            return res.status(403).json({
              error: "Access denied: You do not have permission to run reviews on this project.",
              code: "FORBIDDEN",
            });
          }
          project = fetched.project;
        }
      }
      const result = await estimateHandler(
        {
          diff: req.body?.diff,
          env: req.body?.env || req.body?.envOverrides,
          selectionMode: req.body?.selectionMode,
          selectedSpecialists: req.body?.selectedSpecialists,
          customInstructions: instructionsForPrompt(project) || req.body?.customInstructions,

          ...(project
            ? {
                disabledAgents: project.disabledAgents ?? [],
                hasProjectInstructions:
                  Boolean(project.customInstructions?.trim()) ||
                  Boolean(project.agentInstructions?.["agent.contributing-reviewer"]?.trim()),
              }
            : {}),
        },
        agentRegistry
      );
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      const msg = err.message || "internal error";
      const isClientError = msg.includes("required") || msg.includes("invalid");
      res.status(err.status === 403 ? 403 : isClientError ? 400 : 500).json({ error: msg });
    }
  });

  // Process-local counts only. Do not record prompts, project names, tokens or URLs.
  const reviews = { active: 0, peak: 0, completed: 0, partial: 0, cancelled: 0, denied: 0, failed: 0, busy: 0, totalMs: 0 };
  const maxActive = Number(process.env.AI_REVIEW_MAX_ACTIVE_REVIEWS ?? 8);
  if (!Number.isSafeInteger(maxActive) || maxActive < 1) throw new Error("Invalid AI_REVIEW_MAX_ACTIVE_REVIEWS");
  app.get("/api/admin/review-metrics", requireAdmin, (_req, res) => {
    res.set("Cache-Control", "no-store").json({ ...reviews, maxActive, uptimeSeconds: Math.floor(process.uptime()) });
  });

  app.post("/api/review", requireAuth, async (req, res) => {
    if (reviews.active >= maxActive) {
      reviews.busy++;
      res.set("Retry-After", "5");
      const diff = req.body?.diff;
      const queueEligible = typeof diff === "string" && /^https?:\/\//i.test(diff) &&
        Boolean(await queueTarget(getUser(req), diff).catch(() => undefined));
      return res.status(429).json({ code: "REVIEW_BUSY", queueEligible, error: "Review capacity reached. Please retry." });
    }
    try {
      res.json(await runAuthorizedReview(req.body,getUser(req)));
    } catch (caught: unknown) {
      const err=caught as HttpError;
      const message=err.message || "Review failed";
      res.status(err.status===403 ? 403 : /required|invalid/i.test(message)?400:500).json({error:message});
    }
  });

  async function runAuthorizedReview(body: express.Request["body"], user: SafeUser) {
    const startedAt = performance.now();
    reviews.active++;
    reviews.peak = Math.max(reviews.active, reviews.peak);
    try {
      const reviewId = crypto.randomUUID();
      const diffStr = (body?.diff || "").trim();


      // Pre-resolve project to inject custom system instructions and guidelines into AI context
      let preProject: Project | undefined = undefined;
      let preMr: ProjectMergeRequest | undefined = undefined;
      if (body?.projectId !== undefined) {
        const fetched = await projectStore.getProject(body.projectId);
        if (!fetched || !await security.canAccessProject(user, fetched.project.id, "project:review")) {
          throw Object.assign(new Error("Review access denied"), {status:403});
        }
        preProject = fetched.project;
        preMr = fetched.mergeRequests.find(m => m.id === body.mergeRequestId);
        if (body.mergeRequestId && !preMr) throw Object.assign(new Error("Review access denied"), {status:403});
      }
      if (/^https?:\/\//i.test(diffStr)) {
        if (preProject && (await projectStore.lookupRepository(diffStr))?.id !== preProject.id) {
          throw Object.assign(new Error("Review access denied"), {status:403});
        }
        if (preMr && preMr.url !== diffStr) throw Object.assign(new Error("Review access denied"), {status:403});
        const auto = await findOrCreateProjectHandler(projectStore, { url: diffStr }, security, user);
        preProject = auto.project;
        preMr = auto.mergeRequest;
      }

      // Automatically inject the user's decrypted Git token for the repository's host.
      // GitHub hosts map to the github credential; every other host (including
      // self-hosted GitLab on a custom domain) uses the gitlab credential.
      const reviewEnv = { ...(body?.env || body?.envOverrides || {}) };
      if (user) {
        try {
          let host: string | undefined = preProject?.gitHost;
          if (!host && /^https?:\/\//.test(diffStr)) host = new URL(diffStr).host;
          if (host) {
            const provider = host.toLowerCase().includes("github") ? "github" : "gitlab";
            const token = await security.credentialStore.tokenForRepository(user.id, provider, /^https?:\/\//i.test(diffStr) ? diffStr : preProject!.repositoryUrl);
            const envKey = provider === "github" ? "GITHUB_TOKEN" : "GITLAB_TOKEN";
            if (token && !reviewEnv[envKey]) reviewEnv[envKey] = token;
          }
        } catch (credErr) {
          console.warn("Credential injection notice:", credErr);
        }
      }

      // Keep the structural index fresh in the background and feed it to reviewers
      // The index of the MR's target branch is what reviewers need; the diff carries the change itself.
      const projectContextProvider =
        preProject && user
          ? async (paths: readonly string[], ctx: { targetBranch?: string | undefined; diff?: string | undefined }) => {
              const options = {
                ref: ctx.targetBranch,
                // Only the token that belongs to the project's own host; never cross hosts.
                tokenOverride: preProject.gitHost.toLowerCase().includes("github")
                  ? reviewEnv.GITHUB_TOKEN
                  : reviewEnv.GITLAB_TOKEN,
              };
              void ensureProjectIndexed(indexDeps, preProject, user, options);
              return buildProjectReviewContext(indexDeps, preProject, user, paths, { ...options, diff: ctx.diff });
            }
          : undefined;

      const feedbackDigest = preProject
        ? await projectStore.getFeedbackDigest(preProject.id).catch(() => "")
        : "";
      // The stored project wins: it may have a token-saving compact version.
      // Only the project's own instructions; the feedback digest is untrusted
      // and travels separately as `rejectedFeedback`.
      const customInstructions =
        instructionsForPrompt(preProject) || body?.customInstructions || undefined;
      const projectName = body?.projectName || preProject?.name;

      if (user) {
        await security.auditStore.log({
          actorUserId: user.id,
          actorName: user.name,
          actorEmail: user.email,
          action: "REVIEW_STARTED",
          entityType: "review",
          entityId: preProject?.id || "ad-hoc",
          metadata: {
            projectName,
            reviewId,
            hasCustomInstructions: Boolean(customInstructions),
          },
        });
      }

      const result = await reviewHandler(
        {
          reviewId,
          diff: body?.diff,
          threshold: body?.threshold,
          env: reviewEnv,
          selectedSpecialists: body?.selectedSpecialists,
          selectionMode: body?.selectionMode,
          customInstructions,
          projectName,
          suppressedRules: preProject?.suppressedRules,
          disabledAgents: preProject?.disabledAgents,
          agentInstructions: preProject?.agentInstructions,
          ...(feedbackDigest ? { rejectedFeedback: feedbackDigest } : {}),
          ...(projectContextProvider ? { projectContextProvider } : {}),
        },
        buildRequestRegistry(buildEffectiveEnv(process.env, reviewEnv)),
        undefined,
        memoryStore
      );

      // Auto-associate review with project if diff is a URL or if projectId is supplied
      let associatedProject: Project | undefined = preProject;
      let associatedMr: ProjectMergeRequest | undefined = preMr;
      await persistAndAuditReview(result.execution, async () => {
        const secrets = Object.entries({ ...process.env, ...reviewEnv })
          .filter(([key, value]) => /KEY|TOKEN|PASSWORD|SECRET/i.test(key) && typeof value === "string")
          .map(([, value]) => String(value));
        const report = savedReport(result.reviewDigest ?? createHash("sha256").update(diffStr).digest("hex"), result.issues, secrets);
        if (diffStr.startsWith("http://") || diffStr.startsWith("https://")) {
          if (!associatedProject) throw new Error("Missing authorized project");
          await attachMergeRequestMeta(projectStore, security, associatedProject.id, associatedMr, reviewEnv);
          await projectStore.recordReview({
            report,
            projectId: associatedProject.id,
            mergeRequestId: associatedMr?.id,
            model: reviewEnv?.AI_REVIEW_LLM_MODEL || reviewEnv?.AI_REVIEW_LLM_PROVIDER,
            target: diffStr,
            inputMode: "pr",
            result,
          });
        } else if (body?.projectId) {
          await projectStore.recordReview({
            report,
            projectId: body.projectId,
            mergeRequestId: body.mergeRequestId,
            model: reviewEnv?.AI_REVIEW_LLM_MODEL || reviewEnv?.AI_REVIEW_LLM_PROVIDER,
            target: body.target || "Diff snippet",
            inputMode: body.inputMode || "diff",
            result,
          });
        }
      }, async (action, failure) => {
        await security.auditStore.log({
          actorUserId: user.id,
          actorName: user.name,
          actorEmail: user.email,
          action,
          entityType: "review",
          entityId: preProject?.id || "ad-hoc",
          metadata: {
            projectName,
            reviewId: result.execution.reviewId,
            status: failure ? "failed" : result.execution.status,
            ...(failure ? { reason: failure } : {}),
            gradeUnavailableReason: result.execution.grading?.unavailableReason,
            mode: result.execution.mode,
            reasons: result.execution.reasons,
            issuesCount: result.total,
            acceptedCount: result.accepted,
          },
        });
      });

      // Re-read the MR so the response carries the fresh author and suggested grade
      let projectRole: string | undefined;
      try {
        if (associatedProject && associatedMr) {
          const fresh = await projectStore.getProject(associatedProject.id);
          associatedMr = fresh?.mergeRequests.find((m) => m.id === associatedMr?.id) ?? associatedMr;
        }
        if (associatedProject && user) {
          projectRole =
            (await security.memberStore.getUserProjectRole(associatedProject.id, user.id)) ||
            (user.role === "ADMIN" ? "OWNER" : undefined);
        }
      } catch (e) {
        console.warn("Post-review MR refresh notice:", e);
      }

      reviews[result.execution.status]++;
      return {
        ...result,
        ...(associatedProject ? { project: associatedProject } : {}),
        ...(associatedMr ? { mergeRequest: associatedMr } : {}),
        ...(projectRole ? { projectRole } : {}),
      };
    } catch (error) {
      if ((error as HttpError).status===403) reviews.denied++;
      else reviews.failed++;
      throw error;
    } finally {
      reviews.active--;
      reviews.totalMs+=Math.round(performance.now()-startedAt);
    }
  }

  const jobs = await ReviewQueue.open({
    file: path.resolve(".data/review-jobs.json"),
    concurrency: Math.min(maxActive, 2),
  });
  const publicJob = ({id,projectId,mrUrl,status,createdAt,execution}: ReviewJob) => ({
    execution,
    id,projectId,mrUrl,status:status==="succeeded"?"completed":status,createdAt:new Date(createdAt).toISOString(),
  });

  async function queueTarget(user: SafeUser, url: string) {
    if (!/^https?:\/\//.test(url) || url.length>2048) return;
    const parsed = new URL(url);
    if (parsed.search || parsed.hash || !/\/(?:-\/merge_requests|pull)\/\d+\/?$/.test(parsed.pathname)) return;
    const origin = parsed.pathname.includes("/-/merge_requests/")
      ? process.env.GITLAB_BASE_URL || "https://gitlab.com"
      : process.env.GITHUB_BASE_URL || "https://github.com";
    if (parsed.origin !== new URL(origin).origin) return;
    const project = await projectStore.lookupRepository(url);
    if (project && await gitActionAllowed("read",user,project,url,false,security)) return project;
  }

  await jobs.start(async job => {
    while (reviews.active >= maxActive) await new Promise(resolve => setTimeout(resolve,100));
    const user = await security.userStore.getUserById(job.userId);
    if (!user || user.status !== "ACTIVE" ||
        (await queueTarget(user,job.mrUrl))?.id !== job.projectId) throw Error("Review access denied");
    while (reviews.active >= maxActive) await new Promise(resolve => setTimeout(resolve,100));
    const result = await runAuthorizedReview({ diff:job.mrUrl,projectId:job.projectId },user);
    return result.execution;
  });

  app.get("/api/review-jobs",requireAuth,async(req,res)=>{
    try {
      const list=await jobs.list(getUser(req).id);
      res.set("Cache-Control","no-store").json({jobs:list.reverse().map(publicJob), health:jobs.health()});
    } catch { res.sendStatus(503); }
  });
  app.post("/api/review-jobs",requireAuth,async(req,res)=>{
    const user=getUser(req);
    const mrUrl=req.body?.mrUrl;
    if(typeof mrUrl!=="string" || !URL.canParse(mrUrl)) return res.sendStatus(400);
    try {
      const project=await queueTarget(user,mrUrl);
      if(!project) return res.sendStatus(403);
      const job=await jobs.enqueue({userId:user.id,projectId:project.id,mrUrl,
        ...(typeof req.body?.idempotencyKey === "string" && req.body.idempotencyKey.length <= 128
          ? {idempotencyKey: req.body.idempotencyKey} : {})});
      res.status(202).json({job:publicJob(job)});
    } catch(error) {
      if (error instanceof QueueFullError) res.set("Retry-After", "5");
      res.sendStatus(error instanceof QueueFullError ? 429 : 503);
    }
  });
  app.delete("/api/review-jobs/:id",requireAuth,async(req,res)=>{
    try {
      if(!await jobs.cancel(req.params.id,getUser(req).id)) return res.sendStatus(404);
      res.json({cancelled:true});
    } catch { res.sendStatus(503); }
  });

  // A single explicitly configured project and service account per webhook.
  app.post("/api/hooks/gitlab",async(req,res)=>{
    const {AI_REVIEW_HOOK_PROJECT_ID:id,AI_REVIEW_HOOK_USER_ID:actor,
      AI_REVIEW_HOOK_GITLAB_ID:gitlabProjectId,AI_REVIEW_HOOK_SECRET:secret}=process.env;
    if (!id || !actor || !gitlabProjectId || !secret) return res.sendStatus(404);
    try {
      const project=(await projectStore.getProject(id))?.project;
      const user=await security.userStore.getUserById(actor);
      if(!project || !user) return res.sendStatus(403);
      const parsed=parseGitLabWebhook({
        token:req.get("X-Gitlab-Token"),event:req.get("X-Gitlab-Event"),payload:req.body,secret,
        project:{id,repositoryUrl:project.repositoryUrl,gitlabProjectId},
        authorized:user.status==="ACTIVE" && await security.canAccessProject(user,project.id,"project:review")
      });
      if(parsed.kind==="rejected") return res.sendStatus(parsed.status);
      if(parsed.kind==="ignored") return res.sendStatus(204);
      if((await queueTarget(user,parsed.mergeRequestUrl))?.id!==id) return res.sendStatus(403);
      const job=await jobs.enqueue({userId:actor,projectId:id,mrUrl:parsed.mergeRequestUrl,idempotencyKey:parsed.idempotencyKey});
      res.status(202).json({id:job.id});
    } catch(error) {
      if (error instanceof QueueFullError) res.set("Retry-After", "5");
      res.sendStatus(error instanceof QueueFullError ? 429 : 503);
    }
  });

  app.post("/api/test-provider", requireAuth, async (req, res) => {
    try {
      const result = await testProviderHandler(req.body || {});
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({
        ok: false,
        error: err.message || "Internal error",
        latencyMs: err.latencyMs,
      });
    }
  });

  app.post("/api/test-git-connection", requireAuth, async (req, res) => {
    try {
      const result = await testGitConnectionHandler(req.body || {});
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ ok: false, error: err.message || "Internal error" });
    }
  });

  app.post("/api/models", requireAuth, async (req, res) => {
    try {
      const result = await modelsHandler(req.body || {});
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ ok: false, error: err.message || "Internal error" });
    }
  });

  app.post("/api/publish", requireAuth, gitGuard("publish"), async (req, res) => {
    try {
      const result = await publishHandler(req.body || {});
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ success: false, error: err.message || "Internal error" });
    }
  });

  app.post("/api/code-context", requireAuth, gitGuard("read"), async (req, res) => {
    try {
      res.status(200).json(await codeContextHandler(req.body || {}));
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ success: false, error: err.message || "Internal error" });
    }
  });

  app.post("/api/suggest-code", requireAuth, gitGuard("read"), async (req, res) => {
    try {
      res.status(200).json(await suggestCodeHandler(req.body || {}));
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ success: false, error: err.message || "Internal error" });
    }
  });

  app.post("/api/commit-suggestion", requireAuth, gitGuard("commit"), async (req, res) => {
    try {
      res.status(200).json(await commitSuggestionHandler(req.body || {}));
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ success: false, error: err.message || "Internal error" });
    }
  });

  app.post("/api/apply-local", requireAuth, async (req, res) => {
    try {
      if (!await localWriteAllowed(getUser(req), req.body?.localPath)) return res.sendStatus(403);
      const result = await applyLocalHandler({ ...req.body, localPath: process.env.AI_REVIEW_LOCAL_ROOT! });
      res.status(200).json(result);
    } catch (caught: unknown) {
      const err = caught as HttpError;
      res.status(500).json({ success: false, error: err.message || "internal error" });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    // Vite middleware for development
    // Lazy: vite is a devDependency and is absent from packaged/production builds.
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
      root: path.resolve(process.cwd(), "apps/web"),
    });
    app.use(vite.middlewares);
  } else {
    const distPath = process.env.WEB_DIST || path.resolve(process.cwd(), "apps/web/dist");
    app.use(express.static(distPath));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const server = app.listen(PORT, process.env.AI_REVIEW_LOCAL_ROOT ? "127.0.0.1" : "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  // Keep connections alive during deep AI multi-agent reviews (10 mins)
  server.timeout = 600_000;
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 610_000;
}

startServer().catch(() => { console.error("Server startup failed. Check configuration, storage and encryption key."); process.exit(1); });
