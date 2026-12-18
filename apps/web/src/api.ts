/**
 * Typed client for the @ai-review/api server. The Web and Desktop UIs share this
 * module so both speak to the exact same review pipeline. All calls go through
 * the `/api` prefix, which Vite proxies to the API server in dev (see
 * vite.config.ts) and which a reverse proxy handles in production.
 */

import type {
  ReviewExecution,
  SpecialistSelectionMode,
  SafeUser,
  SafeSession,
  UserRole,
  UserStatus,
  ProjectRole,
  ProjectMemberWithUser,
  GitCredentialProvider,
  GitCredentialSummary,
  AuditLogEntry,
  AuditAction,
} from "@ai-review/core";

export type Severity = "critical" | "high" | "medium" | "low" | "info";

export interface ReviewIssue {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly severity: Severity;
  readonly confidence: number;
  readonly reason: string;
  readonly suggestion?: {
    readonly description: string;
    readonly patch?: string;
  };
  readonly location: { readonly file: string; readonly line?: number };
  readonly category: string;
  /** Producer agent id; "agent.rule-engine" marks a deterministic rule finding. */
  readonly producedBy?: string | undefined;
  readonly accepted: boolean;
  readonly rankScore: number;
}

export interface ReviewResponse {
  readonly execution?: ReviewExecution;
  readonly draftId?: string;
  readonly reviewDigest?: string;
  readonly markdown: string;
  readonly json: unknown;
  readonly accepted: number;
  readonly total: number;
  readonly issues: readonly ReviewIssue[];
  /** False when no real AI provider is configured (only deterministic rules ran). */
  readonly llmConfigured?: boolean;
  /** "rules-only" when no AI specialist was selected (deterministic checks only). */
  readonly mode?: "ai" | "rules-only";
  readonly errors?: readonly { agentId: string; message: string }[];
  readonly metrics?: {
    readonly totalPromptTokens: number;
    readonly totalCompletionTokens: number;
    readonly totalCostUsd: number;
  };
  readonly project?: Project | undefined;
  readonly mergeRequest?: ProjectMergeRequest | undefined;
  readonly projectRole?: string | undefined;
}

export type SelectionMode = SpecialistSelectionMode;

export interface SpecialistSelection {
  readonly estimatedCostUsd?: number;
  readonly id: string;
  readonly name: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly required: boolean;
}

export interface EstimateResponse {
  readonly selectionMode?: SelectionMode;
  readonly inputTokensPerAgent?: number;
  readonly outputTokensPerAgent?: number;
  readonly specialists?: readonly SpecialistSelection[];
  readonly agentRouting?: readonly { readonly agentId: string; readonly [key: string]: unknown }[];
  readonly agents: readonly string[];
  readonly skipped: readonly string[];
  readonly totalAgents: number;
  readonly estimatedTokens: number;
  readonly estimatedInputTokens?: number;
  readonly estimatedOutputTokens?: number;
  readonly inputCostPer1M?: number;
  readonly outputCostPer1M?: number;
  readonly estimatedCostUsd: number;
  readonly deterministicIssues?: readonly ReviewIssue[];
}

// ==========================================
// AUTHENTICATION TOKEN STORAGE & WRAPPER
// ==========================================

const TOKEN_KEY = "ai_review_session_token";

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // Ignore storage issues in private modes
  }
}

export async function authFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const token = getStoredToken();
  const headers = new Headers(init?.headers || {});

  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(input, { ...init, headers });

  if (response.status === 401) {
    // If unauthorized, notify listeners
    window.dispatchEvent(new CustomEvent("ai-review-auth-unauthorized"));
  }

  return response;
}

// ==========================================
// CORE REVIEW PIPELINE CLIENT
// ==========================================

