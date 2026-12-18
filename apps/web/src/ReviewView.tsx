import { useLocale } from "./locale.js";
import { estimateSpecialists, reconcileSelection, selectionCost } from "./specialistSelection.js";
import { ReviewExecutionDetails } from "./ReviewExecution.js";
import { CommentControls } from "./CommentControls.js";
import { batch, locked, patchDraft, prepare, settle, type Drafts } from "./comment-drafts.js";
import { directoryDiff, zipDiff, filesToDiff } from "./review-input.js";
import { useAccountStorage } from "./AuthContext.js";
import { useEffect, useState, useRef, useMemo } from "react";
import {
  FileCode,
  GitPullRequest,
  Archive,
  Folder,
  GitBranch,
  FolderGit2,
  ArrowRight,
} from "lucide-react";
import {
  authFetch,
  requestReview,
  ReviewCapacityError,
  requestEstimate,
  checkHealth,
  type ReviewIssue,
  type ReviewResponse,
  type EstimateResponse,
  type Project,
  type ProjectMergeRequest,
} from "./api.js";
import { parseRepositoryUrl } from "./url-helper.js";
import { useAppConfig } from "./Settings.js";
import { buildEnvOverrides, gitEnvFor } from "./review-env.js";
import { PublishIssueCard, snippetFromDiff } from "./PublishIssueCard.js";
import { MergeRequestGrade, canGradeMergeRequests } from "./MergeRequestGrade.js";
import { MergeRequestAiUsage } from "./MergeRequestAiUsage.js";

const SAMPLE_DIFF = `diff --git a/src/UserList.tsx b/src/UserList.tsx
--- a/src/UserList.tsx
+++ b/src/UserList.tsx
@@ -1,3 +1,12 @@
+const API_KEY = "sk-live-abcdef123456";
+export function UserList({ users }: { users: any }) {
+  console.log("rendering", users);
+  return (
+    <ul>
+      {users.map((u) => <li>{u.name}</li>)}
+    </ul>
+  );
+}
+`;

const SEVERITY_ORDER: Record<string, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

function IssueCard({ issue }: { issue: ReviewIssue }): React.JSX.Element {
  return (
    <li
      className={`issue sev-${issue.severity}`}
      data-accepted={issue.accepted}
    >
      <div className="issue-head">
        <span className={`badge sev-${issue.severity}`}>{issue.severity}</span>
        <span className="issue-title">{issue.title}</span>
        <span className="issue-confidence">
          {Math.round(issue.confidence * 100)}%
        </span>
      </div>
      <div className="issue-loc">
        {issue.location.file}
        {issue.location.line ? `:${issue.location.line}` : ""} ·{" "}
        {issue.category}
      </div>
      <p className="issue-why">{issue.reason}</p>
      {issue.suggestion ? (
        <p className="issue-fix">
          <strong>Suggestion:</strong> {issue.suggestion.description}
        </p>
      ) : null}
    </li>
  );
}

type InputMode = "diff" | "pr" | "zip" | "path" | "repo";

export interface ReviewViewProps {
  initialPrUrl?: string | undefined;
  initialMode?: InputMode | undefined;
  onNavigateToProjects?: ((projectId?: string) => void) | undefined;
}

