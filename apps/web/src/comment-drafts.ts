import type { ReviewIssue } from "./api.js";

export interface Draft {
  selected: boolean;
  editedReason: string;
  editedSuggestion?: string;
  status?: "published" | "duplicate" | "failed" | "rejected";
  manual?: boolean;
  edited?: boolean;
  error?: string;
}
export type Drafts = Record<string, Draft>;
export interface Outcome {
  publishedIds: string[];
  skippedIds: string[];
  failed: { issueId: string; message: string }[];
  summaryError?: string;
}
export function prepare(issues: readonly ReviewIssue[], threshold: number, saved: Drafts = {}): Drafts {
  return Object.fromEntries(issues.map(i => {
    const d = saved[i.id] ?? { editedReason: i.reason, editedSuggestion: i.suggestion?.description ?? "" };
    return [i.id, { ...d, selected: d.manual || d.status ? d.selected : i.confidence >= threshold }];
  }));
}
export function locked(d: Draft) {
  return d.status === "published" || d.status === "duplicate";
}
export function patchDraft(d: Draft, patch: Partial<Draft>): Draft {
  if (locked(d)) return d;
  const next = { ...d, ...patch };
  if (patch.selected !== undefined) {
    next.manual = true;
    if (patch.selected && next.status === "rejected") delete next.status;
  }
  if (patch.editedReason !== undefined || patch.editedSuggestion !== undefined) next.edited = true;
  if (next.status === "rejected") next.selected = false;
  return next;
}
export function batch(issues: readonly ReviewIssue[], drafts: Drafts, retry = false) {
  return issues.flatMap(i => {
    const d = drafts[i.id];
    if (!d?.selected || locked(d) || d.status === "rejected" || (retry && d.status !== "failed")) return [];
    return [{ ...i, accepted: true, reason: d.editedReason,
      ...(i.suggestion || d.editedSuggestion ? { suggestion: { ...i.suggestion, description: d.editedSuggestion ?? "" } } : {}) }];
  });
}
export function settle(drafts: Drafts, sent: readonly ReviewIssue[], result: Outcome): Drafts {
  const next = { ...drafts };
  for (const { id } of sent) {
    const d = { ...drafts[id]!, selected: false, manual: true };
    delete d.error;
    if (result.publishedIds.includes(id)) d.status = "published";
    else if (result.skippedIds.includes(id)) d.status = "duplicate";
    else {
      d.status = "failed";
      d.selected = true;
      d.error = result.failed.find(f => f.issueId === id)?.message ?? "Delivery unconfirmed";
    }
    next[id] = d;
  }
  return next;
}