export async function requestEstimate(
  diff: string,
  env?: Record<string, string>,
  projectId?: string,
): Promise<EstimateResponse> {
  const res = await authFetch("/api/estimate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ diff, ...(env ? { env } : {}), ...(projectId ? { projectId } : {}) }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `estimate failed (${res.status})`);
  }
  return (await res.json()) as EstimateResponse;
}

export class ReviewCapacityError extends Error {
  constructor(public readonly queueEligible: boolean) { super("Review capacity reached. Please retry or queue an eligible review."); }
}

export async function requestReview(
  diff: string,
  threshold?: number,
  env?: Record<string, string>,
  selectedSpecialists?: readonly string[],
  signal?: AbortSignal,
  projectId?: string,
  mergeRequestId?: string,
  customInstructions?: string,
  projectName?: string,
  selectionMode?: SelectionMode,
): Promise<ReviewResponse> {
  const reqInit: RequestInit = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      diff,
      ...(threshold !== undefined ? { threshold } : {}),
      ...(env ? { env } : {}),
      ...(selectionMode ? { selectionMode } : {}),
      ...(selectedSpecialists ? { selectedSpecialists } : {}),
      ...(projectId ? { projectId } : {}),
      ...(mergeRequestId ? { mergeRequestId } : {}),
      ...(customInstructions ? { customInstructions } : {}),
      ...(projectName ? { projectName } : {}),
    }),
  };
  if (signal) {
    reqInit.signal = signal;
  }

  const res = await authFetch("/api/review", reqInit);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string; queueEligible?: boolean };
    if (res.status === 429 && body.code === "REVIEW_BUSY") throw new ReviewCapacityError(body.queueEligible === true);
    throw new Error(body.error ?? `review failed (${res.status})`);
  }
  return { ...await res.json(), draftId: crypto.getRandomValues(new Uint32Array(4)).join("-") };
}

export async function checkHealth(): Promise<boolean> {
  try {
    const res = await fetch("/api/health");
    return res.ok;
  } catch {
    return false;
  }
}

export async function requestPublish(
  diff: string,
  issues: readonly ReviewIssue[],
  reviewDigest: string,
  env?: Record<string, string>,
): Promise<import("./comment-drafts.js").Outcome> {
  const res = await authFetch("/api/publish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ diff, issues, reviewDigest, ...(env ? { env } : {}) }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `publish failed (${res.status})`);
  }
  const body = await res.json();
  if (!body.success || !body.result) throw new Error(body.error ?? "Publication unconfirmed");
  return body.result;
}

export async function requestApplyLocal(
  localPath: string,
  issues: readonly ReviewIssue[],
): Promise<unknown> {
  const res = await authFetch("/api/apply-local", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ localPath, issues }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `apply-local failed (${res.status})`);
  }
  return await res.json();
}

async function postJson<T>(path: string, payload: unknown): Promise<T> {
  const res = await authFetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `${path} failed (${res.status})`);
  }
  return (await res.json()) as T;
}

export interface CodeSnippet {
  readonly startLine: number;
  readonly lines: readonly string[];
}

export interface AiCodeSuggestion {
  readonly file: string;
  readonly language: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly original: string;
  readonly code: string;
  readonly explanation: string;
  readonly sourceBranch: string;
}

export async function requestCodeContext(
  diff: string,
  reviewDigest: string,
  items: readonly { file: string; line?: number | undefined }[],
  env?: Record<string, string>,
): Promise<{
  snippets: Record<string, CodeSnippet>;
  errors: Record<string, string>;
  links: Record<string, string>;
}> {
  const r = await postJson<{
    snippets: Record<string, CodeSnippet>;
    errors?: Record<string, string>;
    links?: Record<string, string>;
  }>("/api/code-context", { diff, reviewDigest, items, ...(env ? { env } : {}) });
  return { snippets: r.snippets, errors: r.errors ?? {}, links: r.links ?? {} };
}

