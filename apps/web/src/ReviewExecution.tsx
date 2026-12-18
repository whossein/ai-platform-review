import type { ReviewExecution as CoreExecution, GradeUnavailableReason } from "@ai-review/core";
type Execution = Pick<CoreExecution, "reviewId" | "mode" | "status" | "reasons" | "specialists" | "grading">;

export function executionLabel(execution?: Execution, language: "en" | "fa" = "en") {
  const labels = language === "fa"
    ? { completed: "کامل", partial: "ناقص", failed: "ناموفق", cancelled: "لغوشده", unknown: "پوشش نامعلوم" }
    : { completed: "Completed", partial: "Partial", failed: "Failed", cancelled: "Cancelled", unknown: "Coverage unknown" };
  return labels[execution?.status ?? "unknown"];
}

export function ReviewExecutionDetails({ execution, language = "en" }: {
  execution?: Execution | undefined;
  language?: "en" | "fa";
}) {
  const fa = language === "fa";
  const messages: Record<GradeUnavailableReason, string> = fa ? {
    "coverage-unknown": "پوشش نامعلوم", "rules-only": "فقط قوانین بررسی شده",
    partial: "بررسی ناقص", failed: "بررسی ناموفق", cancelled: "بررسی لغو شده",
    "insufficient-coverage": "پوشش ناکافی متخصص‌ها",
  } : {
    "coverage-unknown": "Coverage unknown", "rules-only": "Rules only",
    partial: "Incomplete review", failed: "Review failed", cancelled: "Review cancelled",
    "insufficient-coverage": "Insufficient specialist coverage",
  };
  const reason = execution?.grading ? execution.grading.unavailableReason : "coverage-unknown";
  const statuses = fa
    ? { completed: "کامل", failed: "ناموفق", skipped: "ردشده", excluded: "انتخاب‌نشده" }
    : { completed: "Completed", failed: "Failed", skipped: "Skipped", excluded: "Excluded" };
  return <div role="status" dir={fa ? "rtl" : "ltr"} style={{ marginBottom: "1rem", padding: "0.75rem", border: "1px solid var(--border)", borderRadius: 8 }}>
    <strong>{fa ? "وضعیت بررسی" : "Review status"} · {executionLabel(execution, language)}</strong>
    <div>{fa ? "امتیاز" : "Score eligibility"} · {reason ? messages[reason] : (fa ? "قابل نمره‌دهی" : "Eligible")}</div>
    {execution && <>
      <div>{fa ? "حالت" : "Mode"}: {execution.mode === "ai" ? "AI" : fa ? "فقط قوانین" : "Rules only"}</div>
      <small>{fa ? "شناسه بررسی" : "Review ID"}: <bdi>{execution.reviewId}</bdi></small>
      {execution.reasons.length > 0 && <p>{fa ? "دلیل‌ها" : "Reasons"}: {execution.reasons.join(", ")}</p>}
      {execution.specialists.length > 0 && <details><summary>{fa ? "پوشش متخصص‌ها" : "Specialist coverage"}</summary>
        <ul>{execution.specialists.map((s, i) => <li key={s.agentId + i}><bdi>{s.agentId}</bdi> · {statuses[s.status]} · {fa ? "تلاش" : "Attempts"}: {s.attempts}{s.reason ? ` · ${s.reason}` : ""}{s.dropped?.length ? <div>{fa ? "یافته‌های حذف‌شده" : "Discarded findings"} · {s.dropped.length} · <bdi>{s.dropped.join(", ")}</bdi></div> : null}</li>)}</ul>
      </details>}
    </>}
  </div>;
}
