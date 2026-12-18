/**
 * Review orchestrator (composition root).
 *
 * Integrates the full review lifecycle via DagWorkflowEngine:
 *   diff → shared context slice (built once) → deterministic rules →
 *   smart routing → specialist agents (executed STRICTLY via AgentRuntime in parallel) →
 *   Critic (consolidation) → Judge (adjudication) → Markdown/JSON reporting.
 */

import type {
  AdjudicatedIssue,
  AgentExecutionContext,
  AgentId,
  Budget,
  ContextSlice,
  LLMClient,
  MemoryHandle,
  ReviewMetrics,
  ReviewExecution,
  SpecialistExecution,
  WorkflowState,
  ReviewId,
  StageId,
  WorkflowDefinition,
  WorkflowStage,
  AgentRegistry,
  AgentRuntime,
  ContextEngine,
  MemoryStore,
  WorkflowEngine,
  BudgetGuard,
  RuleSuppression,
} from "@ai-review/core";
import type { StageExecutor } from "@ai-review/workflow-engine";
import type { SourceFile } from "@ai-review/context-engine";
import { untrustedBlock } from "@ai-review/core";

import { ruleLanguageFromEnv } from "@ai-review/config";
import { selectSpecialists, type SelectionOptions } from "./selection.js";
import { annotateDiffLineNumbers } from "./diff-anchor.js";
import { withOutputRepair } from "./output-repair.js";
import { reviewBudget } from "./provider-budget.js";
import { ReservableBudgetGuard } from "./budget.js";
import {
  ReviewStageExecutor,
  type ReviewExecutionContext,
  type ModelPricing,
} from "./executor.js";

export interface ReviewResult {
  readonly execution: ReviewExecution;
  readonly markdown: string;
  readonly json: string;
  readonly accepted: number;
  readonly total: number;
  readonly metrics: ReviewMetrics;
  /** All adjudicated issues (accepted + rejected), ranked — for publishing. */
  readonly issues: readonly AdjudicatedIssue[];
  /**
   * Specialists that failed to produce a result (LLM error, bad JSON, budget
   * exhaustion, …). Never silently swallowed — callers should surface these,
   * since they are the most common reason a review reports zero issues.
   */
  readonly errors: readonly {
    readonly agentId: string;
    readonly message: string;
  }[];
}

export interface OrchestratorContext {
  readonly contextEngine: ContextEngine;
  readonly llm: LLMClient;
  readonly pricing: ReadonlyMap<string, ModelPricing>;
  readonly memoryStore: MemoryStore;
  readonly registry: AgentRegistry;
  readonly runtime: AgentRuntime;
  readonly createWorkflowEngine: (
    executor: StageExecutor,
    makeBudgetGuard: (b: Budget) => BudgetGuard,
  ) => WorkflowEngine;
}

export interface RunOptions extends SelectionOptions {
  readonly diff: string;
  readonly reviewId?: string;
  readonly confidenceThreshold?: number;
  readonly budget?: Budget;
  /** Optional full file texts (e.g. from a local folder) for richer context. */
  readonly files?: readonly SourceFile[];
  /** Optional env overrides for the LLM provider. */
  readonly env?: Record<string, string>;
  /** Optional max retries per agent stage on transient errors (default: 2). */
  readonly maxRetries?: number;
  /** Optional custom or persistent memory store. */
  readonly memoryStore?: MemoryStore;
  /** Optional project-specific custom instructions/guidelines for AI reviewers. */
  readonly customInstructions?: string;
  /** Optional project name for branding guidelines. */
  readonly projectName?: string;
  /** Optional structural context (e.g. from the project index) appended to every reviewer's input. */
  readonly projectContext?: string;
  /** Deterministic rules silenced for this project. */
  readonly suppressedRules?: readonly RuleSuppression[];
  /** Project-manager guidance per specialist id; sent only in that specialist's own task message. */
  readonly agentInstructions?: Readonly<Record<string, string>>;
  /**
   * Digest of the project's recently rejected findings. Untrusted: shown to
   * reviewers only as a data block in their final message, never as guidelines.
   */
  readonly rejectedFeedback?: string;
}

export class ReviewOrchestrator {
  constructor(private readonly ctx: OrchestratorContext) {}

