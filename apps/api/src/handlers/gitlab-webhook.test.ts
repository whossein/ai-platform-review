import { describe, expect, it } from "vitest";
import { parseGitLabWebhook } from "./gitlab-webhook";

const sha = "a".repeat(40);
function input(action = "open") {
  return {
    token: "secret", secret: "secret", event: "Merge Request Hook", authorized: true,
    project: { id: "local", repositoryUrl: "https://gitlab.example/group/repo.git", gitlabProjectId: 12 },
    payload: {
      object_kind: "merge_request", project: { id: 12, web_url: "https://evil.example" },
      object_attributes: { iid: 7, action, target_project_id: 12, last_commit: { id: sha }, url: "https://evil.example" },
      oldrev: "b".repeat(40),
    },
  };
}

describe("GitLab webhook parsing", () => {
  it("builds a trusted URL and stable key for each head", () => {
    const result = parseGitLabWebhook(input());
    expect(result).toMatchObject({ kind: "review", projectId: "local", mrIid: 7, sha,
      mergeRequestUrl: "https://gitlab.example/group/repo/-/merge_requests/7" });
    expect(parseGitLabWebhook(input("reopen"))).toEqual(result);
    expect(parseGitLabWebhook(input("update"))).toEqual(result);
    const nested = input("update");
    Object.assign(nested.payload.object_attributes, {oldrev: nested.payload.oldrev});
    nested.payload.oldrev = "";
    expect(parseGitLabWebhook(nested)).toEqual(result);
    const changed = input();
    changed.payload.object_attributes.last_commit.id = "c".repeat(40);
    expect(parseGitLabWebhook(changed)).not.toEqual(result);
  });
  it("requires secret, authorization and matching project", () => {
    expect(parseGitLabWebhook({ ...input(), token: "wrong" })).toEqual({ kind: "rejected", status: 401 });
    expect(parseGitLabWebhook({ ...input(), secret: undefined })).toEqual({ kind: "rejected", status: 401 });
    expect(parseGitLabWebhook({ ...input(), authorized: false })).toEqual({ kind: "rejected", status: 403 });
    const foreign = input();
    foreign.payload.project.id = 99;
    expect(parseGitLabWebhook(foreign)).toEqual({ kind: "rejected", status: 403 });
    const target = input();
    target.payload.object_attributes.target_project_id = 99;
    expect(parseGitLabWebhook(target)).toEqual({ kind: "rejected", status: 403 });
  });
  it("ignores unrelated events and updates without a changed head", () => {
    expect(parseGitLabWebhook(input("close"))).toEqual({ kind: "ignored" });
    expect(parseGitLabWebhook({ ...input(), event: "Push Hook" })).toEqual({ kind: "ignored" });
    const update = input("update");
    update.payload.oldrev = "";
    expect(parseGitLabWebhook(update)).toEqual({ kind: "ignored" });
    update.payload.oldrev = sha;
    expect(parseGitLabWebhook(update)).toEqual({ kind: "rejected", status: 400 });
  });
  it("rejects malformed data and unsafe repository URLs", () => {
    expect(parseGitLabWebhook({ ...input(), payload: null })).toEqual({ kind: "rejected", status: 400 });
    const bad = input();
    bad.payload.object_attributes.last_commit.id = "invalid";
    expect(parseGitLabWebhook(bad)).toEqual({ kind: "rejected", status: 400 });
    expect(parseGitLabWebhook({ ...input(), project: { ...input().project, repositoryUrl: "https://user:pass@evil.example/a/b" } }))
      .toEqual({ kind: "rejected", status: 403 });
  });
});