export function requestSuggestCode(
  diff: string,
  issue: ReviewIssue,
  env?: Record<string, string>,
): Promise<AiCodeSuggestion> {
  return postJson<AiCodeSuggestion>("/api/suggest-code", {
    diff,
    issue,
    ...(env ? { env } : {}),
  });
}

export function requestCommitSuggestion(
  diff: string,
  s: AiCodeSuggestion & { code: string },
  env?: Record<string, string>,
): Promise<{ commitId?: string; webUrl?: string; branch: string }> {
  return postJson("/api/commit-suggestion", {
    diff,
    file: s.file,
    startLine: s.startLine,
    endLine: s.endLine,
    original: s.original,
    code: s.code,
    ...(env ? { env } : {}),
  });
}

export interface FeedbackInput {
  verdict: "up" | "down";
  reason?: string;
  note?: string;
  rule?: string;
  addToRules?: boolean;
  issue: ReviewIssue;
}

export interface FeedbackResult {
  ruleAdded: boolean;
  ruleDenied?: string;
  project?: { id: string; customInstructions?: string; suppressedRules?: readonly SuppressedRule[] };
}

export function requestFeedback(
  projectId: string,
  input: FeedbackInput,
): Promise<FeedbackResult> {
  return postJson<FeedbackResult>(`/api/projects/${encodeURIComponent(projectId)}/feedback`, input);
}

export interface TestProviderResult {
  ok: boolean;
  latencyMs?: number | undefined;
  model?: string | undefined;
  error?: string | undefined;
}

export async function requestTestProvider(
  params:
    | string
    | {
        provider: string;
        apiKey?: string | undefined;
        model?: string | undefined;
        baseUrl?: string | undefined;
        customAuthHeaderName?: string | undefined;
        customAuthHeaderPrefix?: string | undefined;
        env?: Record<string, string> | undefined;
      },
  env?: Record<string, string>,
): Promise<TestProviderResult> {
  const body =
    typeof params === "string"
      ? { provider: params, ...(env ? { env } : {}) }
      : {
          provider: params.provider,
          apiKey: params.apiKey,
          model: params.model,
          baseUrl: params.baseUrl,
          customAuthHeaderName: params.customAuthHeaderName,
          customAuthHeaderPrefix: params.customAuthHeaderPrefix,
          ...(params.env || env ? { env: { ...(params.env || {}), ...(env || {}) } } : {}),
        };
  const res = await authFetch("/api/test-provider", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return await res.json();
}

export async function requestTestGitConnection(params: {
  type: "gitlab" | "github";
  baseUrl?: string;
  token: string;
}): Promise<{ ok: boolean; username?: string; latencyMs?: number; error?: string }> {
  const res = await authFetch("/api/test-git-connection", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => null);
  if (!data) {
    return {
      ok: false,
      error:
        res.status === 404
          ? "Endpoint not found (404) — restart the API server to load the latest version."
          : `Unexpected server response (HTTP ${res.status})`,
    };
  }
  return data;
}

export async function requestFetchModels(
  provider: string,
  apiKey?: string,
  baseUrl?: string,
): Promise<{ ok: boolean; models?: string[]; error?: string }> {
  const res = await authFetch("/api/models", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider, apiKey, baseUrl }),
  });
  return await res.json();
}

// ==========================================
// PROJECT REGISTRY CONTRACTS & API
// ==========================================

