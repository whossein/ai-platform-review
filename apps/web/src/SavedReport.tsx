import { useRef, useState } from "react";
import { authFetch, type ReviewIssue } from "./api.js";
import { ReviewExecutionDetails } from "./ReviewExecution.js";
import type { ReviewExecution } from "@ai-review/core";

interface Report {
  execution: ReviewExecution;
  digest: string;
  canDecide: boolean;
  score?: number;
  findings: Array<Pick<ReviewIssue, "title" | "description" | "severity" | "reason" | "category" | "confidence" | "accepted"> & {
    file: string; line?: number; endLine?: number; suggestion: string; patch: string;
    decision: string; producer: string; verdict: string;
    references: {title: string; url: string; file: string; line?: number}[];
  }>;
}

export function SavedReport({ projectId, reviewId, language = "en" }: {
  projectId: string; reviewId: string; language?: "en" | "fa";
}) {
  const fa = language === "fa";
  const dialog = useRef<HTMLDialogElement>(null);
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const path = "/api/projects/" + encodeURIComponent(projectId) + "/reviews/" + encodeURIComponent(reviewId);
  async function load(change?: { index: number; decision: string }) {
    setBusy(true);
    setError("");
    try {
      const res = await authFetch(path, change ? {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change),
      } : { cache: "no-store" });
      if (!res.ok) {
        setReport(undefined);
        if (res.status === 404) setError(fa ? "گزارش قدیمی یا منقضی شده و در دسترس نیست." : "This legacy or expired report is unavailable.");
        else if (res.status === 403) setError(fa ? "به این گزارش دسترسی ندارید." : "You no longer have access to this report.");
        else throw new Error();
      } else if (change) {
        setReport(old => old && ({ ...old, findings: old.findings.map((item, index) =>
          index === change.index ? { ...item, decision: change.decision } : item) }));
      } else setReport(await res.json());
    } catch { setError(fa ? "ارتباط برقرار نشد. دوباره تلاش کنید." : "Request failed. Please try again."); }
    finally { setBusy(false); }
  }
  const title = fa ? "گزارش ذخیره‌شده" : "Saved report";
  return <>
    <button className="btn btn-secondary" disabled={busy} onClick={() => {
      setReport(undefined);
      dialog.current?.showModal();
      void load();
    }}>{fa ? "دیدن گزارش" : "Open report"}</button>
    <dialog ref={dialog} aria-label={title} dir={fa ? "rtl" : "ltr"}
      style={{width:"min(52rem, 92vw)",maxHeight:"85vh",overflowWrap:"anywhere",color:"var(--text)",background:"var(--panel)",border:"1px solid var(--border)",borderRadius:12}}>
      <button className="btn btn-secondary" style={{float:"inline-end"}} onClick={() => dialog.current?.close()}>{fa ? "بستن" : "Close"}</button>
      <h2>{title}</h2>
      {busy && <p role="status">{fa ? "در حال پردازش…" : "Working…"}</p>}
      {error && <p role="alert">{error}</p>}
      {report && <>
        <ReviewExecutionDetails execution={report.execution} language={language} />
        <p>{fa ? "اثر انگشت تغییر" : "Change digest"} <bdi dir="ltr">{report.digest}</bdi></p>
        <p>{fa ? "امتیاز" : "Score"} {report.score ?? (fa ? "نامشخص" : "Unavailable")}</p>
        {!report.findings.length && <p>{fa ? "یافته‌ای ثبت نشده." : "No recorded findings."}</p>}
        {report.findings.map((f,index) => <article key={index} style={{borderTop:"1px solid var(--border)",paddingBlock:"1rem"}}>
          <h3 dir="auto">{f.title}</h3>
          <bdi dir="ltr">{f.file}{f.line && `:${f.line}`}{f.endLine && `–${f.endLine}`}</bdi>
          <p>{f.severity} · {f.category} · {f.producer} · {Math.round(f.confidence * 100)}%</p>
          <p dir="auto">{f.description}</p><p dir="auto">{f.reason}</p>
          <p>{f.accepted ? (fa ? "تأیید مدل" : "Model accepted") : (fa ? "رد مدل" : "Model rejected")} · <bdi>{f.verdict}</bdi></p>
          {f.suggestion && <p dir="auto">{f.suggestion}</p>}
          {f.patch && <pre dir="ltr" style={{overflowX:"auto"}}>{f.patch}</pre>}
          {f.references.map((ref,i) => <p key={i}><bdi>{ref.title} {ref.url} {ref.file} {ref.line}</bdi></p>)}
          <label>{fa ? "تصمیم تیم" : "Team decision"} <select value={f.decision} disabled={busy || !report.canDecide}
            onChange={e => void load({index, decision:e.target.value})}>
            <option value="pending">{fa ? "بررسی نشده" : "Pending"}</option>
            <option value="useful">{fa ? "مفید" : "Useful"}</option>
            <option value="dismissed">{fa ? "رد شده" : "Dismissed"}</option>
          </select></label>
        </article>)}
      </>}
    </dialog>
  </>;
}
