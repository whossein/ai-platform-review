import type { LLMClient } from "@ai-review/core";

/**
 * Opt-in, one fresh generation for wholly unusable structured output. The
 * original model is pinned so the two usage totals share one model rate.
 * Budgeted providers still reserve separately for each actual call.
 */
export function withOutputRepair(client: LLMClient): LLMClient {
  return {
    async complete(request) {
      const first = await client.complete(request);
      if (!first.ok || request.repair || !request.outputValidator ||
          first.value.finishReason === "error" ||
          request.outputValidator.validate(first.value.content)) return first;

      // Never replay model text as instructions. A failed correction leaves
      // the original validation error terminal, including its paid usage.
      try {
        const second = await client.complete({
          ...request,
          model: first.value.model,
          repair: true,
          messages: [...request.messages, {
            role: "user",
            content: "Regenerate the answer as a single JSON object matching the requested schema. Include every required field. No markdown or prose.",
          }],
        });
        if (!second.ok) return first;
        const a = first.value.usage;
        const b = second.value.usage;
        return { ok: true, value: {
          ...second.value,
          usage: {
            promptTokens: a.promptTokens + b.promptTokens,
            completionTokens: a.completionTokens + b.completionTokens,
            cachedPromptTokens: (a.cachedPromptTokens ?? 0) + (b.cachedPromptTokens ?? 0),
          },
        } };
      } catch {
        return first;
      }
    },
  };
}