export interface Project {
  readonly id: string;
  readonly name: string;
  readonly repositoryUrl: string;
  readonly gitHost: string;
  readonly repositoryPath: string;
  readonly namespace: string;
  readonly description?: string | undefined;
  readonly customInstructions?: string | undefined;
  /** Token-saving version sent to reviewers while present (cleared when the full text changes). */
  readonly compactInstructions?: string | undefined;
  readonly userRole?: string | undefined;
  /** Deterministic rules a manager silenced; `file` absent means the whole project. */
  readonly suppressedRules?: readonly SuppressedRule[] | undefined;
  /** Specialists (agent ids) switched off for this project. */
  readonly disabledAgents?: readonly string[] | undefined;
  /** Extra guidance per specialist id. */
  readonly agentInstructions?: Readonly<Record<string, string>> | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SuppressedRule {
  readonly ruleId: string;
  readonly file?: string | undefined;
}

export interface MergeRequestAuthor {
  readonly username: string;
  readonly name?: string | undefined;
  readonly avatarUrl?: string | undefined;
  readonly profileUrl?: string | undefined;
}

export interface MergeRequestGrade {
  readonly score: number;
  readonly note?: string | undefined;
  readonly gradedById: string;
  readonly gradedByName: string;
  readonly gradedAt: string;
}

export interface MergeRequestAiUsage {
  readonly percent: number;
  readonly level: "low" | "medium" | "high";
  readonly reasons: readonly string[];
  readonly method: "rules+ai" | "rules";
  readonly rulesScore: number;
  readonly aiScore?: number | undefined;
  readonly computedAt: string;
  readonly computedByName: string;
}

export interface MergeRequestSuggestedGrade {
  readonly score: number;
  readonly reason: string;
  readonly reviewId: string;
  readonly computedAt: string;
}

export interface ProjectMergeRequest {
  readonly id: string;
  readonly projectId: string;
  readonly mrNumber: string;
  readonly url: string;
  readonly title?: string | undefined;
  readonly sourceBranch?: string | undefined;
  readonly targetBranch?: string | undefined;
  readonly author?: MergeRequestAuthor | undefined;
  readonly grade?: MergeRequestGrade | undefined;
  readonly suggestedGrade?: MergeRequestSuggestedGrade | undefined;
  readonly latestReviewGrade?: { readonly reviewId: string; readonly computedAt: string; readonly unavailableReason?: string | undefined } | undefined;
  readonly aiUsage?: MergeRequestAiUsage | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProjectReviewRecord {
  readonly id: string;
  readonly projectId: string;
  readonly mergeRequestId?: string | undefined;
  readonly timestamp: number;
  readonly inputMode: string;
  readonly target: string;
  readonly model: string;
  readonly score?: number | undefined;
  readonly gradeUnavailableReason?: string | undefined;
  readonly issuesCount: number;
  readonly acceptedCount: number;
  readonly criticalCount: number;
  readonly highCount: number;
  readonly summaryMarkdown?: string | undefined;
}

export interface ProjectWithStats extends Project {
  readonly mergeRequestCount: number;
  readonly reviewCount: number;
  readonly latestReview?: ProjectReviewRecord | undefined;
  readonly averageScore?: number | undefined;
}

export interface ProjectDetailsResponse {
  readonly project: Project;
  readonly mergeRequests: ProjectMergeRequest[];
  readonly reviews: ProjectReviewRecord[];
  readonly stats: {
    readonly mergeRequestCount: number;
    readonly reviewCount: number;
    readonly averageScore?: number | undefined;
    readonly latestReview?: ProjectReviewRecord | undefined;
  };
  readonly userRole?: string | undefined;
}

export async function fetchProjects(): Promise<ProjectWithStats[]> {
  const res = await authFetch("/api/projects");
  if (!res.ok) {
    throw new Error(`Failed to fetch projects (${res.status})`);
  }
  const data = await res.json();
  return data.projects || [];
}

export async function fetchProjectDetails(
  id: string,
): Promise<ProjectDetailsResponse> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(id)}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Project not found (${res.status})`);
  }
  return await res.json();
}

export async function createProject(params: {
  name?: string | undefined;
  repositoryUrl: string;
  description?: string | undefined;
  customInstructions?: string | undefined;
}): Promise<Project> {
  const res = await authFetch("/api/projects", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(data.error || `Failed to create project (${res.status})`);
    err.code = data.code;
    err.existingProject = data.existingProject;
    throw err;
  }
  return data.project;
}

export async function updateProject(
  id: string,
  params: {
    name?: string | undefined;
    description?: string | undefined;
    customInstructions?: string | undefined;
    compactInstructions?: string | undefined;
  },
): Promise<Project> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to update project (${res.status})`);
  }
  return data.project;
}

