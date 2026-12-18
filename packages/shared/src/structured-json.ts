/** Accept a single JSON value, optionally enclosed in a Markdown code fence. */
export function parseStructuredJson(content: string): unknown {
  if (typeof content !== "string") return undefined;
  let text = content.trim();
  // Check delimiters directly to avoid backtracking on incomplete model output.
  if (text.startsWith("```")) {
    if (text.length < 6 || !text.endsWith("```")) return undefined;
    text = text.slice(3, -3);
    if (text.startsWith("json")) text = text.slice(4);
    text = text.trim();
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
