import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProjectStore } from "../project-store.js";
import { SecurityContext, getMasterEncryptionKey } from "./index.js";
import { gitActionAllowed, localWriteAllowed } from "./action-policy.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "review-policy-"));
  vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});

const diff = "https://gitlab.com/team/project/-/merge_requests/1";
async function fixture() {
  const security = new SecurityContext(dir);
  const admin = await security.userStore.setupFirstAdmin({
    email: "admin@example.test",
    name: "Admin",
    password: "Password123!",
  });
  const member = { ...admin, id: "member", role: "MEMBER" as const };
  const { project } = await new ProjectStore(dir).findOrCreateFromUrl(diff);
  return { security, admin, member, project };
}

it("limits local writes to the configured root and administrators", async () => {
  const { admin, member } = await fixture();
  const env = { AI_REVIEW_LOCAL_ROOT: dir };
  expect(await localWriteAllowed(admin, dir, {})).toBe(false);
  expect(await localWriteAllowed(member, dir, env)).toBe(false);
  expect(await localWriteAllowed(admin, os.tmpdir(), env)).toBe(false);
  expect(await localWriteAllowed(admin, dir, env)).toBe(true);
});

it("requires separate publish and approval permissions", async () => {
  const { admin, member, project, security } = await fixture();
  const env = { AI_REVIEW_ALLOW_PUBLISH: "true" };
  expect(await gitActionAllowed("publish", member, project, diff, false, security, env)).toBe(false);
  expect(await gitActionAllowed("publish", admin, project, diff, false, security, env)).toBe(true);
  expect(await gitActionAllowed("publish", admin, project, diff, true, security, env)).toBe(false);
  expect(
    await gitActionAllowed("publish", admin, project, diff, true, security, {
      ...env,
      AI_REVIEW_ALLOW_APPROVE: "true",
    }),
  ).toBe(true);
});

it("requires separate commit permission and registered project", async () => {
  const { admin, member, project, security } = await fixture();
  const env = { AI_REVIEW_ALLOW_COMMIT: "true" };
  expect(await gitActionAllowed("commit", member, project, diff, false, security, env)).toBe(false);
  expect(await gitActionAllowed("commit", admin, undefined, diff, false, security, env)).toBe(false);
  expect(await gitActionAllowed("commit", admin, project, diff, false, security, env)).toBe(true);
});

it("rejects unauthorized registration before changing project history", async () => {
  const store = new ProjectStore(dir);
  const { project } = await store.findOrCreateFromUrl(diff);
  await expect(store.findOrCreateFromUrl(diff + "2", undefined, async () => false)).rejects.toMatchObject({
    status: 403,
  });
  expect((await store.getProject(project.id))?.mergeRequests).toHaveLength(1);
});

it("initializes one durable key concurrently and refuses malformed keys", async () => {
  const keys = await Promise.all(Array.from({ length: 8 }, () => getMasterEncryptionKey(dir)));
  expect(keys.every((key) => key.equals(keys[0]!))).toBe(true);
  await fs.writeFile(path.join(dir, "security.key"), "bad");
  await expect(getMasterEncryptionKey(dir)).rejects.toThrow("Invalid");
});

it("never replaces a missing key for existing credentials", async () => {
  await fs.writeFile(path.join(dir, "credentials.json"), '{"credentials":{"user":{}}}');
  await expect(getMasterEncryptionKey(dir)).rejects.toThrow("Restore");
});

it("propagates persistence errors and resumes the project write queue", async () => {
  const store = new ProjectStore(dir);
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk full"));
  await expect(store.findOrCreateFromUrl(diff)).rejects.toThrow("disk full");
  expect(await store.lookupRepository(diff)).toBeUndefined();
  await store.findOrCreateFromUrl(diff + "2");
  expect(await new ProjectStore(dir).lookupRepository(diff)).toBeDefined();
});

it("recovers audit writes and does not discard corrupt history", async () => {
  const store = new SecurityContext(dir).auditStore;
  const item = { action: "PROJECT_UPDATED" as const, entityType: "project", entityId: "test" };
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk full"));
  await expect(store.log(item)).rejects.toThrow("disk full");
  await store.log({ ...item, entityId: "second" });
  const file = path.join(dir, "audit-logs.json");
  expect(JSON.parse(await fs.readFile(file, "utf8")).logs).toEqual([
    expect.objectContaining({ entityId: "second" }),
  ]);
  await fs.writeFile(file, "broken");
  await expect(new SecurityContext(dir).auditStore.log(item)).rejects.toThrow();
  expect(await fs.readFile(file, "utf8")).toBe("broken");
});