export interface OptimizedInstructions {
  improved: string;
  compact: string;
  tokens: { original: number; improved: number; compact: number };
}

/** Asks the AI to rewrite a project's guidelines; nothing is saved until the user saves. */
export async function optimizeProjectInstructions(
  projectId: string,
  text: string,
  options: { english?: boolean; env?: Record<string, string> } = {},
): Promise<OptimizedInstructions> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/instructions/optimize`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, english: options.english === true, ...(options.env ? { env: options.env } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Optimize failed (${res.status})`);
  return data;
}

export async function findOrCreateProjectFromUrl(
  url: string,
  name?: string,
  env?: Record<string, string>,
): Promise<{
  project: Project;
  mergeRequest?: ProjectMergeRequest;
  created: boolean;
}> {
  const res = await authFetch("/api/projects/find-or-create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url, ...(name ? { name } : {}), ...(env ? { env } : {}) }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to resolve project from URL (${res.status})`);
  }
  return await res.json();
}

export async function gradeMergeRequest(
  projectId: string,
  mergeRequestId: string,
  score: number | null,
  note?: string,
): Promise<ProjectMergeRequest> {
  const url = `/api/projects/${encodeURIComponent(projectId)}/merge-requests/${encodeURIComponent(mergeRequestId)}/grade`;
  const res = await authFetch(
    url,
    score === null
      ? { method: "DELETE" }
      : {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ score, note }),
        },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to save grade (${res.status})`);
  }
  return data.mergeRequest;
}

export async function estimateMergeRequestAiUsage(
  projectId: string,
  mergeRequestId: string,
  env?: Record<string, string>,
): Promise<ProjectMergeRequest> {
  const res = await authFetch(
    `/api/projects/${encodeURIComponent(projectId)}/merge-requests/${encodeURIComponent(mergeRequestId)}/ai-usage`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...(env ? { env } : {}) }),
    },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Estimate failed (${res.status})`);
  return data.mergeRequest;
}

/** Re-enables a silenced rule (managers only). Returns the updated project. */
export async function removeSuppressedRule(
  projectId: string,
  rule: SuppressedRule,
): Promise<Project> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/suppressed-rules`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(rule),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to remove silenced rule (${res.status})`);
  }
  return data.project as Project;
}

export interface CatalogAgent {
  readonly id: string;
  readonly name: string;
  readonly goal: string;
  readonly checklist: string;
  readonly focus: string;
  /** Cannot be switched off. */
  readonly locked: boolean;
}

export interface CatalogRule {
  readonly id: string;
  readonly description: string;
  readonly severity: string | null;
  /** Can only be silenced for one file, never project-wide. */
  readonly security: boolean;
}

export interface ReviewCatalog {
  readonly agents: readonly CatalogAgent[];
  readonly rules: readonly CatalogRule[];
  readonly limits: { readonly maxAgentInstructionLength: number };
}

/** The AI specialists and deterministic rules a review is really made of. */
export async function fetchReviewCatalog(): Promise<ReviewCatalog> {
  const res = await authFetch("/api/review-catalog");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to load the review catalog (${res.status})`);
  return data as ReviewCatalog;
}

/** Saves which specialists/rules are off and the per-specialist guidance (managers only). */
export async function saveReviewConfig(
  projectId: string,
  config: {
    disabledAgents?: readonly string[];
    agentInstructions?: Readonly<Record<string, string>>;
    disabledRules?: readonly string[];
  },
): Promise<Project> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/review-config`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(config),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to save review settings (${res.status})`);
  return data.project as Project;
}

export async function deleteProject(id: string): Promise<boolean> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to delete project (${res.status})`);
  }
  return true;
}

