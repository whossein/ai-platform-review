/**
 * LLM response cache (ADR-0007, the #1 token/$ lever).
 *
 * `CachingLLMClient` is a transparent decorator around any `LLMClient`. Before
 * calling the underlying (paid) client it looks up a content-addressed key
 * derived from the *semantic* request — messages, temperature, maxTokens, and
 * json schema. On a hit it returns the stored response tagged `fromCache: true`
 * with **zero** prompt/completion tokens, so identical calls across agents,
 * retries, or re-runs never cost twice.
 *
 * Determinism note: caching a non-zero-temperature request trades some variance
 * for cost. That is the intended platform default (reproducible, cheap reviews);
 * callers that truly need fresh sampling can bypass the cache by using a client
 * without this decorator.
 */

import type {
  AsyncResult,
  Cache,
  CacheKey,
  LLMClient,
  LLMRequest,
  LLMResponse,
  ModelId,
} from "@ai-review/core";
import { hashObject } from "@ai-review/shared";

type Completable = Omit<LLMRequest, "model"> & { model?: ModelId };

/** Build a stable key from the parts of a request that change the output. */
export function llmRequestKey(
  request: Completable,
  namespace = "",
): CacheKey {
  const canonical = {
    namespace,
    validatorVersion: request.outputValidator?.version ?? null,
    preferredTier: request.preferredTier ?? null,
    model: request.model ?? "(routed)",
    messages: request.messages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
    temperature: request.temperature ?? null,
    maxTokens: request.maxTokens ?? null,
    jsonSchema: request.jsonSchema ?? null,
  };
  return `llm_response:${hashObject(canonical)}` as CacheKey;
}

function cacheable(request: Completable, response: LLMResponse): LLMResponse | undefined {
  if (response.finishReason !== "stop") return undefined;
  if (!request.outputValidator) return request.jsonSchema ? undefined : response;
  const parsed = request.outputValidator.validate(response.content);
  if (!parsed || parsed.dropped?.length) return undefined;
  return { ...response, content: parsed.content };
}

export class CachingLLMClient implements LLMClient {
  private cacheHits = 0;
  private cacheMisses = 0;

  constructor(
    private readonly inner: LLMClient,
    private readonly cache: Cache<LLMResponse>,
    /**
     * Identifies the serving configuration (providers, models, base URLs).
     * Requests only share cache entries within the same namespace, so
     * switching provider/model never replays another model's answer.
     */
    private readonly namespace: string = "",
  ) {}

  get hits(): number {
    return this.cacheHits;
  }
  get misses(): number {
    return this.cacheMisses;
  }

  async complete(request: Completable): AsyncResult<LLMResponse> {
    if (request.repair) return this.inner.complete(request);
    const key = llmRequestKey(request, this.namespace);

    const cached = await this.cache.get(key);
    const entry = cached.ok && cached.value;
    const valid = entry && cacheable(request, entry.value);
    if (entry && !valid) await this.cache.invalidate(key);
    if (valid) {
      this.cacheHits++;
      // Zero out usage: a cache hit costs nothing, and report it as cached.
      return {
        ok: true,
        value: {
          ...valid,
          usage: {
            promptTokens: 0,
            completionTokens: 0,
            cachedPromptTokens: 0,
          },
          fromCache: true,
        },
      };
    }

    this.cacheMisses++;
    const result = await this.inner.complete(request);
    const normalized = result.ok && cacheable(request, result.value);
    if (normalized) await this.cache.set(key, normalized);
    // The consumer needs the original content to report discarded findings.
    return result;
  }
}