export function ReviewView({
  initialPrUrl,
  initialMode,
  onNavigateToProjects,
}: ReviewViewProps = {}): React.JSX.Element {
  const storage = useAccountStorage();
  const [inputMode, setInputMode] = useState<InputMode>(
    () => initialMode || (storage.getItem("rv_inputMode") as InputMode) || "diff",
  );
  const [diff, setDiff] = useState<string>(
    () => storage.getItem("rv_diff") || SAMPLE_DIFF,
  );
  const [prUrl, setPrUrl] = useState<string>(
    () => initialPrUrl || storage.getItem("rv_prUrl") || "",
  );
  const [directoryFiles, setDirectoryFiles] = useState<File[]>([]);
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [localPath, setLocalPath] = useState<string>(
    () => storage.getItem("rv_localPath") || "",
  );
  const [repoUrl, setRepoUrl] = useState<string>(
    () => storage.getItem("rv_repoUrl") || "",
  );

  const [associatedProject, setAssociatedProject] = useState<Project | null>(null);
  const [associatedMr, setAssociatedMr] = useState<ProjectMergeRequest | null>(null);
  const [gradedMr, setGradedMr] = useState<ProjectMergeRequest | null>(null);

  const [loadedFromHistory, setLoadedFromHistory] = useState<number | null>(null);

  // Sync initialPrUrl if prop changes. Opening an MR from a project shows its
  // latest saved review (never another MR's leftover result).
  useEffect(() => {
    if (!initialPrUrl) return;
    let active = true;
    setPrUrl(initialPrUrl);
    setInputMode("pr");
    void import("./history.js").then(({ getHistory }) => {
      if (!active) return;
      const wanted = initialPrUrl.trim();
      const saved = getHistory(storage).find(
        (r) => r.inputMode === "pr" && r.target.trim() === wanted,
      );
      setGradedMr(null);
      setResult(saved ? saved.result : null);
      setLoadedFromHistory(saved ? saved.timestamp : null);
      setCodeSnippets({});
      setCodeLinks({});
      setSnippetErrors({});
    });
    return () => { active = false; };
  }, [initialPrUrl, storage]);


  // Real-time parsed repository info
  const parsedPrRepo = useMemo(() => {
    return prUrl ? parseRepositoryUrl(prUrl) : null;
  }, [prUrl]);

  // Auto-resolve or find project when prUrl is entered
  useEffect(() => {
    setAssociatedProject(null);
    setAssociatedMr(null);
    if (!prUrl.trim() || inputMode !== "pr") {
      return;
    }
    const parsed = parseRepositoryUrl(prUrl);
    if (!parsed) return;

    let isCurrent = true;
    const timer = setTimeout(async () => {
      try {
        const { findOrCreateProjectFromUrl } = await import("./api.js");
        const res = await findOrCreateProjectFromUrl(prUrl.trim(), undefined, gitEnvFor(config, language, prUrl.trim()));
        if (isCurrent && res) {
          if (res.project) setAssociatedProject(res.project);
          if (res.mergeRequest) setAssociatedMr(res.mergeRequest);
        }
      } catch (err) {
        // Fallback gracefully
      }
    }, 300);

    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [prUrl, inputMode]);

  const [threshold, setThreshold] = useState<number>(() => {
    const t = storage.getItem("rv_threshold");
    return t ? parseFloat(t) : 0.6;
  });
  const [result, setResult] = useState<ReviewResponse | null>(() => {
    const r = storage.getItem("rv_result");
    if (r) {
      try {
        return JSON.parse(r);
      } catch (e) {
        return null;
      }
    }
    return null;
  });
  const [actions, setActions] = useState<{
    target: string; publish: boolean; commit: boolean; local: boolean;
  } | null>(null);
  const target = inputMode === "pr" ? prUrl.trim() : inputMode === "path" ? localPath : "";
  const matchesReview = inputMode !== "pr" || result?.mergeRequest?.url === target;
  useEffect(() => {
    setActions(null);
    if (!result || inputMode !== "pr" || !target || !matchesReview) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await authFetch("/api/review-actions", {
          method: "POST",
          signal: controller.signal,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(inputMode === "pr" ? { diff: target } : { localPath: target }),
        });
        if (!response.ok) return;
        const flags = await response.json();
        if (!controller.signal.aborted) setActions({
          target, publish: flags.publish === true, commit: flags.commit === true, local: flags.local === true,
        });
      } catch {
        // Keep writes hidden if the policy cannot be loaded.
      }
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [result, target, matchesReview, inputMode]);
  const canPublish = inputMode === "pr" && matchesReview && actions?.target === target && actions.publish;
  const canCommit = inputMode === "pr" && matchesReview && actions?.target === target && actions.commit;
  const [estimate, setEstimate] = useState<EstimateResponse | null>(() => {
    if (initialPrUrl || inputMode === "path" || inputMode === "zip") return null;
    const e = storage.getItem("rv_estimate");
    if (e) {
      try {
        return JSON.parse(e);
      } catch (err) {
        return null;
      }
    }
    return null;
  });
  // Role is missing on results restored from an earlier session, so look it up.
  const [fetchedRole, setFetchedRole] = useState<string | undefined>(undefined);
  const resultProjectId = (result?.project || associatedProject)?.id;
  const resultHasRole = Boolean(result?.projectRole);
  useEffect(() => {
    if (!resultProjectId || resultHasRole) return;
    let current = true;
    import("./api.js")
      .then(({ fetchProjectDetails }) => fetchProjectDetails(resultProjectId))
      .then((d) => {
        if (current) setFetchedRole(d.userRole);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [resultProjectId, resultHasRole]);
  const [rulesOnly, setRulesOnly] = useState<boolean>(() => {
    try {
      return storage.getItem("rv_rulesOnly") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      storage.setItem("rv_rulesOnly", rulesOnly ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  }, [rulesOnly]);
  const [manualSelection, setManualSelection] = useState<boolean>(() => {
    try {
      const mode = storage.getItem("rv_selectionMode");
      return mode ? mode === "manual" : Boolean(estimate && storage.getItem("rv_selectedAgents"));
    } catch { return false; }
  });
  useEffect(() => {
    try { storage.setItem("rv_selectionMode", manualSelection ? "manual" : "auto"); } catch { /* storage unavailable */ }
  }, [manualSelection]);
  const [selectedAgents, setSelectedAgents] = useState<Set<string>>(() => {
    const a = storage.getItem("rv_selectedAgents");
    if (a) {
      try {
        const values: unknown = JSON.parse(a);
        if (Array.isArray(values) && values.every(value => typeof value === "string")) {
          const saved = new Set<string>(values);
          return estimate ? reconcileSelection(estimate, manualSelection ? saved : undefined, estimate) : saved;
        }
      } catch (err) {
        return new Set();
      }
    }
    return estimate ? reconcileSelection(estimate, undefined, null) : new Set();
  });
  const [loading, setLoading] = useState<boolean>(false);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [estimating, setEstimating] = useState<boolean>(false);
  const [queueOffer, setQueueOffer] = useState<{url: string; key: string} | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [apiUp, setApiUp] = useState<boolean | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const [config] = useAppConfig();
  const [reportMode, setReportMode] = useState<
    "visual" | "markdown" | "inline" | "json" | "publish"
  >(() => (storage.getItem("rv_reportMode") as any) || "visual");
  const [publishing, setPublishing] = useState<boolean>(false);
  const [publishSuccess, setPublishSuccess] = useState<boolean>(false);

  const { locale } = useLocale();
  const fa = locale === "fa";
  const [commentLocale, setCommentLocale] = useState(storage.getItem("rv_language"));
  const language = commentLocale === "fa" || commentLocale === "en" ? commentLocale : locale;
  const setLanguage = (next: string) => {
    storage.setItem("rv_language", next);
    setCommentLocale(next);
  };
  const draftKey = result ? "rv_comments:" + (result.draftId ?? "legacy-" + (loadedFromHistory ?? "current")) : "";
  const [saved, setSaved] = useState<{ key: string; drafts: Drafts }>({ key: "", drafts: {} });
  if (saved.key !== draftKey) {
    let drafts: Drafts = {};
    try { drafts = JSON.parse((result?.draftId && storage.getItem(draftKey)) || "{}") ?? {}; } catch { /* invalid cache */ }
    setSaved({ key: draftKey, drafts });
  }
  const prepIssues = prepare(result?.issues ?? [], threshold, saved.key === draftKey ? saved.drafts : {});
  const pending = batch(result?.issues ?? [], prepIssues);
  function setPrepIssues(update: (prev: Drafts) => Drafts) {
    setSaved(prev => prev.key === draftKey
      ? { key: draftKey, drafts: update(prepare(result?.issues ?? [], threshold, prev.drafts)) }
      : prev);
  }
  const [delivery, setDelivery] = useState("");
  const [codeSnippets, setCodeSnippets] = useState<
    Record<string, { startLine: number; lines: readonly string[] }>
  >({});

  const [codeLinks, setCodeLinks] = useState<Record<string, string>>({});
  const [snippetErrors, setSnippetErrors] = useState<Record<string, string>>({});


  useEffect(() => {
    storage.setItem("rv_inputMode", inputMode);
  }, [inputMode]);
  useEffect(() => {
    storage.setItem("rv_diff", diff);
  }, [diff]);
  useEffect(() => {
    storage.setItem("rv_prUrl", prUrl);
  }, [prUrl]);
  useEffect(() => {
    storage.setItem("rv_localPath", localPath);
  }, [localPath]);
  useEffect(() => {
    storage.setItem("rv_repoUrl", repoUrl);
  }, [repoUrl]);
  useEffect(() => {
    storage.setItem("rv_threshold", threshold.toString());
  }, [threshold]);
  useEffect(() => {
    storage.setItem("rv_result", result ? JSON.stringify(result) : "");
  }, [result]);
  useEffect(() => {
    storage.setItem(
      "rv_estimate",
      estimate ? JSON.stringify(estimate) : "",
    );
  }, [estimate]);
  useEffect(() => {
    storage.setItem(
      "rv_selectedAgents",
      JSON.stringify(Array.from(selectedAgents)),
    );
  }, [selectedAgents]);
  useEffect(() => {
    storage.setItem("rv_reportMode", reportMode);
  }, [reportMode]);


  useEffect(() => {
    if (!saved.key || !result?.draftId) return;
    try { storage.setItem(saved.key, JSON.stringify(saved.drafts)); }
    catch { setError("Could not save comment drafts. Browser storage is full."); }
  }, [saved, storage, result]);
  useEffect(() => {
    setDelivery("");
    setPublishSuccess(false);
  }, [result]);

  // Load the flagged code from the MR source branch for the Review & Publish tab.
  useEffect(() => {
    setCodeSnippets({});
    setCodeLinks({});
    setSnippetErrors({});
    if (reportMode !== "publish" || inputMode !== "pr" || !matchesReview || !prUrl.trim()) return;
    if (!result?.reviewDigest || !result.issues.length) return;
    const digest = result.reviewDigest;
    let cancelled = false;
    void import("./api.js")
      .then(({ requestCodeContext }) =>
        requestCodeContext(
          prUrl.trim(), digest,
          result.issues.map((i) => ({ file: i.location.file, line: i.location.line })),
          buildEnvOverrides(config, language, prUrl.trim()),
        ),
      )
      .then(({ snippets, errors, links }) => {
        if (cancelled) return;
        setCodeSnippets(snippets);
        setCodeLinks(links);
        setSnippetErrors(errors);
      })
      .catch((e: any) => {
        if (!cancelled) setSnippetErrors({ "*": e?.message || "Could not load code" });
      });
    return () => {
      cancelled = true;
    };
  }, [reportMode, inputMode, prUrl, result]);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null;
    if (loading) {
      setElapsedSeconds(0);
      interval = setInterval(() => {
        setElapsedSeconds((prev) => prev + 1);
      }, 1000);
    } else {
      setElapsedSeconds(0);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [loading]);

  const onCancelReview = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setLoading(false);
    setError("Review process cancelled by user.");
  };

  const isInputValid =
    (inputMode === "diff" && diff.trim().length > 0) ||
    (inputMode === "pr" && prUrl.trim().length > 0) ||
    (inputMode === "zip" && zipFile !== null) ||
    (inputMode === "path" && directoryFiles.length > 0) ||
    (inputMode === "repo" && repoUrl.trim().length > 0);

  const canEstimate = isInputValid;

  async function inputDiff(): Promise<string> {
    if (inputMode === "pr") return prUrl.trim();
    if (inputMode === "zip" && zipFile) return zipDiff(zipFile);
    if (inputMode === "path" && directoryFiles.length) return directoryDiff(directoryFiles);
    if (inputMode === "repo") {
      const response = await authFetch("/api/repository-files", {
        method: "POST", headers: {"content-type": "application/json"},
        body: JSON.stringify({url: repoUrl.trim()}),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not read repository.");
      return filesToDiff(body.files);
    }
    if (inputMode === "diff") return diff;
    throw new Error("Select a valid review input.");
  }

  const inputKey = inputMode === "diff" ? diff : inputMode === "pr" ? prUrl :
    inputMode === "path" ? localPath : inputMode === "repo" ? repoUrl : zipFile;
  const inputIdentity = useMemo(() => ({inputMode, inputKey, directoryFiles}), [inputMode, inputKey, directoryFiles]);
  const currentInputRef = useRef(inputIdentity);
  currentInputRef.current = inputIdentity;
  const previousInputRef = useRef(inputIdentity);
  const estimateKeyRef = useRef<unknown>(inputMode === "zip" || inputMode === "path" ? undefined : inputKey);
  useEffect(() => {
    if (previousInputRef.current === inputIdentity) return;
    previousInputRef.current = inputIdentity;
    abortControllerRef.current?.abort();
    setEstimate(null);
    setSelectedAgents(new Set());
    setManualSelection(false);
    setGradedMr(null);
    setResult(null);
    estimateKeyRef.current = undefined;
  }, [inputIdentity]);

  // Budget calculations
  const budgetLimit = config.BUDGET_LIMIT
    ? parseFloat(config.BUDGET_LIMIT)
    : null;
  const currentTotalAgents = rulesOnly ? 0 : selectedAgents.size;
  const currentEstimatedCost = estimate && !rulesOnly ? selectionCost(estimate, selectedAgents) : 0;
  const emptyManual = !rulesOnly && manualSelection && !!estimate && selectedAgents.size === 0;
  const isOverBudget =
    budgetLimit !== null && currentEstimatedCost > budgetLimit;

  useEffect(() => {
    void checkHealth().then(setApiUp);
  }, []);

  async function onPublish(retry = false): Promise<void> {
    if (!canPublish || !result || publishing) return;
    if (!result.reviewDigest) {
      setError("Run a fresh review before publishing this saved report.");
      return;
    }
    const sent = batch(result.issues, prepIssues, retry);
    if (!sent.length) return;
    const critical = result.issues.filter(i => i.severity === "critical" &&
      !locked(prepIssues[i.id]!) && !sent.some(item => item.id === i.id)).length;
    if (critical && !window.confirm(critical + " critical finding(s) will be omitted. Publish " + sent.length + " comments anyway?")) return;
    setPublishing(true);
    setError(null);
    setDelivery("");
    setPublishSuccess(false);
    try {
      const { requestPublish } = await import("./api.js");
      const outcome = await requestPublish(target, sent, result.reviewDigest, {
        ...gitEnvFor(config, language, target),
      });
      setPrepIssues(prev => settle(prev, sent, outcome));
      const failed = sent.length - outcome.publishedIds.length - outcome.skippedIds.length;
      setDelivery(`${outcome.publishedIds.length} published · ${outcome.skippedIds.length} duplicates · ${failed} failed` +
        (outcome.summaryError ? " · Summary failed: " + outcome.summaryError : ""));
      setPublishSuccess(!failed && !outcome.summaryError && outcome.publishedIds.length > 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Publication unconfirmed");
    } finally {
      setPublishing(false);
    }
  }

  async function onEstimate(): Promise<void> {
    const prevEstimate = estimate;
    const prevSelected = selectedAgents;
    setEstimating(true);
    setError(null);
    setGradedMr(null);
    setResult(null);

    try {
      const diffToEstimate = await inputDiff();
      const envOverrides = buildEnvOverrides(
        config,
        language,
        inputMode === "pr" ? prUrl.trim() : undefined,
      );

      let projectId: string | undefined;
      if (inputMode === "pr") {
        try {
          const { findOrCreateProjectFromUrl } = await import("./api.js");
          const resolved = await findOrCreateProjectFromUrl(prUrl.trim(), undefined, gitEnvFor(config, language, prUrl.trim()));
          if (currentInputRef.current !== inputIdentity) return;
          projectId = resolved.project.id;
          setAssociatedProject(resolved.project);
          setAssociatedMr(resolved.mergeRequest ?? null);
        } catch {
          // Estimate the URL without a project if it could not be associated.
        }
      }
      if (currentInputRef.current !== inputIdentity) return;
      const res = await requestEstimate(diffToEstimate, envOverrides, projectId);
      if (currentInputRef.current !== inputIdentity) return;
      estimateKeyRef.current = inputKey;
      // Preserve manual choices by ID and reapply the latest project policy.
      setEstimate(res);
      setSelectedAgents(reconcileSelection(res, manualSelection ? prevSelected : undefined, prevEstimate));
    } catch (e) {
      if (currentInputRef.current === inputIdentity) setError(e instanceof Error ? e.message : "estimation failed");
    } finally {
      setEstimating(false);
    }
  }

  async function onReview(): Promise<void> {
    setLoadedFromHistory(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setQueueOffer(null);
    setLoading(true);
    setError(null);
    setGradedMr(null);
    setResult(null);

    let diffToReview = diff;
    let autoProjectId: string | undefined = undefined;
    let autoMergeRequestId: string | undefined = undefined;

    if (inputMode === "pr") {
      if (!prUrl.trim()) {
        setError("Please enter a valid Merge Request or Pull Request URL.");
        setLoading(false);
        return;
      }
      diffToReview = prUrl.trim();

      // Automatically find or create Project and associate MR
      try {
        const { findOrCreateProjectFromUrl } = await import("./api.js");
        const auto = await findOrCreateProjectFromUrl(prUrl.trim(), undefined, gitEnvFor(config, language, prUrl.trim()));
        autoProjectId = auto.project.id;
        autoMergeRequestId = auto.mergeRequest?.id;
        if (currentInputRef.current !== inputIdentity) { setLoading(false); return; }
        setAssociatedProject(auto.project);
        if (auto.mergeRequest) setAssociatedMr(auto.mergeRequest);
      } catch (err) {
        console.warn("Could not pre-resolve project from MR URL:", err);
      }
    }

    if (controller.signal.aborted) return;
    try {
      diffToReview = await inputDiff();
      if (controller.signal.aborted || currentInputRef.current !== inputIdentity) return;
      const envOverrides = buildEnvOverrides(
        config,
        language,
        inputMode === "pr" ? prUrl.trim() : undefined,
      );

      const res = await requestReview(
        diffToReview,
        threshold,
        envOverrides,
        rulesOnly ? [] : manualSelection && estimate && estimateKeyRef.current === inputKey ? Array.from(selectedAgents) : undefined,
        controller.signal,
        autoProjectId,
        autoMergeRequestId,
        inputMode === "pr" ? associatedProject?.customInstructions : undefined,
        inputMode === "pr" ? associatedProject?.name : undefined,
        rulesOnly ? "rules-only" : manualSelection && estimate && estimateKeyRef.current === inputKey ? "manual" : "auto",
      );
      if (controller.signal.aborted || currentInputRef.current !== inputIdentity) return;
      setGradedMr(null);
      setResult(res);
      if (res.project) setAssociatedProject(res.project);
      if (res.mergeRequest) setAssociatedMr(res.mergeRequest);

      try {
        const { saveReviewToHistory } = await import("./history.js");
        let target = "Custom diff snippet";
        // Cast inputMode to any to bypass TS narrowing from earlier early-returns
        const mode = inputMode as any;
        if (mode === "pr") target = prUrl;
        else if (mode === "path") target = localPath;
        else if (mode === "repo") target = repoUrl;
        else if (mode === "zip") target = zipFile?.name || "ZIP File";

        const usedModel =
          config.AI_REVIEW_LLM_MODEL ||
          config.AI_REVIEW_LLM_PROVIDER ||
          "Unknown Model";
        saveReviewToHistory(
          storage,
          mode,
          target,
          usedModel,
          res,
          autoProjectId || res.project?.id,
          autoMergeRequestId || res.mergeRequest?.id,
        );
      } catch (e) {
        console.warn("Failed to save to history", e);
      }
    } catch (e: any) {
      if (currentInputRef.current !== inputIdentity) return;
      if (e?.name === "AbortError" || controller.signal.aborted) {
        setError("Review process cancelled.");
      } else {
        if (e instanceof ReviewCapacityError && e.queueEligible && inputMode === "pr") {
          setQueueOffer({ url: prUrl.trim(), key: crypto.randomUUID() });
        }
        setError(e instanceof Error ? e.message : "review failed");
      }
    } finally {
      if (abortControllerRef.current === controller) {
        setLoading(false);
        abortControllerRef.current = null;
      }
    }
  }

  const issues = result
    ? [...result.issues].sort(
        (a, b) =>
          (a.accepted === b.accepted ? 0 : a.accepted ? -1 : 1) ||
          (SEVERITY_ORDER[a.severity] ?? 9) -
            (SEVERITY_ORDER[b.severity] ?? 9) ||
          b.rankScore - a.rankScore,
      )
    : [];

  function generateInlineComments(iss: ReviewIssue[]): string {
    if (iss.length === 0) return "No issues found to comment on.";
    let output = "";
    const byFile = iss.reduce(
      (acc, issue) => {
        if (!acc[issue.location.file]) acc[issue.location.file] = [];
        acc[issue.location.file].push(issue);
        return acc;
      },
      {} as Record<string, ReviewIssue[]>,
    );

    for (const [file, fileIssues] of Object.entries(byFile)) {
      output += `// ==================================================================\n`;
      output += `// File: ${file}\n`;
      output += `// ==================================================================\n\n`;
      for (const issue of fileIssues) {
        const lineStr = issue.location.line
          ? `Line ${issue.location.line}`
          : "Global Context";
        const prefix =
          issue.severity === "critical" || issue.severity === "high"
            ? "FIXME"
            : "TODO";
        output += `// ${prefix} [${issue.severity.toUpperCase()}] at ${lineStr}:\n`;
        output += `// ${issue.title} - ${issue.reason}\n`;
        if (issue.suggestion) {
          output += `// Suggestion: ${issue.suggestion.description}\n`;
        }
        output += `\n`;
      }
    }
    return output;
  }

  return (
    <div
      className="review-view"
      style={{ maxWidth: "1100px", margin: "0 auto" }}
    >
      <header className="view-header" style={{ marginBottom: "1.5rem" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
          <h1 style={{ margin: 0, fontSize: "1.5rem" }}>{fa ? "بررسی کد" : "Code Review"}</h1>
          <span className={`api-status ${apiUp ? "up" : "down"}`}>
            {apiUp == null
              ? (fa ? "در حال اتصال…" : "checking API…")
              : apiUp
                ? (fa ? "سرویس متصل است" : "API online")
                : (fa ? "سرویس قطع است" : "API offline")}
          </span>
          {config.AI_REVIEW_LLM_PROVIDER === "mock" && (
            <span
              style={{
                background: "var(--accent)",
                color: "white",
                padding: "0.2rem 0.6rem",
                borderRadius: "12px",
                fontSize: "0.75rem",
                fontWeight: 600,
              }}
            >
              TEST MODE (MOCK)
            </span>
          )}
        </div>
        <p className="tagline" style={{ marginTop: "0.5rem" }}>
          {fa ? "تغییرات کد یا لینک درخواست ادغام رو وارد کن." : "Start a review by providing a diff or a Merge Request URL."}
        </p>
      </header>

      <div
        className="settings-card"
        style={{
          background: "var(--panel)",
          padding: "1.5rem",
          borderRadius: "12px",
          border: "1px solid var(--border)",
          marginBottom: "1.5rem",
        }}
      >
        <div className="radio-cards-grid">
          <label
            className={`radio-card ${inputMode === "diff" ? "active" : ""}`}
            onClick={() => setInputMode("diff")}
          >
            <input
              type="radio"
              name="inputMode"
              value="diff"
              checked={inputMode === "diff"}
              onChange={() => setInputMode("diff")}
            />
            <div className="radio-indicator">
              <div className="radio-indicator-dot" />
            </div>
            <div className="radio-card-content">
              <span className="radio-card-icon">
                <FileCode size={16} />
              </span>
              <span>{fa ? "تغییرات کد" : "Raw Diff"}</span>
            </div>
          </label>

          <label
            className={`radio-card ${inputMode === "pr" ? "active" : ""}`}
            onClick={() => setInputMode("pr")}
          >
            <input
              type="radio"
              name="inputMode"
              value="pr"
              checked={inputMode === "pr"}
              onChange={() => setInputMode("pr")}
            />
            <div className="radio-indicator">
              <div className="radio-indicator-dot" />
            </div>
            <div className="radio-card-content">
              <span className="radio-card-icon">
                <GitPullRequest size={16} />
              </span>
              <span>{fa ? "لینک درخواست ادغام" : "Merge Request URL"}</span>
            </div>
          </label>

          <label
            className={`radio-card ${inputMode === "zip" ? "active" : ""}`}
            onClick={() => setInputMode("zip")}
          >
            <input
              type="radio"
              name="inputMode"
              value="zip"
              checked={inputMode === "zip"}
              onChange={() => setInputMode("zip")}
            />
            <div className="radio-indicator">
              <div className="radio-indicator-dot" />
            </div>
            <div className="radio-card-content">
              <span className="radio-card-icon">
                <Archive size={16} />
              </span>
              <span>{fa ? "فایل ZIP" : "ZIP File"}</span>
            </div>
          </label>

          <label
            className={`radio-card ${inputMode === "path" ? "active" : ""}`}
            onClick={() => setInputMode("path")}
          >
            <input
              type="radio"
              name="inputMode"
              value="path"
              checked={inputMode === "path"}
              onChange={() => setInputMode("path")}
            />
            <div className="radio-indicator">
              <div className="radio-indicator-dot" />
            </div>
            <div className="radio-card-content">
              <span className="radio-card-icon">
                <Folder size={16} />
              </span>
              <span>{fa ? "مسیر محلی" : "Local Path"}</span>
            </div>
          </label>

          <label
            className={`radio-card ${inputMode === "repo" ? "active" : ""}`}
            onClick={() => setInputMode("repo")}
          >
            <input
              type="radio"
              name="inputMode"
              value="repo"
              checked={inputMode === "repo"}
              onChange={() => setInputMode("repo")}
            />
            <div className="radio-indicator">
              <div className="radio-indicator-dot" />
            </div>
            <div className="radio-card-content">
              <span className="radio-card-icon">
                <GitBranch size={16} />
              </span>
              <span>{fa ? "مخزن گیت" : "Git Repository"}</span>
            </div>
          </label>
        </div>

        {["path", "zip", "repo"].includes(inputMode) && (
          <p>Estimation and review send up to 500 supported files (2 MB total) to the server. Check for secrets first.
            {inputMode === "repo" && " Use the default branch of a public GitHub.com or GitLab.com repository."}
            {inputMode === "zip" && " ZIP limit: 20 MB."}
          </p>
        )}
        {inputMode === "diff" && (
          <div className="form-group" style={{ marginBottom: "1.25rem" }}>
            <label>Unified Diff Content</label>
            <textarea
              value={diff}
              onChange={(e) => setDiff(e.target.value)}
              spellCheck={false}
              rows={12}
              placeholder="Paste a unified diff here…"
              style={{
                width: "100%",
                background: "var(--bg)",
                color: "var(--text)",
                border: "1px solid var(--border)",
                borderRadius: "6px",
                padding: "0.75rem",
                fontFamily: "monospace",
                fontSize: "0.85rem",
              }}
            />
          </div>
        )}

        {inputMode === "pr" && (
          <div className="form-group" style={{ marginBottom: "1.25rem" }}>
            <label>Merge Request / Pull Request URL</label>
            <input
              type="url"
              value={prUrl}
              onChange={(e) => setPrUrl(e.target.value)}
              placeholder="https://gitlab.company.com/ecommerce/storefront/-/merge_requests/123 or GitHub PR URL"
              style={{
                width: "100%",
                maxWidth: "100%",
                boxSizing: "border-box",
                background: "var(--bg)",
                color: "var(--text)",
                border: "1px solid var(--border)",
                borderRadius: "6px",
                padding: "0.75rem",
                wordBreak: "break-all",
              }}
            />

            {parsedPrRepo && (
              <div
                className="detected-repo-box responsive-url-box"
                style={{
                  marginTop: "0.75rem",
                  background: "var(--panel)",
                  border: "1px solid rgba(59, 130, 246, 0.4)",
                  borderRadius: "8px",
                  padding: "0.85rem 1rem",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: "0.75rem",
                  minWidth: 0,
                  maxWidth: "100%",
                  boxSizing: "border-box",
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", gap: "0.75rem", minWidth: 0, flex: "1 1 240px", maxWidth: "100%" }}>
                  <div
                    style={{
                      background: "rgba(59, 130, 246, 0.15)",
                      color: "var(--accent)",
                      padding: "0.4rem",
                      borderRadius: "6px",
                      marginTop: "0.15rem",
                      flexShrink: 0,
                    }}
                  >
                    <FolderGit2 size={20} />
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.25rem", minWidth: 0, flex: 1, maxWidth: "100%" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap", minWidth: 0, maxWidth: "100%" }}>
                      <span style={{ color: "var(--muted)", fontSize: "0.85rem", fontWeight: 500, flexShrink: 0 }}>
                        Project:
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onNavigateToProjects &&
                          onNavigateToProjects(associatedProject?.id)
                        }
                        style={{
                          background: "none",
                          border: "none",
                          padding: 0,
                          cursor: onNavigateToProjects ? "pointer" : "default",
                          color: "var(--accent)",
                          fontWeight: 700,
                          fontSize: "0.95rem",
                          textDecoration: onNavigateToProjects ? "underline" : "none",
                          textUnderlineOffset: "3px",
                          wordBreak: "break-word",
                          textAlign: "left",
                        }}
                        title="Click to view Project Details"
                      >
                        {associatedProject?.name || parsedPrRepo.name}
                      </button>
                      {parsedPrRepo.mrNumber && (
                        <span
                          style={{
                            background: "rgba(59, 130, 246, 0.15)",
                            color: "var(--accent)",
                            padding: "0.15rem 0.5rem",
                            borderRadius: "4px",
                            fontWeight: 600,
                            fontSize: "0.75rem",
                            flexShrink: 0,
                          }}
                        >
                          MR #{parsedPrRepo.mrNumber}
                        </span>
                      )}
                      {associatedProject?.customInstructions && (
                        <span
                          style={{
                            background: "rgba(168, 85, 247, 0.15)",
                            color: "#c084fc",
                            padding: "0.15rem 0.5rem",
                            borderRadius: "4px",
                            fontWeight: 600,
                            fontSize: "0.75rem",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "0.3rem",
                            flexShrink: 0,
                          }}
                          title={`AI will enforce project instructions:\n${associatedProject.customInstructions}`}
                        >
                          🧠 AI Guidelines Active ({associatedProject.customInstructions.length} chars)
                        </span>
                      )}
                    </div>

                    <div
                      style={{
                        fontSize: "0.82rem",
                        color: "var(--muted)",
                        display: "flex",
                        alignItems: "center",
                        gap: "0.35rem",
                        flexWrap: "wrap",
                        minWidth: 0,
                        maxWidth: "100%",
                      }}
                    >
                      <span style={{ flexShrink: 0 }}>Repository:</span>
                      <span
                        className="break-url"
                        style={{
                          color: "var(--text)",
                          fontFamily: "ui-monospace, monospace",
                          fontWeight: 500,
                          wordBreak: "break-all",
                          overflowWrap: "anywhere",
                          minWidth: 0,
                          maxWidth: "100%",
                        }}
                      >
                        {associatedProject
                          ? `${associatedProject.gitHost}/${associatedProject.repositoryPath}`
                          : `${parsedPrRepo.gitHost}/${parsedPrRepo.repositoryPath}`}
                      </span>
                    </div>
                  </div>
                </div>

                {onNavigateToProjects && (
                  <button
                    type="button"
                    onClick={() =>
                      onNavigateToProjects(associatedProject?.id)
                    }
                    style={{
                      background: "var(--bg)",
                      border: "1px solid var(--border)",
                      color: "var(--text)",
                      borderRadius: "6px",
                      padding: "0.4rem 0.85rem",
                      fontSize: "0.8rem",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: "0.35rem",
                      fontWeight: 500,
                      flexShrink: 0,
                    }}
                  >
                    <span>Project Details</span>
                    <ArrowRight size={13} />
                  </button>
                )}
              </div>
            )}
            {associatedMr && associatedProject && (
              <div style={{ marginTop: "0.6rem" }}>
                <MergeRequestAiUsage
                  mr={gradedMr?.id === associatedMr.id ? gradedMr : associatedMr}
                  canEstimate={canGradeMergeRequests(fetchedRole)}
                  getEnv={() => buildEnvOverrides(config, language, prUrl.trim() || undefined)}
                  onUpdated={setGradedMr}
                />
              </div>
            )}
          </div>
        )}

        {inputMode === "zip" && (
          <div className="form-group" style={{ marginBottom: "1.25rem" }}>
            <label>Source Code Archive (.zip)</label>
            <input
              type="file"
              accept=".zip"
              onChange={(e) => setZipFile(e.target.files?.[0] || null)}
              style={{
                width: "100%",
                background: "var(--bg)",
                color: "var(--text)",
                border: "1px dashed var(--border)",
                borderRadius: "6px",
                padding: "2rem 1rem",
                textAlign: "center",
                cursor: "pointer",
              }}
            />
            {zipFile && (
              <p
                style={{
                  marginTop: "0.5rem",
                  fontSize: "0.85rem",
                  color: "var(--low)",
                }}
              >
                Selected: {zipFile.name}
              </p>
            )}
          </div>
        )}

        {inputMode === "path" && (
          <div className="form-group" style={{ marginBottom: "1.25rem" }}>
            <label>Select Local Directory</label>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "0.5rem",
              }}
            >
              <input
                type="file"
                ref={(input) => {
                  if (input) input.webkitdirectory = true;
                }}
                multiple
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  setDirectoryFiles(files);
                  setLocalPath(files[0]?.webkitRelativePath.split("/")[0] || "");

                }}
                style={{
                  width: "100%",
                  background: "var(--bg)",
                  color: "var(--text)",
                  border: "1px dashed var(--border)",
                  borderRadius: "6px",
                  padding: "2rem 1rem",
                  textAlign: "center",
                  cursor: "pointer",
                }}
              />
              {localPath && (
                <p
                  style={{
                    margin: 0,
                    fontSize: "0.85rem",
                    color: "var(--low)",
                  }}
                >
                  {localPath}
                </p>
              )}
            </div>
            <p
              style={{
                marginTop: "0.5rem",
                fontSize: "0.8rem",
                color: "var(--muted)",
              }}
            >
              Note: The browser will ask for permission to read the directory.
            </p>
          </div>
        )}

        {inputMode === "repo" && (
          <div className="form-group" style={{ marginBottom: "1.25rem" }}>
            <label>Git Repository URL</label>
            <input
              type="url"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              placeholder="https://github.com/org/repo.git"
              style={{
                width: "100%",
                background: "var(--bg)",
                color: "var(--text)",
                border: "1px solid var(--border)",
                borderRadius: "6px",
                padding: "0.75rem",
              }}
            />
          </div>
        )}

        <div
          className="controls"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-end",
            gap: "1rem",
            marginTop: "1rem",
          }}
        >
          <div
            className="form-group"
            style={{ flex: 1, maxWidth: "200px", margin: 0 }}
          >
            <label
              style={{
                display: "flex",
                justifyContent: "space-between",
                marginBottom: "0.5rem",
              }}
            >
              <span>Confidence Threshold</span>
              <strong>{threshold.toFixed(2)}</strong>
            </label>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              style={{ width: "100%", accentColor: "var(--accent)" }}
            />
          </div>

          <div
            className="form-group"
            style={{ flex: 1, maxWidth: "200px", margin: 0 }}
          >
            <label style={{ display: "block", marginBottom: "0.5rem" }}>
              {fa ? "زبان نظرها" : "Comment Language"}
            </label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as "en" | "fa")}
              style={{
                width: "100%",
                padding: "0.5rem",
                borderRadius: "4px",
                border: "1px solid var(--border)",
                background: "var(--bg)",
                color: "var(--text)",
              }}
            >
              <option value="en">English (Default)</option>
              <option value="fa">Persian (فارسی)</option>
            </select>
          </div>

          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            {!estimate ? (
              <button
                onClick={() => void onEstimate()}
                disabled={publishing || estimating || loading || !canEstimate}
                className="secondary-button"
                style={{
                  minWidth: "150px",
                  background: "var(--panel)",
                  color: "var(--text)",
                  border: "1px solid var(--border)",
                }}
              >
                {estimating ? "Analyzing..." : "Run Pre-Review & Estimate"}
              </button>
            ) : (
              <button
                onClick={() => void onEstimate()}
                disabled={publishing || estimating || loading || !canEstimate}
                className="secondary-button"
                style={{
                  minWidth: "130px",
                  background: "transparent",
                  border: "1px solid var(--border)",
                  color: "var(--text)",
                }}
              >
                {estimating ? "Recalculating…" : "Re-Estimate"}
              </button>
            )}

            <button
              onClick={() => void onReview()}
              disabled={publishing || loading || estimating || isOverBudget || !isInputValid || emptyManual}
              style={{
                minWidth: "150px",
                opacity: isOverBudget ? 0.5 : 1,
                cursor: isOverBudget ? "not-allowed" : undefined,
              }}
              title={
                isOverBudget
                  ? "Estimated cost exceeds your budget limit"
                  : undefined
              }
            >
              {fa ? (loading ? "در حال بررسی…" : rulesOnly ? "فقط اجرای قوانین" : "شروع بررسی با هوش مصنوعی") : loading ? "Reviewing…" : rulesOnly ? "Run rules only" : "Start AI Code Review"}
            </button>
          </div>
        </div>
      </div>

      {/* Live Active Review Progress Monitor */}
      {loading && (
        <div
          style={{
            background: "var(--panel)",
            border: "1px solid rgba(99, 102, 241, 0.4)",
            borderRadius: "12px",
            padding: "1.5rem",
            marginBottom: "1.5rem",
            boxShadow: "0 8px 24px rgba(99, 102, 241, 0.12)",
            position: "relative",
            overflow: "hidden",
          }}
        >
          {/* Animated top progress indicator */}
          <div
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              height: "3px",
              background:
                "linear-gradient(90deg, var(--accent) 0%, #a855f7 50%, var(--accent) 100%)",
              backgroundSize: "200% 100%",
              animation: "pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite",
            }}
          />

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "1rem",
              marginBottom: "1.25rem",
            }}
          >
            <div
              style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}
            >
              <div
                style={{
                  width: "38px",
                  height: "38px",
                  borderRadius: "50%",
                  background: "rgba(99, 102, 241, 0.15)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--accent)",
                  fontSize: "1.2rem",
                }}
              >
                ⚡
              </div>
              <div>
                <h3
                  style={{
                    margin: 0,
                    fontSize: "1.05rem",
                    color: "var(--text)",
                    fontWeight: 600,
                  }}
                >
                  AI Review In Progress / فرآیند بررسی فعال است
                </h3>
                <p
                  style={{
                    margin: "0.2rem 0 0 0",
                    fontSize: "0.82rem",
                    color: "var(--muted)",
                  }}
                >
                  Deep multi-agent code analysis running without timeout
                </p>
              </div>
            </div>

            <div
              style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}
            >
              <div
                style={{
                  background: "rgba(99, 102, 241, 0.1)",
                  border: "1px solid rgba(99, 102, 241, 0.25)",
                  borderRadius: "6px",
                  padding: "0.35rem 0.75rem",
                  fontSize: "0.9rem",
                  fontWeight: 600,
                  color: "var(--accent)",
                  display: "flex",
                  alignItems: "center",
                  gap: "0.35rem",
                  fontFamily: "monospace",
                }}
              >
                ⏱ {Math.floor(elapsedSeconds / 60)}:
                {(elapsedSeconds % 60).toString().padStart(2, "0")}s
              </div>
              <button
                type="button"
                onClick={onCancelReview}
                className="secondary-button"
                style={{
                  padding: "0.4rem 0.85rem",
                  fontSize: "0.8rem",
                  color: "var(--high)",
                  borderColor: "rgba(239, 68, 68, 0.3)",
                }}
              >
                لغو (Cancel)
              </button>
            </div>
          </div>

          {/* Stepper Phases */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
              gap: "0.75rem",
              marginBottom: "1.25rem",
            }}
          >
            <div
              style={{
                background:
                  elapsedSeconds >= 0
                    ? "rgba(99, 102, 241, 0.08)"
                    : "var(--bg)",
                border: `1px solid ${elapsedSeconds < 4 ? "var(--accent)" : "rgba(99, 102, 241, 0.3)"}`,
                borderRadius: "8px",
                padding: "0.75rem",
              }}
            >
              <div
                style={{
                  fontSize: "0.75rem",
                  fontWeight: 600,
                  color: "var(--muted)",
                  textTransform: "uppercase",
                  marginBottom: "0.25rem",
                }}
              >
                Phase 1
              </div>
              <div
                style={{
                  fontSize: "0.85rem",
                  fontWeight: 500,
                  color: "var(--text)",
                }}
              >
                {elapsedSeconds < 4
                  ? "🔄 Ingesting & Slicing Context"
                  : "✓ Context Slice Prepared"}
              </div>
            </div>

            <div
              style={{
                background:
                  elapsedSeconds >= 4
                    ? "rgba(99, 102, 241, 0.08)"
                    : "var(--bg)",
                border: `1px solid ${elapsedSeconds >= 4 && elapsedSeconds < 10 ? "var(--accent)" : "rgba(99, 102, 241, 0.3)"}`,
                borderRadius: "8px",
                padding: "0.75rem",
              }}
            >
              <div
                style={{
                  fontSize: "0.75rem",
                  fontWeight: 600,
                  color: "var(--muted)",
                  textTransform: "uppercase",
                  marginBottom: "0.25rem",
                }}
              >
                Phase 2
              </div>
              <div
                style={{
                  fontSize: "0.85rem",
                  fontWeight: 500,
                  color: "var(--text)",
                }}
              >
                {elapsedSeconds < 4
                  ? "⏳ Static Analysis Pending"
                  : elapsedSeconds < 10
                    ? "🔄 Static Rules & Routing"
                    : "✓ Static Rules & Routing Done"}
              </div>
            </div>

            <div
              style={{
                background:
                  elapsedSeconds >= 10
                    ? "rgba(99, 102, 241, 0.08)"
                    : "var(--bg)",
                border: `1px solid ${elapsedSeconds >= 10 && elapsedSeconds < 45 ? "var(--accent)" : "rgba(99, 102, 241, 0.3)"}`,
                borderRadius: "8px",
                padding: "0.75rem",
              }}
            >
              <div
                style={{
                  fontSize: "0.75rem",
                  fontWeight: 600,
                  color: "var(--muted)",
                  textTransform: "uppercase",
                  marginBottom: "0.25rem",
                }}
              >
                Phase 3
              </div>
              <div
                style={{
                  fontSize: "0.85rem",
                  fontWeight: 500,
                  color: "var(--text)",
                }}
              >
                {elapsedSeconds < 10
                  ? "⏳ Specialist Reviewers"
                  : elapsedSeconds < 45
                    ? "🧠 Parallel AI Agents Thinking..."
                    : "✓ Agent Analysis Complete"}
              </div>
            </div>

            <div
              style={{
                background:
                  elapsedSeconds >= 45
                    ? "rgba(99, 102, 241, 0.08)"
                    : "var(--bg)",
                border: `1px solid ${elapsedSeconds >= 45 ? "var(--accent)" : "rgba(99, 102, 241, 0.2)"}`,
                borderRadius: "8px",
                padding: "0.75rem",
              }}
            >
              <div
                style={{
                  fontSize: "0.75rem",
                  fontWeight: 600,
                  color: "var(--muted)",
                  textTransform: "uppercase",
                  marginBottom: "0.25rem",
                }}
              >
                Phase 4
              </div>
              <div
                style={{
                  fontSize: "0.85rem",
                  fontWeight: 500,
                  color: "var(--text)",
                }}
              >
                {elapsedSeconds < 45
                  ? "⏳ Critic & Adjudication"
                  : "⚖️ Adjudicating & Rendering Report..."}
              </div>
            </div>
          </div>

          <div
            style={{
              background: "rgba(34, 197, 94, 0.08)",
              border: "1px solid rgba(34, 197, 94, 0.25)",
              borderRadius: "8px",
              padding: "0.75rem 1rem",
              fontSize: "0.82rem",
              color: "var(--text)",
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <span style={{ fontSize: "1rem" }}>🛡️</span>
            <span>
              ارتباط زنده است: به دلیل پردازش چندعاملی و تحلیل دقیق کد، این
              فرآیند ممکن است بین ۳۰ تا ۹۰ ثانیه زمان ببرد. سیستم با تایم‌اوت ۱۰
              دقیقه‌ای و سقف منابع باز پیکربندی شده و قطع نخواهد شد.
            </span>
          </div>
        </div>
      )}

      {estimate && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "1.5rem",
            marginBottom: "1.5rem",
          }}
        >
          <div
            style={{
              background: "rgba(47, 129, 247, 0.05)",
              border: "1px solid rgba(47, 129, 247, 0.2)",
              padding: "1.25rem",
              borderRadius: "12px",
            }}
          >
            <h3
              style={{
                margin: "0 0 1rem 0",
                fontSize: "1.1rem",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                color: "var(--text)",
              }}
            >
              AI Review Estimation
            </h3>
            {(() => {
              const inputTokensPerAgent = estimate.inputTokensPerAgent ?? (
                estimate.totalAgents > 0 && estimate.estimatedInputTokens
                  ? estimate.estimatedInputTokens / estimate.totalAgents
                  : estimate.totalAgents > 0
                    ? estimate.estimatedTokens / estimate.totalAgents
                    : 0);
              const outputTokensPerAgent = estimate.outputTokensPerAgent ?? (
                estimate.totalAgents > 0 && estimate.estimatedOutputTokens
                  ? estimate.estimatedOutputTokens / estimate.totalAgents
                  : 1000);

              const currentInputTokens = Math.round(
                inputTokensPerAgent * currentTotalAgents,
              );
              const currentOutputTokens = Math.round(
                outputTokensPerAgent * currentTotalAgents,
              );
              const allAgents = estimateSpecialists(estimate);

              const inputRate =
                estimate.inputCostPer1M !== undefined
                  ? `$${estimate.inputCostPer1M}`
                  : "$0.15";
              const outputRate =
                estimate.outputCostPer1M !== undefined
                  ? `$${estimate.outputCostPer1M}`
                  : "$0.60";

              return (
                <>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns:
                        "repeat(auto-fit, minmax(140px, 1fr))",
                      gap: "1rem",
                      marginBottom: "1rem",
                    }}
                  >
                    <div>
                      <div
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--muted)",
                          marginBottom: "0.25rem",
                        }}
                      >
                        Agents Active
                      </div>
                      <div
                        style={{
                          fontSize: "1.25rem",
                          fontWeight: 600,
                          color: "var(--text)",
                        }}
                      >
                        {currentTotalAgents}
                      </div>
                    </div>
                    <div>
                      <div
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--muted)",
                          marginBottom: "0.25rem",
                        }}
                      >
                        Est. Input Tokens
                      </div>
                      <div
                        style={{
                          fontSize: "1.25rem",
                          fontWeight: 600,
                          color: "var(--text)",
                        }}
                      >
                        {currentInputTokens.toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--muted)",
                          marginBottom: "0.25rem",
                        }}
                      >
                        Est. Output Tokens
                      </div>
                      <div
                        style={{
                          fontSize: "1.25rem",
                          fontWeight: 600,
                          color: "var(--text)",
                        }}
                      >
                        {currentOutputTokens.toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--muted)",
                          marginBottom: "0.25rem",
                        }}
                      >
                        Rate / 1M Tokens
                      </div>
                      <div
                        style={{
                          fontSize: "0.95rem",
                          fontWeight: 600,
                          color: "var(--text)",
                          marginTop: "0.25rem",
                        }}
                      >
                        {config.AI_REVIEW_LLM_PROVIDER === "ollama"
                          ? "Free (Local)"
                          : `${inputRate} in / ${outputRate} out`}
                      </div>
                    </div>
                    <div>
                      <div
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--muted)",
                          marginBottom: "0.25rem",
                        }}
                      >
                        Est. Cost (USD)
                      </div>
                      <div
                        style={{
                          fontSize: "1.25rem",
                          fontWeight: 600,
                          color: isOverBudget ? "#f87171" : "var(--low)",
                        }}
                      >
                        ~${currentEstimatedCost.toFixed(5)}
                        {isOverBudget && (
                          <span
                            style={{
                              fontSize: "0.75rem",
                              marginLeft: "0.5rem",
                              color: "#f87171",
                              fontWeight: "normal",
                            }}
                          >
                            (Exceeds limit of ${budgetLimit?.toFixed(2)})
                          </span>
                        )}
                      </div>
                    </div>
                    {budgetLimit !== null && (
                      <div>
                        <div
                          style={{
                            fontSize: "0.8rem",
                            color: "var(--muted)",
                            marginBottom: "0.25rem",
                          }}
                        >
                          Max Budget
                        </div>
                        <div
                          style={{
                            fontSize: "1.25rem",
                            fontWeight: 600,
                            color: "var(--text)",
                          }}
                        >
                          ${budgetLimit.toFixed(2)}
                        </div>
                      </div>
                    )}
                  </div>

                  <label
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.5rem",
                      marginTop: "1rem",
                      fontSize: "0.9rem",
                      cursor: "pointer",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={rulesOnly}
                      onChange={(e) => setRulesOnly(e.target.checked)}
                      style={{ accentColor: "var(--accent)" }}
                    />
                    <span>
                      <strong>Rules only (no AI)</strong> — fast, free, deterministic
                      checks for Python, Java, C#, PHP, Go, Kotlin, Swift, JS/TS, shell
                      and Docker; no tokens are spent.
                    </span>
                  </label>

                  <div
                    style={{
                      fontSize: "0.85rem",
                      marginTop: "1rem",
                      opacity: rulesOnly ? 0.4 : 1,
                      pointerEvents: rulesOnly ? "none" : undefined,
                    }}
                  >
                    <div
                      style={{
                        color: "var(--muted)",
                        marginBottom: "0.75rem",
                        fontWeight: 600,
                      }}
                    >
                      {manualSelection ? "Manual selection" : "Automatic selection"}
                      {emptyManual && <p role="alert">Select at least one specialist or choose Rules only.</p>}
                      {manualSelection && <button type="button" disabled={rulesOnly} onClick={() => {
                        setManualSelection(false);
                        setSelectedAgents(reconcileSelection(estimate, undefined, null));
                      }} style={{ marginInlineStart: "0.75rem" }}>Use automatic selection</button>}
                    </div>
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns:
                          "repeat(auto-fill, minmax(210px, 1fr))",
                        gap: "0.5rem",
                      }}
                    >
                      {allAgents.map((a) => {
                        const isChecked = !rulesOnly && !a.disabled && (a.required || selectedAgents.has(a.id));
                        return (
                          <label
                            key={a.id}
                            className={`agent-checkbox-pill ${isChecked ? "active" : ""}`}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={rulesOnly || a.disabled || a.required}
                              onChange={() => {
                                setManualSelection(true);
                                setSelectedAgents((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(a.id)) next.delete(a.id);
                                  else next.add(a.id);
                                  return next;
                                });
                              }}
                              style={{
                                accentColor: "var(--accent)",
                                cursor: "pointer",
                              }}
                            />
                            <span
                              style={{
                                fontSize: "0.8rem",
                                wordBreak: "break-all",
                              }}
                            >
                              {a.name}{a.required ? " (required)" : ""}{a.disabled ? " (disabled)" : ""}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {queueOffer && inputMode === "pr" && queueOffer.url === prUrl.trim() && <div role="status">
        <button onClick={async () => {
          try {
            const response = await authFetch("/api/review-jobs", { method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ mrUrl: queueOffer.url, idempotencyKey: queueOffer.key }) });
            if (!response.ok) throw new Error("Could not queue review. Please retry.");
            setQueueOffer(null);
            setError(null);
            window.location.hash = "#/review-queue";
          } catch (e) { setError(e instanceof Error ? e.message : "Could not queue review."); }
        }}>{fa ? "افزودن به صف با تنظیمات سرور" : "Queue review using server settings"}</button>
      </div>}
      {error ? (
        <div className="error" style={{ marginBottom: "1.5rem" }}>
          ⚠ {error}
        </div>
      ) : null}

      {result ? (
        <section
          className="results"
          dir={fa ? "rtl" : "ltr"}
          style={{ textAlign: fa ? "right" : "left" }}
        >
          <ReviewExecutionDetails execution={result.execution} language={locale} />
          {loadedFromHistory !== null && (
            <div
              dir="ltr"
              style={{
                textAlign: "left",
                background: "rgba(47,129,247,0.1)",
                border: "1px solid var(--accent)",
                borderRadius: 8,
                padding: "0.7rem 1rem",
                marginBottom: "1.25rem",
                fontSize: "0.88rem",
              }}
            >
              Showing the saved review from{" "}
              <strong>{new Date(loadedFromHistory).toLocaleString()}</strong>. Run
              the review again for fresh results.
            </div>
          )}
          {result.mode === "rules-only" && (
            <div
              dir="ltr"
              style={{
                textAlign: "left",
                background: "rgba(47,129,247,0.1)",
                border: "1px solid var(--accent)",
                borderRadius: 8,
                padding: "0.7rem 1rem",
                marginBottom: "1.25rem",
                fontSize: "0.88rem",
              }}
            >
              <strong>{fa ? "بررسی با قوانین" : "Rules-only review"}</strong> — deterministic checks ran; no AI was
              used and no tokens were spent. Turn off “Rules only” to add AI
              specialists.
            </div>
          )}
          {result.mode !== "rules-only" &&
            (result.llmConfigured === false || (result.errors?.length ?? 0) > 0) && (
            <div
              dir="ltr"
              role="alert"
              style={{
                textAlign: "left",
                background: "rgba(210,153,34,0.12)",
                border: "1px solid var(--medium)",
                borderRadius: 8,
                padding: "0.85rem 1rem",
                marginBottom: "1.25rem",
                fontSize: "0.9rem",
                lineHeight: 1.6,
              }}
            >
              {result.llmConfigured === false ? (
                <>
                  <strong>⚠️ No AI provider is connected.</strong> Only the built-in
                  deterministic rules ran, so AI specialists did not review this code
                  and the result may be incomplete. Add an API key in Settings → AI
                  Providers and run the review again.
                </>
              ) : (
                <>
                  <strong>⚠️ {result.errors!.length} AI specialist(s) failed</strong>, so
                  the result may be incomplete:
                </>
              )}
              {(result.errors?.length ?? 0) > 0 && (
                <ul style={{ margin: "0.4rem 0 0", paddingLeft: "1.2rem" }}>
                  {result.errors!.slice(0, 6).map((e, i) => (
                    <li key={i}>
                      <code>{e.agentId}</code> — {e.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {(() => {
            const baseMr = result.mergeRequest || associatedMr;
            const mr = baseMr && gradedMr?.id === baseMr.id ? gradedMr : baseMr;
            if (!mr) return null;
            return (
              <div
                style={{
                  background: "var(--panel)",
                  border: "1px solid var(--border)",
                  borderRadius: "8px",
                  padding: "0.9rem 1rem",
                  marginBottom: "1rem",
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.4rem",
                }}
              >
                <div style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                  MR #{mr.mrNumber} · Author:{" "}
                  <strong style={{ color: "var(--text)" }}>
                    {mr.author ? mr.author.name || mr.author.username : "unknown (set a Git token to fetch it)"}
                  </strong>
                </div>
                <MergeRequestGrade
                  mr={mr}
                  canGrade={canGradeMergeRequests(result.projectRole ?? fetchedRole)}
                  onUpdated={setGradedMr}
                />
                <MergeRequestAiUsage
                  mr={mr}
                  canEstimate={canGradeMergeRequests(result.projectRole ?? fetchedRole)}
                  getEnv={() => buildEnvOverrides(config, language, prUrl.trim() || undefined)}
                  onUpdated={setGradedMr}
                />
              </div>
            );
          })()}
          <div
            className="summary"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: "1.5rem",
              flexWrap: "wrap",
              gap: "1rem",
              flexDirection: language === "fa" ? "row-reverse" : "row",
            }}
          >
            <div dir="ltr" style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
              <span>
                <strong>{result.accepted}</strong> accepted / {result.total} total findings
              </span>
              {(result.project || associatedProject) && (
                <div
                  className="responsive-url-box"
                  style={{
                    background: "rgba(59, 130, 246, 0.15)",
                    border: "1px solid rgba(59, 130, 246, 0.35)",
                    padding: "0.35rem 0.75rem",
                    borderRadius: "6px",
                    fontSize: "0.82rem",
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "0.45rem",
                    minWidth: 0,
                    maxWidth: "100%",
                  }}
                >
                  <FolderGit2 size={15} style={{ color: "var(--accent)", flexShrink: 0 }} />
                  <span style={{ color: "var(--muted)", flexShrink: 0 }}>Project:</span>
                  <button
                    type="button"
                    onClick={() =>
                      onNavigateToProjects &&
                      onNavigateToProjects((result.project || associatedProject)?.id)
                    }
                    style={{
                      background: "none",
                      border: "none",
                      padding: 0,
                      color: "var(--accent)",
                      fontWeight: 700,
                      cursor: onNavigateToProjects ? "pointer" : "default",
                      textDecoration: onNavigateToProjects ? "underline" : "none",
                      textUnderlineOffset: "2px",
                      fontSize: "0.82rem",
                      wordBreak: "break-word",
                    }}
                    title="Click to view Project Details"
                  >
                    {(result.project || associatedProject)?.name}
                  </button>
                  <span
                    className="break-url"
                    style={{
                      color: "var(--muted)",
                      fontFamily: "monospace",
                      fontSize: "0.75rem",
                      wordBreak: "break-all",
                      overflowWrap: "anywhere",
                    }}
                  >
                    ({(result.project || associatedProject)?.gitHost}/{(result.project || associatedProject)?.repositoryPath})
                  </span>
                  {(result.mergeRequest || associatedMr) && (
                    <span
                      style={{
                        background: "rgba(59, 130, 246, 0.25)",
                        color: "var(--accent)",
                        padding: "0.1rem 0.4rem",
                        borderRadius: "4px",
                        fontWeight: 600,
                        fontSize: "0.75rem",
                        flexShrink: 0,
                      }}
                    >
                      MR #{(result.mergeRequest || associatedMr)?.mrNumber}
                    </span>
                  )}
                  {(result.project || associatedProject)?.customInstructions && (
                    <span
                      style={{
                        background: "rgba(168, 85, 247, 0.2)",
                        color: "#c084fc",
                        padding: "0.1rem 0.4rem",
                        borderRadius: "4px",
                        fontWeight: 600,
                        fontSize: "0.75rem",
                        flexShrink: 0,
                      }}
                      title="Reviewed using project-specific AI system guidelines"
                    >
                      🧠 Project AI Guidelines Applied
                    </span>
                  )}
                </div>
              )}
            </div>
            <div
              style={{
                display: "flex",
                gap: "0.5rem",
                background: "var(--panel)",
                padding: "0.25rem",
                borderRadius: "8px",
                border: "1px solid var(--border)",
              }}
            >
              <button
                onClick={() => setReportMode("visual")}
                style={{
                  background:
                    reportMode === "visual" ? "var(--accent)" : "transparent",
                  color: reportMode === "visual" ? "white" : "var(--text)",
                  border: "none",
                  padding: "0.4rem 0.75rem",
                  borderRadius: "4px",
                  cursor: "pointer",
                  fontSize: "0.85rem",
                  fontWeight: reportMode === "visual" ? 600 : 400,
                }}
              >
                Snippet Report
              </button>
              <button
                onClick={() => setReportMode("markdown")}
                style={{
                  background:
                    reportMode === "markdown" ? "var(--accent)" : "transparent",
                  color: reportMode === "markdown" ? "white" : "var(--text)",
                  border: "none",
                  padding: "0.4rem 0.75rem",
                  borderRadius: "4px",
                  cursor: "pointer",
                  fontSize: "0.85rem",
                  fontWeight: reportMode === "markdown" ? 600 : 400,
                }}
              >
                PR Comment (MD)
              </button>
              <button
                onClick={() => setReportMode("inline")}
                style={{
                  background:
                    reportMode === "inline" ? "var(--accent)" : "transparent",
                  color: reportMode === "inline" ? "white" : "var(--text)",
                  border: "none",
                  padding: "0.4rem 0.75rem",
                  borderRadius: "4px",
                  cursor: "pointer",
                  fontSize: "0.85rem",
                  fontWeight: reportMode === "inline" ? 600 : 400,
                }}
              >
                Inline Comments
              </button>
              <button
                onClick={() => setReportMode("publish")}
                style={{
                  background:
                    reportMode === "publish" ? "var(--accent)" : "transparent",
                  color: reportMode === "publish" ? "white" : "var(--text)",
                  border: "none",
                  padding: "0.4rem 0.75rem",
                  borderRadius: "4px",
                  cursor: "pointer",
                  fontSize: "0.85rem",
                  fontWeight: reportMode === "publish" ? 600 : 400,
                }}
              >
                Review & Publish
              </button>
              <button
                onClick={() => setReportMode("json")}
                style={{
                  background:
                    reportMode === "json" ? "var(--accent)" : "transparent",
                  color: reportMode === "json" ? "white" : "var(--text)",
                  border: "none",
                  padding: "0.4rem 0.75rem",
                  borderRadius: "4px",
                  cursor: "pointer",
                  fontSize: "0.85rem",
                  fontWeight: reportMode === "json" ? 600 : 400,
                }}
              >
                JSON (CI/CD)
              </button>
            </div>
          </div>

          {reportMode === "visual" &&
            (issues.length === 0 ? (
              <p className="empty">No findings.</p>
            ) : (
              <ul className="issues">
                {issues.map((issue) => (
                  <IssueCard key={issue.id} issue={issue} />
                ))}
              </ul>
            ))}

          {reportMode === "markdown" && (
            <div>
              <div
                style={{
                  background: "var(--panel)",
                  padding: "1.25rem",
                  borderRadius: "8px",
                  border: "1px solid var(--border)",
                  overflowX: "auto",
                  marginBottom: "1rem",
                }}
              >
                <pre
                  style={{
                    margin: 0,
                    fontSize: "0.85rem",
                    fontFamily: "monospace",
                    whiteSpace: "pre-wrap",
                    color: "var(--text)",
                  }}
                >
                  {result.markdown}
                </pre>
              </div>
              <div
                style={{ display: "flex", alignItems: "center", gap: "1rem" }}
              >
                {canPublish && (
                  <button
                    onClick={() => void onPublish()}
                    disabled={publishing || !pending.length || !result.reviewDigest}
                    style={{
                      padding: "0.75rem 1.5rem",
                      background: "var(--accent)",
                      color: "white",
                      border: "none",
                      borderRadius: "8px",
                      fontWeight: 600,
                      cursor: publishing ? "wait" : "pointer",
                    }}
                  >
                    {publishing ? "Publishing..." : "Publish to Merge Request"}
                  </button>
                )}
                {inputMode === "pr" && !canPublish && (
                  <span style={{ color: "var(--muted)" }}>
                    {language === "fa" ? "انتشار برای این گزارش در دسترس نیست." : "Publishing is unavailable for this report."}
                  </span>
                )}
                {inputMode !== "pr" && (
                  <span style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                    You must use a Merge Request URL to publish directly.
                  </span>
                )}
                {delivery && <p role="status">{delivery}</p>}
                {publishSuccess && (
                  <span
                    style={{
                      fontSize: "0.85rem",
                      color: "var(--low)",
                      fontWeight: 600,
                    }}
                  >
                    ✓ Published Successfully!
                  </span>
                )}
              </div>
            </div>
          )}

          {reportMode === "inline" && (
            <div>
              <div
                style={{
                  background: "var(--panel)",
                  padding: "1.25rem",
                  borderRadius: "8px",
                  border: "1px solid var(--border)",
                  overflowX: "auto",
                  marginBottom: "1rem",
                }}
              >
                <p
                  style={{
                    marginTop: 0,
                    marginBottom: "1rem",
                    fontSize: "0.85rem",
                    color: "var(--muted)",
                  }}
                >
                  Pseudo-code snippet representation of findings with inline
                  comments. You can copy these to fix your code.
                </p>
                <pre
                  style={{
                    margin: 0,
                    fontSize: "0.85rem",
                    fontFamily: "monospace",
                    whiteSpace: "pre-wrap",
                    color: "var(--accent)",
                  }}
                >
                  {generateInlineComments(issues.filter((i) => i.accepted))}
                </pre>
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "1rem",
                  flexWrap: "wrap",
                }}
              >
                {canPublish && (
                  <button
                    onClick={() => void onPublish()}
                    disabled={publishing || !pending.length || !result.reviewDigest}
                    style={{
                      padding: "0.75rem 1.5rem",
                      background: "var(--accent)",
                      color: "white",
                      border: "none",
                      borderRadius: "8px",
                      fontWeight: 600,
                      cursor: publishing ? "wait" : "pointer",
                    }}
                  >
                    {publishing ? "Publishing..." : "Publish to Merge Request"}
                  </button>
                )}
                {inputMode !== "pr" && (
                  <span style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                    Requires MR URL input mode.
                  </span>
                )}
                {delivery && <p role="status">{delivery}</p>}
                {publishSuccess && (
                  <span
                    style={{
                      fontSize: "0.85rem",
                      color: "var(--low)",
                      fontWeight: 600,
                    }}
                  >
                    ✓ Published Successfully!
                  </span>
                )}

              </div>
            </div>
          )}

          {reportMode === "publish" && (
            <div>
              <p
                style={{
                  marginTop: 0,
                  marginBottom: "1.5rem",
                  color: "var(--muted)",
                  fontSize: "0.9rem",
                }}
              >
                Review and edit comments before publishing them to your Merge
                Request. Filters only change what you see. Publishing includes all checked findings, even hidden ones.
              </p>
              {(() => {
                const all = result.issues.filter((i) => prepIssues[i.id] !== undefined);
                const ids = all.map((i) => i.id);
                const selected = all.filter((i) => prepIssues[i.id]!.selected);
                const count = selected.length;
                const mr = result.mergeRequest || associatedMr;
                const rawMrUrl = mr?.url || (inputMode === "pr" ? prUrl.trim() : "");
                // Only http(s): a typed "javascript:..." URL must never become a clickable href.
                const mrUrl = /^https?:\/\//i.test(rawMrUrl) ? rawMrUrl : "";
                const sevs = ["critical", "high", "medium", "low", "info"] as const;
                const sevCount = (list: typeof all, sev: string): number =>
                  list.filter((i) => i.severity === sev).length;
                const files = new Set(selected.map((i) => i.location.file)).size;
                const cats = new Set(selected.map((i) => i.category)).size;
                const avgConf =
                  count > 0
                    ? Math.round((selected.reduce((a, i) => a + i.confidence, 0) / count) * 100)
                    : 0;
                const stat = (label: string, value: React.ReactNode): React.JSX.Element => (
                  <div style={{ minWidth: 90 }}>
                    <div style={{ fontSize: "1.15rem", fontWeight: 700, color: "var(--text)" }}>{value}</div>
                    <div style={{ fontSize: "0.72rem", color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                      {label}
                    </div>
                  </div>
                );
                return (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "1rem",
                      marginBottom: "1.25rem",
                      padding: "1.1rem 1.25rem",
                      background: "var(--panel)",
                      border: "1px solid var(--border)",
                      borderRadius: 12,
                    }}
                  >
                    {(mr || mrUrl) && (
                      <div dir="ltr" style={{ display: "flex", flexDirection: "column", gap: "0.3rem" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
                          <span style={{ fontWeight: 700, fontSize: "1rem", color: "var(--text)" }}>
                            {mr?.title || (mr ? `Merge Request #${mr.mrNumber}` : "Merge Request")}
                          </span>
                          {mr && <span style={{ fontSize: "0.8rem", color: "var(--muted)" }}>#{mr.mrNumber}</span>}
                          {mrUrl && (
                            <a href={mrUrl} target="_blank" rel="noreferrer" style={{ fontSize: "0.85rem", color: "var(--accent)" }}>
                              Open merge request ↗
                            </a>
                          )}
                        </div>
                        <div style={{ fontSize: "0.82rem", color: "var(--muted)", display: "flex", gap: "1rem", flexWrap: "wrap" }}>
                          {mr?.author && <span>👤 {mr.author.name || mr.author.username}</span>}
                          {mr?.sourceBranch && (
                            <span style={{ fontFamily: "monospace" }}>
                              {mr.sourceBranch}
                              {mr.targetBranch ? ` → ${mr.targetBranch}` : ""}
                            </span>
                          )}
                          {associatedProject && <span>📁 {associatedProject.name}</span>}
                        </div>
                      </div>
                    )}

                    <div dir="ltr" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                      {sevs.map((sev) => {
                        const total = sevCount(all, sev);
                        if (total === 0) return null;
                        return (
                          <span
                            key={sev}
                            style={{
                              fontSize: "0.82rem",
                              fontWeight: 600,
                              padding: "0.2rem 0.65rem",
                              borderRadius: 999,
                              border: `1px solid var(--${sev})`,
                              color: `var(--${sev})`,
                            }}
                          >
                            {sevCount(selected, sev)}/{total} {sev}
                          </span>
                        );
                      })}
                    </div>

                    <div dir="ltr" style={{ display: "flex", gap: "1.5rem", flexWrap: "wrap" }}>
                      {stat("Selected", `${count} / ${ids.length}`)}
                      {stat("Files", files)}
                      {stat("Categories", cats)}
                      {stat("Avg confidence", `${avgConf}%`)}
                    </div>

                  </div>
                );
              })()}
              {inputMode === "pr" && !result.reviewDigest && <p role="alert">Run a fresh review to publish this saved report.</p>}
              <CommentControls key={draftKey} issues={result.issues} drafts={prepIssues}
                threshold={threshold} busy={publishing}
                onSelect={(ids, selected) => setPrepIssues(prev => {
                  const next = { ...prev };
                  for (const id of ids) if (prev[id]?.status !== "rejected") next[id] = patchDraft(prev[id]!, { selected });
                  return next;
                })}
                onReset={() => setPrepIssues(prev => Object.fromEntries(Object.entries(prev).map(([id,d]) =>
                  [id, d.status ? d : { ...d, manual: false }])))}
                onRetry={() => void onPublish(true)}>
                {visible => <fieldset disabled={publishing} style={{display:"grid",gap:"1rem",border:0,padding:0,minWidth:0}}>
                  {visible.map((issue) => (
                    <PublishIssueCard
                      canCommit={canCommit}
                      key={issue.id}
                      threshold={threshold}
                      issue={issue}
                      prep={prepIssues[issue.id]!}
                      onChange={(patch) =>
                        setPrepIssues((prev) => ({
                          ...prev,
                          [issue.id]: patchDraft(prev[issue.id]!, patch),
                        }))
                      }
                      language={language}
                      projectId={result.project?.id}
                      onRulesUpdated={(update) =>
                        setAssociatedProject((p) => (p ? { ...p, ...update } : p))
                      }
                      fileUrl={codeLinks[`${issue.location.file}|${issue.location.line ?? ""}`]}
                      snippetError={snippetErrors[issue.location.file] ?? snippetErrors["*"]}
                      prUrl={inputMode === "pr" && matchesReview ? prUrl.trim() : undefined}
                      snippet={
                        codeSnippets[`${issue.location.file}|${issue.location.line ?? ""}`] ??
                        (inputMode === "diff"
                          ? snippetFromDiff(diff, issue.location.file, issue.location.line)
                          : undefined)
                      }
                      getEnv={() =>
                        buildEnvOverrides(
                          config,
                          language,
                          inputMode === "pr" ? prUrl.trim() : undefined,
                        )
                      }
                    />
                  ))}
                </fieldset>}
              </CommentControls>
              <div
                style={{ display: "flex", alignItems: "center", gap: "1rem" }}
              >
                {canPublish && (
                  <button
                    onClick={() => void onPublish()}
                    disabled={publishing || !pending.length || !result.reviewDigest}
                    style={{
                      padding: "0.75rem 1.5rem",
                      background: "var(--accent)",
                      color: "white",
                      border: "none",
                      borderRadius: "8px",
                      fontWeight: 600,
                      cursor: publishing ? "wait" : "pointer",
                    }}
                  >
                    {publishing ? "Publishing..." : "Confirm & Publish Selected"}
                  </button>
                )}
                {inputMode === "pr" && !canPublish && (
                  <span style={{ color: "var(--muted)" }}>
                    {language === "fa" ? "انتشار برای این گزارش در دسترس نیست." : "Publishing is unavailable for this report."}
                  </span>
                )}
                {inputMode !== "pr" && (
                  <span style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                    You must use a Merge Request URL to publish.
                  </span>
                )}
                {delivery && <p role="status">{delivery}</p>}
                {publishSuccess && (
                  <span
                    style={{
                      fontSize: "0.85rem",
                      color: "var(--low)",
                      fontWeight: 600,
                    }}
                  >
                    ✓ Published Successfully!
                  </span>
                )}
              </div>
            </div>
          )}
          {reportMode === "json" && (
            <div
              style={{
                background: "var(--panel)",
                padding: "1.25rem",
                borderRadius: "8px",
                border: "1px solid var(--border)",
                overflowX: "auto",
              }}
            >
              <pre
                style={{
                  margin: 0,
                  fontSize: "0.85rem",
                  fontFamily: "monospace",
                  whiteSpace: "pre-wrap",
                  color: "var(--text)",
                }}
              >
                {JSON.stringify(result.json, null, 2)}
              </pre>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