// ==========================================
// AUTHENTICATION & ACCESS CONTROL API
// ==========================================

export interface AuthStatusResponse {
  initialized: boolean;
  authenticated: boolean;
  user: SafeUser | null;
}

export async function checkAuthStatus(): Promise<AuthStatusResponse> {
  const res = await authFetch("/api/auth/status");
  if (!res.ok) {
    return { initialized: true, authenticated: false, user: null };
  }
  return await res.json();
}

export async function setupFirstAdmin(params: {
  name: string;
  email: string;
  password: string;
  passwordConfirmation: string;
}): Promise<{ user: SafeUser; token: string }> {
  const res = await fetch("/api/auth/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `First-run setup failed (${res.status})`);
  }
  setStoredToken(data.token);
  return data;
}

export async function login(
  loginStr: string,
  passwordStr: string
): Promise<{ user: SafeUser; token: string }> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ login: loginStr, password: passwordStr }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Login failed (${res.status})`);
  }
  setStoredToken(data.token);
  return data;
}

export async function logout(): Promise<void> {
  try {
    await authFetch("/api/auth/logout", { method: "POST" });
  } finally {
    setStoredToken(null);
  }
}

export async function fetchCurrentUser(): Promise<SafeUser> {
  const res = await authFetch("/api/auth/me");
  if (!res.ok) {
    throw new Error("Failed to load user profile");
  }
  const data = await res.json();
  return data.user;
}

export async function updateProfile(updates: {
  name?: string;
  email?: string;
  avatar?: string;
}): Promise<SafeUser> {
  const res = await authFetch("/api/auth/me", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(updates),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to update profile");
  }
  return data.user;
}

export async function changePassword(params: {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<void> {
  const res = await authFetch("/api/auth/change-password", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to change password");
  }
}

export async function fetchSessions(): Promise<SafeSession[]> {
  const res = await authFetch("/api/auth/sessions");
  if (!res.ok) {
    throw new Error("Failed to load sessions");
  }
  const data = await res.json();
  return data.sessions || [];
}

export async function revokeSession(sessionId: string): Promise<void> {
  const res = await authFetch(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    throw new Error("Failed to revoke session");
  }
}

// ==========================================
// USER MANAGEMENT (ADMIN)
// ==========================================

export async function fetchUsers(): Promise<SafeUser[]> {
  const res = await authFetch("/api/users");
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Failed to load users");
  }
  const data = await res.json();
  return data.users || [];
}

export async function createUser(params: {
  name: string;
  email: string;
  password: string;
  role?: UserRole;
  status?: UserStatus;
}): Promise<SafeUser> {
  const res = await authFetch("/api/users", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to create user");
  }
  return data.user;
}

export async function updateUser(
  id: string,
  params: { name?: string; email?: string }
): Promise<SafeUser> {
  const res = await authFetch(`/api/users/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to update user");
  }
  return data.user;
}

export async function setUserStatus(id: string, status: UserStatus): Promise<SafeUser> {
  const res = await authFetch(`/api/users/${encodeURIComponent(id)}/status`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to update user status");
  }
  return data.user;
}

export async function setUserRole(id: string, role: UserRole): Promise<SafeUser> {
  const res = await authFetch(`/api/users/${encodeURIComponent(id)}/role`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ role }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to update user role");
  }
  return data.user;
}

export async function resetUserPassword(id: string, newPassword: string): Promise<void> {
  const res = await authFetch(`/api/users/${encodeURIComponent(id)}/reset-password`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ newPassword }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to reset password");
  }
}

