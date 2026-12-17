// Build the outbound URL from operator configuration. Only the path and query
// are taken from the provider request, never the authority or credentials.
function destination(target: string, env = process.env): URL | undefined {
  try {
    const url = new URL(target);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
    const origins = env.AI_REVIEW_LLM_ALLOWED_ORIGINS ?? env.AI_REVIEW_LLM_BASE_URL ?? "";
    for (const value of origins.split(",")) {
      if (!value.trim()) continue;
      const trusted = new URL(value.trim());
      if (trusted.origin !== url.origin || trusted.username || trusted.password) continue;
      trusted.pathname = url.pathname;
      trusted.search = url.search;
      trusted.hash = "";
      return trusted;
    }
  } catch {
    return;
  }
}

export function allowedLlmDestination(target: string, env = process.env): boolean {
  return !!destination(target, env);
}

export const fetchLlm: typeof fetch = async (input, init) => {
  const url = destination(typeof input === "string" || input instanceof URL ? String(input) : input.url);
  if (!url) throw new Error("LLM destination not permitted by server policy");
  return fetch(url.href, { ...init, redirect: "error" });
};
