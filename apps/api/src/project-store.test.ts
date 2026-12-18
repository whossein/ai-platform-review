import { savedReport } from "./saved-report.js";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { recordReviewHandler } from "./handlers/projects.js";
import { ProjectStore } from "./project-store.js";

describe("ProjectStore & Registry", () => {
  let tmpDir: string;
  let store: ProjectStore;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "project-store-test-"));
    store = new ProjectStore(tmpDir);
  });

  afterEach(async () => {
    try {
      await fs.rm(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it("limits report data, hides it in lists and evicts it with project history", async () => {
    const { project } = await store.findOrCreateFromUrl("https://gitlab.example.com/test/repo/-/merge_requests/1");
    const report = savedReport("digest", [{
      title: "redact me-secret", description: "glpat-faketoken12345", reason: "unsafe",
      location: { file: "db.ts", line: 42 }, prompt: "internal-input",
    } as never], ["me-secret"]);
    const params = { projectId: project.id, target: "test", result: { issues: [], markdown: "me-secret" } };
    await store.recordReview({ ...params, reviewId: "first", report });
    const data = await fs.readFile(path.join(tmpDir, "projects.json"), "utf8");
    expect(data).not.toMatch(/me-secret|glpat-faketoken12345|internal-input/);
    expect((await store.getProject(project.id))?.reviews[0]).not.toHaveProperty("report");
    expect((await store.getReport(project.id, "first"))?.findings[0]?.line).toBe(42);
    for (let i=0; i<100; i++) await store.recordReview({ ...params, reviewId: String(i) });
    expect(await store.getReport(project.id, "first")).toBeUndefined();
  });

  it("keeps imported claims and old scores out of both project averages", async () => {
    const { project, mergeRequest } = await store.findOrCreateFromUrl(
      "https://gitlab.company.com/team/legacy/-/merge_requests/7",
    );
    const { record } = await recordReviewHandler(store, project.id, {
      mergeRequestId: mergeRequest!.id, score: 100,
      result: { issues: [], execution: { reviewId: "client", mode: "ai", status: "completed",
        finalized: true, workflowStatus: "completed", stages: [], reasons: [],
        specialists: [{ agentId: "security", status: "completed", attempts: 1 }] } },
    });
    expect(record.gradeUnavailableReason).toBe("coverage-unknown");
    expect(record.score).toBeUndefined();
    expect((await store.getProject(project.id))?.mergeRequests[0]?.suggestedGrade).toBeUndefined();
    const file = path.join(tmpDir, "projects.json");
    const data = JSON.parse(await fs.readFile(file, "utf8"));
    const old = data.reviews[project.id][0];
    delete old.gradeUnavailableReason;
    old.score = 100;
    await fs.writeFile(file, JSON.stringify(data));
    const reloaded = new ProjectStore(tmpDir);
    const details = (await reloaded.getProject(project.id))!;
    expect(details.stats.averageScore).toBeUndefined();
    expect(details.reviews[0]?.gradeUnavailableReason).toBe("coverage-unknown");
    expect(details.reviews[0]?.score).toBeUndefined();
    expect((await reloaded.listProjects())[0]?.averageScore).toBeUndefined();
  });

  it("manually creates a Project with normalized gitHost, repositoryPath, namespace", async () => {
    const project = await store.createProject({
      name: "Custom PWA",
      repositoryUrl: "https://gitlab.company.com/frontend/storefront-pwa",
    });

    expect(project.id).toMatch(/^proj_/);
    expect(project.name).toBe("Custom PWA");
    expect(project.gitHost).toBe("gitlab.company.com");
    expect(project.repositoryPath).toBe("frontend/storefront-pwa");
    expect(project.namespace).toBe("frontend");
    expect(project.repositoryUrl).toBe("https://gitlab.company.com/frontend/storefront-pwa");

    const list = await store.listProjects();
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe(project.id);
  });

  it("prevents creating duplicate projects for the same repository", async () => {
    await store.createProject({
      repositoryUrl: "https://gitlab.company.com/frontend/storefront-pwa",
    });

    // Attempt duplicate with trailing slash, .git, and different project name
    await expect(
      store.createProject({
        name: "Different Display Name",
        repositoryUrl: "https://gitlab.company.com/frontend/storefront-pwa.git/",
      }),
    ).rejects.toThrow(/already exists/i);
  });

  it("considers same repo paths on DIFFERENT git hosts as distinct projects", async () => {
    const projA = await store.createProject({
      repositoryUrl: "https://git.company-a.com/team/my-app",
    });
    const projB = await store.createProject({
      repositoryUrl: "https://git.company-b.com/team/my-app",
    });

    expect(projA.id).not.toBe(projB.id);
    expect(projA.gitHost).toBe("git.company-a.com");
    expect(projB.gitHost).toBe("git.company-b.com");

    const list = await store.listProjects();
    expect(list).toHaveLength(2);
  });

  it("automatically creates a Project and MR when MR URL is submitted", async () => {
    const mrUrl =
      "https://gitlab.company.com/frontend/storefront-pwa/-/merge_requests/123";

    const { project, mergeRequest, created } =
      await store.findOrCreateFromUrl(mrUrl);

    expect(created).toBe(true);
    expect(project.name).toBe("storefront-pwa");
    expect(project.gitHost).toBe("gitlab.company.com");
    expect(project.repositoryPath).toBe("frontend/storefront-pwa");
    expect(project.namespace).toBe("frontend");
    expect(mergeRequest).toBeDefined();
    expect(mergeRequest?.mrNumber).toBe("123");
    expect(mergeRequest?.projectId).toBe(project.id);
  });

  it("does NOT duplicate project when another MR from the same repository is submitted", async () => {
    const mr1 =
      "https://gitlab.company.com/frontend/storefront-pwa/-/merge_requests/123";
    const mr2 =
      "https://gitlab.company.com/frontend/storefront-pwa/-/merge_requests/456";

    const res1 = await store.findOrCreateFromUrl(mr1);
    expect(res1.created).toBe(true);

    const res2 = await store.findOrCreateFromUrl(mr2);
    expect(res2.created).toBe(false);
    expect(res2.project.id).toBe(res1.project.id);
    expect(res2.mergeRequest?.mrNumber).toBe("456");
    expect(res2.mergeRequest?.projectId).toBe(res1.project.id);

    // Verify Project details contains both MRs
    const details = await store.getProject(res1.project.id);
    expect(details).toBeDefined();
    expect(details?.mergeRequests).toHaveLength(2);
    const mrNumbers = details?.mergeRequests.map((m) => m.mrNumber);
    expect(mrNumbers).toContain("123");
    expect(mrNumbers).toContain("456");
  });

  it("associates reviews with the Project and MergeRequest", async () => {
    const mrUrl =
      "https://gitlab.company.com/frontend/storefront-pwa/-/merge_requests/123";
    const { project, mergeRequest } = await store.findOrCreateFromUrl(mrUrl);

    const execution = { reviewId: "review-coverage", status: "partial", mode: "ai",
      stages: [], specialists: [], workflowStatus: "degraded", finalized: true,
      reasons: ["budget-exhausted"] } as const;
    const review = await store.recordReview({
      projectId: project.id,
      mergeRequestId: mergeRequest?.id,
      target: mrUrl,
      model: "gemini-2.0-flash",
      result: {
        execution,
        accepted: 2,
        total: 2,
        issues: [
          { severity: "high", accepted: true },
          { severity: "medium", accepted: true },
        ],
      },
    });

    expect(review.id).toBe(execution.reviewId);
    expect(review.execution).toEqual(execution);
    expect(review.projectId).toBe(project.id);
    expect(review.mergeRequestId).toBe(mergeRequest?.id);

    const details = await store.getProject(project.id);
    expect(details?.reviews).toHaveLength(1);
    expect(details?.stats.reviewCount).toBe(1);
    expect(review.score).toBeUndefined();
    expect(review.gradeUnavailableReason).toBeDefined();
    expect(details?.stats.averageScore).toBeUndefined();
  });

  it("keeps grade history and manual grades when later reviews lack coverage", async () => {
    const { project, mergeRequest } = await store.findOrCreateFromUrl(
      "https://gitlab.company.com/team/app/-/merge_requests/6",
    );
    const mr = mergeRequest!;
    const execution = {
      reviewId: "eligible", status: "completed", mode: "ai", finalized: true,
      workflowStatus: "completed", reasons: [], stages: [],
      specialists: [{ agentId: "security", status: "completed", attempts: 1 }],
    };
    const record = (value: unknown) => store.recordReview({
      projectId: project.id, mergeRequestId: mr.id, target: mr.url,
      result: { execution: value, issues: [] },
    });
    const eligible = await record(execution);
    expect(eligible.score).toBe(100);
    expect((await store.getProject(project.id))?.mergeRequests[0]?.suggestedGrade?.score).toBe(10);
    await store.gradeMergeRequest(project.id, mr.id, {
      score: 7, gradedById: "u1", gradedByName: "Sara",
      gradedAt: new Date().toISOString() as any,
    });
    const partial = await record({ ...execution, reviewId: "partial", status: "partial" });
    expect(partial.score).toBeUndefined();
    expect(partial.gradeUnavailableReason).toBe("partial");
    const details = (await store.getProject(project.id))!;
    expect(details.reviews).toHaveLength(2);
    expect(details.stats.averageScore).toBe(eligible.score);
    expect(details.mergeRequests[0]?.suggestedGrade?.reviewId).toBe("eligible");
    expect(details.mergeRequests[0]?.grade?.score).toBe(7);
    expect(details.mergeRequests[0]?.latestReviewGrade?.reviewId).toBe("partial");
    expect(details.mergeRequests[0]?.latestReviewGrade?.unavailableReason).toBe("partial");
  });

  it("withholds scores for reviews without sufficient execution coverage", async () => {
    const project = await store.createProject({ repositoryUrl: "https://gitlab.company.com/team/app" });
    const execution = {
      reviewId: "base", status: "completed", mode: "ai", finalized: true,
      workflowStatus: "completed", reasons: [], stages: [],
      specialists: [{ agentId: "security", status: "completed", attempts: 1 }],
    };
    const cases = [
      [undefined, "coverage-unknown"],
      [{ ...execution, mode: "rules-only" }, "rules-only"],
      [{ ...execution, status: "partial" }, "partial"],
      [{ ...execution, status: "failed" }, "failed"],
      [{ ...execution, status: "cancelled" }, "cancelled"],
      [{ ...execution, specialists: [] }, "insufficient-coverage"],
      [{ ...execution, finalized: false }, "insufficient-coverage"],
      [{ ...execution, workflowStatus: "degraded" }, "insufficient-coverage"],
      [{ ...execution, specialists: [...execution.specialists, { agentId: "quality", status: "skipped", attempts: 0 }] }, "insufficient-coverage"],
    ] as const;
    for (const [value, reason] of cases) {
      const review = await store.recordReview({
        projectId: project.id, target: "test", score: 100,
        result: { execution: value, issues: [] },
      });
      expect(review.score).toBeUndefined();
      expect(review.gradeUnavailableReason).toBe(reason);
    }
    expect((await store.getProject(project.id))?.stats.averageScore).toBeUndefined();
  });

  it("creates and updates custom instructions and description for a project", async () => {
    const project = await store.createProject({
      name: "Core Backend",
      repositoryUrl: "https://gitlab.company.com/backend/core-api",
      description: "Main backend API service",
      customInstructions: "Enforce strict Persian error messages and OWASP security rules.",
    });

    expect(project.description).toBe("Main backend API service");
    expect(project.customInstructions).toBe(
      "Enforce strict Persian error messages and OWASP security rules.",
    );

    const updated = await store.updateProject(project.id, {
      name: "Core Backend V2",
      description: "Updated description",
      customInstructions: "New AI guidelines: Always check database indices.",
    });

    expect(updated.name).toBe("Core Backend V2");
    expect(updated.description).toBe("Updated description");
    expect(updated.customInstructions).toBe(
      "New AI guidelines: Always check database indices.",
    );

    const reloaded = await store.getProject(project.id);
    expect(reloaded?.project.name).toBe("Core Backend V2");
    expect(reloaded?.project.customInstructions).toBe(
      "New AI guidelines: Always check database indices.",
    );
  });

  it("suggests a grade on review, stores author meta and keeps the reviewer grade", async () => {
    const { project, mergeRequest } = await store.findOrCreateFromUrl(
      "https://gitlab.company.com/team/app/-/merge_requests/5",
    );
    const mr = mergeRequest!;

    await store.recordReview({
      projectId: project.id,
      mergeRequestId: mr.id,
      target: mr.url,
      result: { execution: {
        reviewId: "complete", status: "completed", mode: "ai", finalized: true,
        workflowStatus: "completed", reasons: [], stages: [],
        specialists: [{ agentId: "security", status: "completed", attempts: 1 }],
      }, issues: [{ severity: "high", accepted: true }] },
    });
    await store.setMergeRequestMeta(project.id, mr.id, {
      title: "Add login",
      author: { username: "Ali", name: "Ali R" },
    });
    await store.gradeMergeRequest(project.id, mr.id, {
      score: 9,
      note: "good",
      gradedById: "u1",
      gradedByName: "Sara",
      gradedAt: new Date().toISOString() as any,
    });

    const details = await store.getProject(project.id);
    const saved = details!.mergeRequests[0]!;
    expect(saved.suggestedGrade?.score).toBe(9);
    expect(saved.suggestedGrade?.reason).toContain("1 high");
    expect(saved.grade?.score).toBe(9);
    expect(saved.author?.username).toBe("Ali");

    const devs = await store.listDevelopers(project.id);
    expect(devs).toHaveLength(1);
    expect(devs[0]?.averageGrade).toBe(9);

    await store.gradeMergeRequest(project.id, mr.id, null);
    expect((await store.getProject(project.id))!.mergeRequests[0]!.grade).toBeUndefined();
  });
});