export async function deleteUser(id: string): Promise<void> {
  const res = await authFetch(`/api/users/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to delete user");
  }
}

// ==========================================
// GIT CREDENTIALS (USER)
// ==========================================

export async function fetchGitCredentials(): Promise<GitCredentialSummary[]> {
  const res = await authFetch("/api/me/git-credentials");
  if (!res.ok) {
    throw new Error("Failed to load git credentials");
  }
  const data = await res.json();
  return data.credentials || [];
}

export async function saveGitCredential(
  provider: GitCredentialProvider,
  token: string
): Promise<GitCredentialSummary> {
  const res = await authFetch(`/api/me/git-credentials/${encodeURIComponent(provider)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to save git credential");
  }
  return data.credential;
}

export async function deleteGitCredential(provider: GitCredentialProvider): Promise<void> {
  const res = await authFetch(`/api/me/git-credentials/${encodeURIComponent(provider)}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    throw new Error("Failed to revoke git credential");
  }
}

// ==========================================
// PROJECT MEMBERS & PERMISSIONS
// ==========================================

export async function fetchProjectMembers(projectId: string): Promise<ProjectMemberWithUser[]> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/members`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Failed to fetch project members");
  }
  const data = await res.json();
  return data.members || [];
}

export async function addProjectMember(
  projectId: string,
  userId: string,
  projectRole: ProjectRole
): Promise<ProjectMemberWithUser> {
  const res = await authFetch(`/api/projects/${encodeURIComponent(projectId)}/members`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId, projectRole }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to add project member");
  }
  return data.member;
}

export async function updateProjectMemberRole(
  projectId: string,
  userId: string,
  projectRole: ProjectRole
): Promise<void> {
  const res = await authFetch(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectRole }),
    }
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Failed to update project member role");
  }
}

export async function removeProjectMember(
  projectId: string,
  userId: string
): Promise<void> {
  const res = await authFetch(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    {
      method: "DELETE",
    }
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Failed to remove project member");
  }
}

// ==========================================
// AUDIT LOGS (ADMIN)
// ==========================================

export async function fetchAuditLogs(params?: {
  action?: AuditAction | undefined;
  actorUserId?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}): Promise<{ logs: AuditLogEntry[]; total: number }> {
  const query = new URLSearchParams();
  if (params?.action) query.set("action", params.action);
  if (params?.actorUserId) query.set("actorUserId", params.actorUserId);
  if (params?.limit) query.set("limit", params.limit.toString());
  if (params?.offset) query.set("offset", params.offset.toString());

  const res = await authFetch(`/api/audit-logs?${query.toString()}`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Failed to fetch audit logs");
  }
  return await res.json();
}


// ==========================================
// PROJECT STRUCTURAL INDEX
// ==========================================

export type IndexJobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface ProjectIndexJob {
  readonly id: string;
  readonly status: IndexJobStatus;
  readonly ref?: string;
  readonly commitSha?: string;
  readonly progress: {
    readonly phase: string;
    readonly done: number;
    readonly total: number;
    readonly message?: string;
  };
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly error?: string;
}

export interface ProjectIndexHistoryEntry extends ProjectIndexJob {
  readonly stats?: {
    readonly indexedFilesCount: number;
    readonly skippedFilesCount: number;
    readonly reusedFilesCount: number;
    readonly totalSymbols: number;
    readonly durationMs: number;
  };
}

export interface ProjectIndexSummary {
  readonly ref: string;
  readonly commitSha: string;
  readonly createdAt: string;
  readonly stats: {
    readonly indexedFilesCount: number;
    readonly skippedFilesCount: number;
    readonly reusedFilesCount: number;
    readonly downloadedFilesCount: number;
    readonly totalSymbols: number;
    readonly totalBytes: number;
    readonly durationMs: number;
    readonly countsByLanguage: Readonly<Record<string, number>>;
  };
  readonly workspaces: readonly { readonly name: string; readonly rootPath: string }[];
  readonly pathAliases: Readonly<Record<string, readonly string[]>>;
  readonly topImportedFiles: readonly { readonly file: string; readonly importedByCount: number }[];
}

