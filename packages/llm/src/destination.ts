// Read only operator configuration, never the request's merged provider environment.
export function allowedLlmDestination(target: string, env = process.env): boolean {
  try {
    const url = new URL(target);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return false;
    const origins = env.AI_REVIEW_LLM_ALLOWED_ORIGINS ?? env.AI_REVIEW_LLM_BASE_URL ?? "";
    return origins.split(",").some(value => value.trim() && new URL(value.trim()).origin === url.origin);
  } catch {
    return false;
  }
}

export const fetchLlm: typeof fetch = async (input, init) => {
  const target = typeof input === "string" || input instanceof URL ? String(input) : input.url;
  if (!allowedLlmDestination(target)) throw new Error("LLM destination not permitted by server policy");
  return fetch(input, { ...init, redirect: "error" });
};
