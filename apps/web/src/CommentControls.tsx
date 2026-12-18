import { useMemo, useState, type ReactNode } from "react";
import type { ReviewIssue } from "./api.js";
import type { Draft } from "./comment-drafts.js";

const severities = ["critical", "high", "medium", "low", "info"] as const;

export interface CommentControlsProps {
  issues: readonly ReviewIssue[];
  drafts: Record<string, Draft>;
  threshold: number;
  busy: boolean;
  onSelect: (ids: string[], selected: boolean) => void;
  onReset: () => void;
  onRetry: () => void;
  children: (visible: readonly ReviewIssue[]) => ReactNode;
}

export function filterComments(
  issues: readonly ReviewIssue[],
  drafts: Record<string, Draft>,
  filters: { severity: string; confidence: number; file: string; specialist: string; status: string },
): readonly ReviewIssue[] {
  return issues.filter((issue) => {
    const draft = drafts[issue.id];
    const status = draft?.status ?? (draft?.selected ? "selected" : draft?.manual ? "unselected" : "needs review");
    return (!filters.severity || issue.severity === filters.severity)
      && issue.confidence >= filters.confidence
      && (!filters.file || issue.location.file === filters.file)
      && (!filters.specialist || issue.producedBy === filters.specialist)
      && (!filters.status || status === filters.status || (filters.status === "edited" && draft?.edited) || (filters.status === "unselected" && status === "needs review"));
  });
}

export function CommentControls({ issues, drafts, threshold, busy, onSelect, onReset, onRetry, children }: CommentControlsProps) {
  const [severity, setSeverity] = useState("");
  const [confidence, setConfidence] = useState(0);
  const [file, setFile] = useState("");
  const [specialist, setSpecialist] = useState("");
  const [status, setStatus] = useState("");
  const visible = useMemo(() => filterComments(issues, drafts, { severity, confidence, file, specialist, status }),
    [issues, drafts, severity, confidence, file, specialist, status]);
  const selected = issues.filter((i) => drafts[i.id]?.selected).length;
  const failed = issues.filter((i) => drafts[i.id]?.status === "failed").length;
  const retryable = issues.filter(i => drafts[i.id]?.status === "failed" && drafts[i.id]?.selected).length;
  const rejected = issues.filter(i => drafts[i.id]?.status === "rejected").length;
  const needsReview = issues.filter(i => !drafts[i.id]?.selected && !drafts[i.id]?.manual && !drafts[i.id]?.status).length;
  const published = issues.filter((i) => drafts[i.id]?.status === "published").length;
  const duplicates = issues.filter((i) => drafts[i.id]?.status === "duplicate").length;
  const files = [...new Set(issues.map((i) => i.location.file))].sort();
  const specialists = [...new Set(issues.flatMap((i) => i.producedBy ? [i.producedBy] : []))].sort();
  const selectable = visible.filter((i) => !["published", "duplicate", "rejected"].includes(drafts[i.id]?.status ?? ""));
  function reset() {
    setSeverity(""); setConfidence(0); setFile(""); setSpecialist(""); setStatus(""); onReset();
  }
  return <section className="comment-controls">
    <p aria-live="polite">{visible.length} of {issues.length} visible · {selected} selected · {needsReview} need review · {rejected} rejected · {published} published · {duplicates} duplicates · {failed} failed</p>
    <fieldset disabled={busy}>
      <legend>Filter comments</legend>
      <label>Severity <select value={severity} onChange={(e) => setSeverity(e.target.value)}>
        <option value="">All severities</option>{severities.map((s) => <option key={s} value={s}>{s}</option>)}
      </select></label>
      <label>Minimum confidence {Math.round(confidence * 100)}% <input type="range" min="0" max="1" step="0.05" value={confidence} onChange={(e) => setConfidence(Number(e.target.value))} /></label>
      <label>File <select value={file} onChange={(e) => setFile(e.target.value)}>
        <option value="">All files</option>{files.map((s) => <option key={s}>{s}</option>)}
      </select></label>
      <label>Specialist <select value={specialist} onChange={(e) => setSpecialist(e.target.value)}>
        <option value="">All specialists</option>{specialists.map((s) => <option key={s}>{s}</option>)}
      </select></label>
      <label>Status <select value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="">All statuses</option>{["selected", "needs review", "edited", "unselected", "published", "duplicate", "failed", "rejected"].map((s) => <option key={s}>{s}</option>)}
      </select></label>
      <button type="button" onClick={reset}>Reset defaults</button>
      <p>Review threshold {Math.round(threshold * 100)}%</p>
      <button type="button" onClick={() => onSelect(selectable.map((i) => i.id), true)}>Select visible</button>
      <button type="button" onClick={() => onSelect(selectable.map((i) => i.id), false)}>Clear visible</button>
      <button type="button" onClick={() => onSelect(selectable.filter((i) => i.severity === "critical" || i.severity === "high").map((i) => i.id), true)}>Select critical and high</button>
      <button type="button" disabled={!retryable} onClick={onRetry}>Retry selected failures ({retryable})</button>
    </fieldset>
    {children(visible)}
  </section>;
}