it("verifies stored credentials on restart and rejects a different key", async () => {
  const store = new SecurityContext(dir).credentialStore;
  await store.setCredential("user", "gitlab", "synthetic-value");
  await new SecurityContext(dir).credentialStore.verifyEncryptionKey();
  vi.stubEnv("CREDENTIAL_ENCRYPTION_KEY", "different-test-key");
  await expect(new SecurityContext(dir).credentialStore.verifyEncryptionKey()).rejects.toThrow();
});

it("keeps personal Git credentials on the operator-configured origin", async () => {
  vi.stubEnv("GITLAB_BASE_URL", "https://git.example.test");
  const store = new SecurityContext(dir).credentialStore;
  await store.setCredential("user", "gitlab", "synthetic-token");
  expect(await store.tokenForRepository("user", "gitlab", diff)).toBeNull();
  expect(await store.tokenForRepository("user", "gitlab", "https://git.example.test/a/b")).toBe(
    "synthetic-token",
  );
});

function failNextWrite() {
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk full"));
}

it("does not commit a failed membership promotion with the next member", async () => {
  const { security, project, member } = await fixture();
  const store = security.memberStore;
  await store.addMember(project.id, member.id, "VIEWER");
  failNextWrite();
  await expect(store.updateMemberRole(project.id, member.id, "MANAGER")).rejects.toThrow("disk full");
  expect(await store.getUserProjectRole(project.id, member.id)).toBe("VIEWER");
  await store.addMember(project.id, "other", "VIEWER");
  expect(await new SecurityContext(dir).memberStore.getUserProjectRole(project.id, member.id)).toBe("VIEWER");
});

it("does not promote an account after a failed user write", async () => {
  const { security } = await fixture();
  const store = security.userStore;
  const account = { name: "Developer", password: "Password123!", role: "MEMBER" as const };
  const user = await store.createUser({ ...account, email: "a@example.test" });
  failNextWrite();
  await expect(store.setUserRole(user.id, "ADMIN")).rejects.toThrow("disk full");
  expect((await store.getUserById(user.id))?.role).toBe("MEMBER");
  await store.createUser({ ...account, email: "b@example.test" });
  expect((await new SecurityContext(dir).userStore.getUserById(user.id))?.role).toBe("MEMBER");
});

it("never publishes an unsuccessful session creation", async () => {
  const store = new SecurityContext(dir).sessionStore;
  failNextWrite();
  await expect(store.createSession("a")).rejects.toThrow("disk full");
  expect(await store.listUserSessions("a")).toHaveLength(0);
  await store.createSession("b");
  expect(await new SecurityContext(dir).sessionStore.listUserSessions("a")).toHaveLength(0);
});

it("keeps the original credential when replacement fails", async () => {
  const store = new SecurityContext(dir).credentialStore;
  await store.setCredential("a", "github", "old");
  failNextWrite();
  await expect(store.setCredential("a", "github", "new")).rejects.toThrow("disk full");
  expect(await store.getDecryptedToken("a", "github")).toBe("old");
  await store.setCredential("b", "gitlab", "other");
  expect(await new SecurityContext(dir).credentialStore.getDecryptedToken("a", "github")).toBe("old");
});

it("hides pending project changes and serializes concurrent saves after failure", async () => {
  const store = new ProjectStore(dir);
  const { project } = await store.findOrCreateFromUrl(diff);
  let release!: () => void;
  let started!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writing = new Promise<void>((resolve) => {
    started = resolve;
  });
  vi.spyOn(fs, "rename").mockImplementationOnce(async () => {
    started();
    await pending;
    throw Error("disk full");
  });
  const failed = store.setReviewConfig(project.id, { disabledAgents: ["agent.performance-reviewer"] });
  await writing;
  const next = store.updateProject(project.id, { name: "New name" });
  const visible = (await store.getProject(project.id))?.project;
  release();
  await expect(failed).rejects.toThrow("disk full");
  await next;
  expect(visible?.disabledAgents).toBeUndefined();
  const saved = (await new ProjectStore(dir).getProject(project.id))?.project;
  expect(saved?.name).toBe("New name");
  expect(saved?.disabledAgents).toBeUndefined();
  expect((await fs.readdir(dir)).filter((name) => name.includes(".tmp."))).toEqual([]);
});

it("only creates one administrator on simultaneous first-run requests", async () => {
  const store = new SecurityContext(dir).userStore;
  const results = await Promise.allSettled(
    ["a", "b"].map((name) =>
      store.setupFirstAdmin({ name, email: name + "@example.test", password: "Password123!" }),
    ),
  );
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(await new SecurityContext(dir).userStore.listUsers()).toHaveLength(1);
});
