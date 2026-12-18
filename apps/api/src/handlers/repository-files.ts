import { FetchHttpClient } from "@ai-review/git";
import { GitHubRepositorySource, GitLabRepositorySource } from "@ai-review/project-index";

export function eligiblePath(path: string): boolean {
  return !!path && !path.startsWith("/") && !path.includes("\\") &&
    !/[\x00-\x1f]/.test(path) && !path.split("/").some(p =>
      !p || p === "." || p === ".." || ["node_modules", ".git", "dist", "build", ".next", ".env"].includes(p) || p.startsWith(".env.")) &&
    /\.(?:[cm]?[jt]sx?|py|java|go|rs|rb|php|cs|c|cpp|h|hpp|swift|kt|vue|svelte|css|scss|html|sql|sh|ya?ml|json|toml|md)$/i.test(path);
}

export function parsePublicRepository(input: string): { host: "github.com" | "gitlab.com"; path: string } {
  const url = new URL(input);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash ||
    !["github.com", "gitlab.com"].includes(url.hostname)) throw new Error("Use an HTTPS GitHub or GitLab repository URL.");
  const path = url.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  const parts = path.split("/");
  if (parts.length < 2 || (url.hostname === "github.com" && parts.length !== 2) ||
    parts.some(p => !/^[a-zA-Z0-9_.-]+$/.test(p) || p === "." || p === ".." || p === "-"))
    throw new Error("Invalid repository path.");
  return { host: url.hostname as "github.com" | "gitlab.com", path };
}

export async function repositoryFiles(input: string): Promise<{path: string; text: string}[]> {
  const { host, path } = parsePublicRepository(input);
  const deadline = AbortSignal.timeout(60000);
  let requests = 0;
  const boundedFetch: typeof fetch = async (url, init) => {
    if (++requests > 600) throw new Error("Repository request limit exceeded.");
    const target = new URL(String(url));
    if (!["https://api.github.com", "https://gitlab.com"].includes(target.origin)) throw new Error("Invalid destination.");
    const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.any([deadline, AbortSignal.timeout(15000)]) });
    const limit = target.pathname.includes("/trees/") || target.pathname.includes("/repository/tree") ? 8 * 1024 * 1024 : 4 * 1024 * 1024;
    const reader = response.body?.getReader();
    if (!reader) return response;
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > limit) { await reader.cancel(); throw new Error("Repository response exceeds limit."); }
      parts.push(item.value);
    }
    return new Response(Buffer.concat(parts), {status: response.status, headers: response.headers});
  };
  const http = new FetchHttpClient(boundedFetch);
  const source = host === "github.com"
    ? new GitHubRepositorySource(http, {repositoryPath: path, maxRateLimitRetries: 0})
    : new GitLabRepositorySource(http, {baseUrl: "https://gitlab.com", projectPath: path, maxRateLimitRetries: 0});
  const ref = await source.resolveRef(undefined, deadline);
  const tree = await source.listTree(ref.commitSha, deadline);
  if (tree.length > 5000) throw new Error("Repository tree exceeds 5000 files.");
  const entries = tree.filter(e => eligiblePath(e.path));
  if (entries.length > 500) throw new Error("Repository exceeds 500 supported files.");
  const files: {path: string; text: string}[] = [];
  let size = 0;
  for (const entry of entries) {
    if (entry.size && entry.size > 2 * 1024 * 1024) throw new Error("Repository exceeds 2 MB.");
    const text = await source.readFile(entry, ref.commitSha, deadline);
    size += Buffer.byteLength(text);
    if (size > 2 * 1024 * 1024) throw new Error("Repository exceeds 2 MB.");
    files.push({path: entry.path, text});
  }
  return files;
}
