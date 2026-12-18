import { describe, expect, it, vi } from "vitest";
import { repositoryFiles, parsePublicRepository } from "./repository-files.js";

describe("public repository URL", () => {
  it("accepts supported repository paths", () => {
    expect(parsePublicRepository("https://github.com/org/repo.git")).toEqual({host: "github.com", path: "org/repo"});
    expect(parsePublicRepository("https://gitlab.com/group/sub/repo").path).toBe("group/sub/repo");
  });
  it("rejects credentials, arbitrary hosts and non-HTTPS URLs", () => {
    for (const url of ["https://localhost/a/b", "http://github.com/a/b", "https://x@github.com/a/b", "https://github.com/a/b?x=1"])
      expect(() => parsePublicRepository(url)).toThrow();
  });
});

it("reads a public snapshot at the resolved commit without forwarding credentials", async () => {
  const responses = [{ default_branch: "main" }, { sha: "head" },
    { tree: [{ type: "blob", path: "app.ts", sha: "blob" }] },
    { encoding: "base64", content: "Y29uc3QgYSA9IDE7" }];
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json(responses.shift()));
  vi.stubGlobal("fetch", fetchMock);
  try {
    expect(await repositoryFiles("https://github.com/org/repo")).toEqual([{path: "app.ts", text: "const a = 1;"}]);
    expect(fetchMock.mock.calls[2]?.[0]).toContain("/trees/head");
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
    }
  } finally { vi.unstubAllGlobals(); }
});
