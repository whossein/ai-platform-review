import { expect, it, vi } from "vitest";
import type { LLMProvider, LLMRequest, ModelId, ProviderId } from "@ai-review/core";
import { budgetProviders, reviewBudget } from "./provider-budget.js";

const model = "demo" as ModelId;
const request = { model, messages: [] };
function stub(name: string, price = 10) {
  const id = name as ProviderId;
  const complete = vi.fn(async (_request: LLMRequest) => ({
    ok: true as const,
    value: {
      model,
      content: "{}",
      finishReason: "stop" as const,
      usage: { promptTokens: 30, completionTokens: 10 },
    },
  }));
  return {
    id,
    complete,
    models: () => [
      {
        id: model,
        provider: id,
        tier: "mid" as const,
        contextWindow: 8192,
        capabilities: [],
        inputCostPer1M: price,
        outputCostPer1M: price,
      },
    ],
  } satisfies LLMProvider;
}

it("reserves before concurrent attempts and frees unused tokens after completion", async () => {
  const provider = stub("first");
  const [guarded] = budgetProviders([provider], { ...reviewBudget(), tokenBudget: 500 });
  const results = await Promise.all([guarded!.complete(request), guarded!.complete(request)]);
  expect(results.map((r) => r.ok)).toEqual([true, false]);
  expect(provider.complete.mock.calls[0]![0].maxTokens).toBeLessThan(500);
  expect((await guarded!.complete(request)).ok).toBe(true);
});

it("uses the fallback provider price even when two providers share a model id", async () => {
  const first = stub("first", 1),
    expensive = stub("backup", 100);
  const [a, b] = budgetProviders([first, expensive], { ...reviewBudget(), dollarBudget: 0.001 });
  expect((await a!.complete(request)).ok).toBe(true);
  expect((await b!.complete(request)).ok).toBe(false);
  expect(expensive.complete).not.toHaveBeenCalled();
});

it("retains reservations for ambiguous failures and limits the next attempt", async () => {
  const provider = stub("down");
  provider.complete.mockRejectedValueOnce(new Error("timeout"));
  const [guarded] = budgetProviders([provider], { ...reviewBudget(), tokenBudget: 1000 });
  await expect(guarded!.complete(request)).rejects.toThrow("timeout");
  expect((await guarded!.complete(request)).ok).toBe(false);
  expect(provider.complete).toHaveBeenCalledTimes(1);
});

it("denies unknown remote pricing on a zero-dollar budget and rejects invalid limits", async () => {
  const provider = stub("unknown", 0);
  const [guarded] = budgetProviders([provider], reviewBudget({ AI_REVIEW_DOLLAR_BUDGET: "0" }));
  expect((await guarded!.complete(request)).ok).toBe(false);
  expect(provider.complete).not.toHaveBeenCalled();
  expect(() => reviewBudget({ AI_REVIEW_TOKEN_BUDGET: "NaN" })).toThrow("Invalid budget");
});

it("does not start a provider after the deadline", async () => {
  const provider = stub("slow");
  const [guarded] = budgetProviders([provider], { ...reviewBudget(), executionBudgetMs: 0 });
  expect((await guarded!.complete(request)).ok).toBe(false);
  expect(provider.complete).not.toHaveBeenCalled();
});

it("refuses an output repair when the first generation spent the remaining budget", async () => {
  const { withOutputRepair } = await import("./output-repair.js");
  const provider = stub("only");
  provider.complete.mockResolvedValueOnce({
    ok: true, value: { model, content: "bad", finishReason: "stop",
      usage: { promptTokens: 300, completionTokens: 195 } },
  });
  const [guarded] = budgetProviders([provider], { ...reviewBudget(), tokenBudget: 500 });
  const client = withOutputRepair({
    complete: req => guarded!.complete({ ...req, model }),
  });
  const result = await client.complete({
    ...request, outputValidator: { version: "1", validate: () => undefined },
  });
  expect(provider.complete).toHaveBeenCalledTimes(1);
  expect(result.ok && result.value.usage.promptTokens).toBe(300);
});