  async review(opts: RunOptions): Promise<ReviewResult> {
    const reviewId = (opts.reviewId ?? crypto.randomUUID()) as ReviewId;
    const threshold = opts.confidenceThreshold ?? 0.6;

    const budget: Budget = opts.budget ?? reviewBudget(opts.env);
    const maxRetries = opts.maxRetries ?? 2;
    const started = Date.now();

    const llm = opts.env?.AI_REVIEW_OUTPUT_REPAIR === "1"
      ? withOutputRepair(this.ctx.llm) : this.ctx.llm;
    const contextEngine = this.ctx.contextEngine;
    const built = await contextEngine.build({
      repositoryId: "repo.local" as never,
      diff: opts.diff,
      ...(opts.files ? { files: opts.files } : {}),
    });
    let slice: ContextSlice;
    const projectInstructions = opts.customInstructions?.trim() || undefined;

    // Everything below is derived from the change under review, so it is fenced
    // as untrusted data; reviewers are told never to follow text inside it.
    const diffSection = untrustedBlock(
      "diff",
      annotateDiffLineNumbers(opts.diff),
    );
    const structureSection = opts.projectContext?.trim()
      ? `\n\n${untrustedBlock("project_structure", opts.projectContext.trim())}`
      : "";

    // Plan smart routing for specialists
    const registry = this.ctx.registry;
    const availableAgents = registry.list();
    const reviewPlan = selectSpecialists({
      diff: opts.diff,
      agents: availableAgents,
      selectionMode: opts.selectionMode,
      selectedSpecialists: opts.selectedSpecialists,
      requiredAgents: opts.requiredAgents,
      disabledAgents: opts.disabledAgents,
      hasProjectInstructions:
        Boolean(projectInstructions) ||
        Boolean(opts.agentInstructions?.["agent.contributing-reviewer"]?.trim()),
    });

    const agentsToRun = reviewPlan.selected;
    const agentInstructions = Object.fromEntries(
      Object.entries(opts.agentInstructions ?? {}).filter(
        ([id, text]) =>
          typeof text === "string" &&
          text.trim() !== "" &&
          agentsToRun.some((a) => a.id === id),
      ),
    );

    const rejectedFeedback = opts.rejectedFeedback?.trim() || undefined;
    const instructionFields = {
      rawDiff: opts.diff,
      activeAgentIds: agentsToRun.map((a) => a.id as string),
      ...(projectInstructions ? { projectInstructions } : {}),
      ...(opts.projectName ? { projectName: opts.projectName } : {}),
      ...(Object.keys(agentInstructions).length > 0 ? { agentInstructions } : {}),
      ...(rejectedFeedback ? { rejectedFeedback } : {}),
    };

    if (built.ok) {
      const sliceRes = await contextEngine.slice({
        handle: built.value.handle,
        tokenBudget: budget.tokenBudget,
      });
      const structural = sliceRes.ok ? sliceRes.value.rendered : "";
      const contextSection = structural
        ? `\n\n${untrustedBlock("code_context", structural)}`
        : "";
      const rendered = `${diffSection}${structureSection}${contextSection}`;
      slice = {
        handle: built.value.handle,
        version: built.value.version,
        files: sliceRes.ok ? sliceRes.value.files : [],
        rendered,
        estimatedTokens: Math.ceil(rendered.length / 4),
        compressed: sliceRes.ok ? sliceRes.value.compressed : false,
        ...instructionFields,
      };
    } else {
      const rendered = `${diffSection}${structureSection}`;
      slice = {
        handle: "ctx.local" as ContextSlice["handle"],
        version: 1,
        files: [],
        rendered,
        estimatedTokens: Math.ceil(rendered.length / 4),
        compressed: false,
        ...instructionFields,
      };
    }

    // Reservable budget guard: enforces atomic pre-execution reservations
    const reservableGuard = new ReservableBudgetGuard(budget);

    // Scoped memory
    const memoryStore = this.ctx.memoryStore;
    const memory: MemoryHandle = {
      scope: "review",
      get: (key) => memoryStore.get("review", key),
      set: (key, value) => memoryStore.set("review", key, value),
      delete: (key) => memoryStore.delete("review", key),
    };
    const runtime = this.ctx.runtime;
    const pricing = this.ctx.pricing;
    // Base execution context passed into agents through AgentRuntime
    const baseCtx: AgentExecutionContext = {
      reviewId,
      context: {
        slice: async () => ({ ok: true, value: slice }),
      },
      tools: {
        invoke: async () => ({ ok: true, value: { output: {} } }),
        available: () => [],
      },
      skills: {
        execute: async () => ({ ok: true, value: { result: {} } }),
        available: () => [],
      },
      memory,
      llm,
      budget: reservableGuard,
      seedSlice: slice,
    };

    // Construct ReviewExecutionContext
    const reviewCtx: ReviewExecutionContext = {
      diff: opts.diff,
      governanceRules: opts.env?.AI_REVIEW_GOVERNANCE_RULES === "1",
      llmDedup: agentsToRun.length > 0 && opts.env?.AI_REVIEW_LLM_DEDUP === "1",
      language: ruleLanguageFromEnv({ ...process.env, ...opts.env }),
      suppressedRules: opts.suppressedRules ?? [],
      files: opts.files,
      slice,
      baseCtx,
      runtime,
      reservableGuard,
      pricing,
      threshold,
      maxAgentRetries: maxRetries,
      startedAt: started,
      // ~1024 tokens is the smallest prefix OpenAI/Gemini/DeepSeek will cache.
      cacheWarmup:
        opts.env?.AI_REVIEW_CACHE_WARMUP !== "0" &&
        agentsToRun.length > 1 &&
        slice.estimatedTokens >= 1024,
      deterministicIssues: [],
      allIssues: [],
      agentMetrics: [],
      agentErrors: [],
      consolidatedIssues: [],
      adjudicatedIssues: [],
      markdownReport: "",
      jsonReport: "",
    };

    const executor = new ReviewStageExecutor(reviewCtx);

    // Build DAG Stages for the WorkflowEngine
    const stages: WorkflowStage[] = [];

    // Stage 1: Deterministic Rules
    const rulesStageId = "stage.rules" as StageId;
    stages.push({
      id: rulesStageId,
      kind: "rules",
      dependsOn: [],
    });

    // Stage 2: Specialist Agent Stages (run in parallel)
    const agentStageIds: StageId[] = [];
    for (const agent of agentsToRun) {
      const stageId = `agent.${agent.id}` as StageId;
      agentStageIds.push(stageId);
      stages.push({
        id: stageId,
        kind: "agent",
        agentId: agent.id as AgentId,
        dependsOn: [rulesStageId],
        parallelGroup: "specialists",
        maxRetries,
        // One flaky specialist must not take down critique/judge/reporting.
        optional: true,
      });
    }

    // Stage 3: Critic (consolidation) - depends on rules and all specialists
    const criticStageId = "stage.critic" as StageId;
    stages.push({
      id: criticStageId,
      kind: "critic",
      dependsOn: [rulesStageId, ...agentStageIds],
    });

    // Stage 4: Judge (adjudication)
    const judgeStageId = "stage.judge" as StageId;
    stages.push({
      id: judgeStageId,
      kind: "judge",
      dependsOn: [criticStageId],
    });

    // Stage 5: Reporting (render output)
    const reportingStageId = "stage.reporting" as StageId;
    stages.push({
      id: reportingStageId,
      kind: "reporting",
      dependsOn: [judgeStageId],
    });

    const workflowDefinition: WorkflowDefinition = {
      id: `wf.review.${reviewId}` as never,
      name: "Standard Code Review",
      description: "Declarative DAG orchestration of review stages",
      stages,
    };

    // Run the review via DagWorkflowEngine
    const engine = this.ctx.createWorkflowEngine(
      executor,
      () => reservableGuard,
    );
    let workflow: WorkflowState | undefined;
    const reasons = new Set<string>();
    try {
      const run = await engine.run(workflowDefinition, budget);
      if (run.ok) workflow = run.value;
      else reasons.add(run.error.category === "budget_exceeded" ? "budget-exhausted" : "workflow-error");
    } catch {
      reasons.add("workflow-error");
    }

    const exhausted = reservableGuard.status().exceeded.length > 0;
    const states = workflow?.stages ?? [];
    if (states.some(s => s.status === "skipped") && exhausted) reasons.add("budget-exhausted");
    if (executor.rulesIncomplete || states.some(s => s.stageId === rulesStageId && s.status === "failed")) {
      reasons.add("rules-failed");
    }
    if (!executor.rulesRan && states.some(s => s.stageId === rulesStageId && s.status === "completed")) {
      reasons.add("rules-no-input");
    }
    const specialists = availableAgents.map((agent): SpecialistExecution => {
      const agentId = agent.id;
      if (!agentsToRun.includes(agent)) {
        const reason = reviewPlan.skipped.find(s => s.agent.id === agentId)?.reason ?? "planner-excluded";
        return { agentId, status: "excluded", attempts: 0, reason };
      }
      const state = states.find(s => s.stageId === `agent.${agentId}`);
      const attempts = executor.attempts.get(agentId) ?? 0;
      const timing = {
        ...(state?.startedAt !== undefined ? { startedAt: state.startedAt } : {}),
        ...(state?.finishedAt !== undefined ? { finishedAt: state.finishedAt } : {}),
      };
      if (executor.completed.has(agentId)) {
        const dropped = executor.dropped.get(agentId);
        if (!dropped) return { agentId, attempts, ...timing, status: "completed" };
        reasons.add("invalid-findings");
        return { agentId, attempts, ...timing, status: "completed", dropped, reason: "invalid-findings" };
      }
      const reason = executor.failures.get(agentId) ??
        (attempts ? "agent-failed" : exhausted ? "budget-exhausted" : "stage-skipped");
      reasons.add(reason);
      return { agentId, attempts, ...timing, status: attempts ? "failed" : "skipped", reason };
    });
    if (workflow && workflow.status !== "completed" && !reasons.size) reasons.add("workflow-incomplete");
    const valid = executor.rulesRan || executor.completed.size > 0;
    let execution: ReviewExecution = {
      reviewId,
      selectionMode: reviewPlan.mode,
      mode: reviewPlan.mode === "rules-only" ? "rules-only" : "ai",
      status: !valid ? "failed" : reasons.size ? "partial" : "completed",
      reasons: [...reasons],
      specialists,
      stages: states,
      workflowStatus: workflow?.status ?? "failed",
      finalized: true,
    };
    // Render after the workflow settles so even fallback reports carry coverage.
    const finalized = await executor.finalize(execution).catch(() => false);
    if (!finalized) {
      execution = { ...execution, finalized, status: valid ? "partial" : "failed",
        reasons: [...reasons, "reporting-failed"] };
      reviewCtx.markdownReport = `Review ${reviewId} (${execution.status}) — reporting failed`;
      reviewCtx.jsonReport = JSON.stringify({ execution, issues: reviewCtx.adjudicatedIssues.filter(i => i.accepted) });
    }

    const accepted = reviewCtx.adjudicatedIssues.filter((i) => i.accepted);

    const metrics: ReviewMetrics = {
      reviewId,
      totalExecutionMs: Date.now() - started,
      totalPromptTokens: reviewCtx.agentMetrics.reduce(
        (sum, a) => sum + a.promptTokens,
        0,
      ),
      totalCompletionTokens: reviewCtx.agentMetrics.reduce(
        (sum, a) => sum + a.completionTokens,
        0,
      ),
      totalCostUsd: reviewCtx.agentMetrics.reduce(
        (sum, a) => sum + a.costUsd,
        0,
      ),
      cacheHits: 0, // Cache stats moved out of orchestrator
      cacheMisses: 0, // Cache stats moved out of orchestrator
      agents: reviewCtx.agentMetrics,
    };

    return {
      execution,
      markdown: reviewCtx.markdownReport || "(no report generated)",
      json: reviewCtx.jsonReport || "{}",
      accepted: accepted.length,
      total: reviewCtx.adjudicatedIssues.length,
      metrics,
      issues: reviewCtx.adjudicatedIssues,
      errors: reviewCtx.agentErrors,
    };
  }
}

export { makeBudgetGuard } from "./budget.js";
export { adjudicate } from "./executor.js";