export interface ProjectIndexResponse {
  readonly job: ProjectIndexJob | null;
  readonly index: ProjectIndexSummary | null;
}

async function indexRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(url, init);
  const data = await res.json().catch(() => undefined);
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  if (data === undefined || data === null || typeof data !== "object") {
    throw new Error("Unexpected response from the server. Restart the dev server so it picks up the latest API routes.");
  }
  return data as T;
}

export function fetchProjectIndex(projectId: string): Promise<ProjectIndexResponse> {
  return indexRequest(`/api/projects/${encodeURIComponent(projectId)}/index`);
}

export async function fetchProjectIndexHistory(
  projectId: string,
): Promise<ProjectIndexHistoryEntry[]> {
  const data = await indexRequest<{ history: ProjectIndexHistoryEntry[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/index/history`,
  );
  return data.history ?? [];
}

export function startProjectIndex(
  projectId: string,
  ref?: string,
  gitToken?: string,
): Promise<{ job: ProjectIndexJob }> {
  return indexRequest(`/api/projects/${encodeURIComponent(projectId)}/index`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(gitToken ? { "x-git-token": gitToken } : {}),
    },
    body: JSON.stringify(ref ? { ref } : {}),
  });
}

export function cancelProjectIndex(projectId: string): Promise<{ cancelled: boolean }> {
  return indexRequest(`/api/projects/${encodeURIComponent(projectId)}/index/job`, {
    method: "DELETE",
  });
}

export interface ProjectBranches {
  readonly defaultBranch: string;
  readonly branches: readonly string[];
}

export function fetchProjectBranches(
  projectId: string,
  gitToken?: string,
): Promise<ProjectBranches> {
  return indexRequest(
    `/api/projects/${encodeURIComponent(projectId)}/index/branches`,
    gitToken ? { headers: { "x-git-token": gitToken } } : undefined,
  );
}


// ==========================================
// PROJECT RULE SCAN (no AI)
// ==========================================

export type ScanSeverity = "critical" | "high" | "medium" | "low" | "info";

export interface ScanFinding {
  readonly ruleId: string;
  readonly category: string;
  readonly severity: ScanSeverity;
  readonly message: string;
  readonly file: string;
  readonly line: number;
  readonly snippet?: string;
}

export interface ScanSummary {
  readonly filesScanned: number;
  readonly filesSkipped: number;
  readonly totalFindings: number;
  readonly truncated: boolean;
  readonly bySeverity: Readonly<Record<ScanSeverity, number>>;
  readonly durationMs: number;
}

export interface ScanJob {
  readonly id: string;
  readonly status: IndexJobStatus;
  readonly ref?: string;
  readonly commitSha?: string;
  readonly progress: { readonly done: number; readonly total: number; readonly message: string };
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly error?: string;
  readonly summary?: ScanSummary;
}

export interface ScanReport {
  readonly job: ScanJob;
  readonly summary: ScanSummary;
  readonly findings: readonly ScanFinding[];
}

export interface ProjectScanResponse {
  readonly job: ScanJob | null;
  readonly report: ScanReport | null;
  readonly history: readonly ScanJob[];
}

export function fetchProjectScan(projectId: string, ref?: string): Promise<ProjectScanResponse> {
  const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  return indexRequest(`/api/projects/${encodeURIComponent(projectId)}/scan${q}`);
}

export function startProjectScan(
  projectId: string,
  ref?: string,
  gitToken?: string,
): Promise<{ job: ScanJob }> {
  return indexRequest(`/api/projects/${encodeURIComponent(projectId)}/scan`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(gitToken ? { "x-git-token": gitToken } : {}),
    },
    body: JSON.stringify(ref ? { ref } : {}),
  });
}

export function cancelProjectScan(projectId: string): Promise<{ cancelled: boolean }> {
  return indexRequest(`/api/projects/${encodeURIComponent(projectId)}/scan/job`, {
    method: "DELETE",
  });
}
