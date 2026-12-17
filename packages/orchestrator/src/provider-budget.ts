import type { Budget, LLMProvider, ModelDescriptor } from "@ai-review/core";
import { ReservableBudgetGuard } from "./budget.js";
import { FALLBACK_INPUT_COST_PER_1M, FALLBACK_OUTPUT_COST_PER_1M } from "./executor.js";

export function reviewBudget(env: Record<string, string | undefined> = {}): Budget {
  function limit(key: string, fallback: number) {
    const value = Number(env[key] ?? fallback);
    if (!Number.isFinite(value) || value < 0) throw new Error("Invalid budget setting " + key);
    return value;
  }
  return {
    tokenBudget: Math.floor(limit("AI_REVIEW_TOKEN_BUDGET", 2_000_000)),
    dollarBudget: limit("AI_REVIEW_DOLLAR_BUDGET", 25),
    executionBudgetMs: Math.floor(limit("AI_REVIEW_EXECUTION_BUDGET_MS", 600_000)),
  };
}

function rate(value: number, fallback: number) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function modelRates(model: ModelDescriptor) {
  const local = model.tier === "local" && (model.provider === "provider.mock" || model.provider === "provider.ollama");
  return {
    estimated: !local && (!(model.inputCostPer1M > 0) || !(model.outputCostPer1M > 0)),
    inputCostPer1M: rate(model.inputCostPer1M, local ? 0 : FALLBACK_INPUT_COST_PER_1M),
    outputCostPer1M: rate(model.outputCostPer1M, local ? 0 : FALLBACK_OUTPUT_COST_PER_1M),
  };
}

// One guard per review below the cache and router. A retry or fallback must
// reserve against the actual selected provider, including concurrent requests.
// This ledger is independent of the workflow's stage estimates.
export function budgetProviders(providers: readonly LLMProvider[], budget: Budget): LLMProvider[] {
  const guard = new ReservableBudgetGuard(budget);
  return providers.map(
    (provider): LLMProvider => ({
      id: provider.id,
      models: () => provider.models(),
      async complete(request) {
        const model = provider.models().find((m) => m.id === request.model);
        const denied = {
          ok: false,
          error: {
            category: "budget_exceeded",
            code: "llm.budget_exhausted",
            message: "Review budget cannot cover this provider request",
            retryable: false,
          },
        } as const;
        if (!model) return denied;
        const { inputCostPer1M: inputRate, outputCostPer1M: outputRate } = modelRates(model);
        // Conservative byte estimate including the schema and framing. Vendor
        // tokenization and billing can differ, so reconcile with reported usage.
        const input = new TextEncoder().encode(JSON.stringify(request)).length + 64;
        const { remainingTokens, remainingDollars, remainingMs } = guard.status();
        const output = Math.floor(
          Math.min(
            request.maxTokens ?? 4096,
            model.contextWindow - input,
            remainingTokens - input,
            outputRate ? (remainingDollars * 1e6 - input * inputRate) / outputRate : Infinity,
          ),
        );
        if (!Number.isFinite(output) || output < 1 || remainingMs <= 0) return denied;
        const dollars = (input * inputRate + output * outputRate) / 1e6;
        const reservation = guard.reserve({ tokens: input + output, dollars });
        if (!reservation.ok) return denied;
        let prompt = input;
        let completion = output;
        try {
          const response = await provider.complete({ ...request, maxTokens: output, timeoutMs: remainingMs });
          if (response.ok) {
            const usage = response.value.usage;
            if (Number.isSafeInteger(usage.promptTokens) && usage.promptTokens > 0)
              prompt = usage.promptTokens;
            if (Number.isSafeInteger(usage.completionTokens) && usage.completionTokens > 0)
              completion = usage.completionTokens;
          } else if (response.error.details?.["status"] === 429) {
            prompt = completion = 0;
          }
          return response;
        } finally {
          // Unknown consumption (including transport failures) keeps its estimate.
          guard.reconcile(reservation.reservationId, {
            tokensUsed: prompt + completion,
            dollarsSpent: (prompt * inputRate + completion * outputRate) / 1e6,
          });
        }
      },
    }),
  );
}
