import { SavedReport } from "./SavedReport.js";
import { executionLabel, ReviewExecutionDetails } from "./ReviewExecution.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { ListTodo, RefreshCw, X } from "lucide-react";
import { authFetch } from "./api.js";
import { canCancelJob, type ReviewJob } from "./review-queue.js";
import "./review-queue.css";

const copy = {
  en: {
    title: "Review queue", description: "Queue a merge request from a registered project. Reviews use the server configuration.",
    url: "Merge request URL", placeholder: "https://git.example.com/team/repo/-/merge_requests/123",
    submit: "Queue review", refresh: "Refresh", cancel: "Cancel", empty: "Your queue is empty.",
    loading: "Loading queue…", jobs: "Your review jobs", error: "The queue request failed.",
    status: "Status", created: "Created", pending: "Pending", queued: "Queued", running: "Running",
    completed: "Completed", failed: "Failed", cancelled: "Cancelled", submitting: "Queuing…",
  },
  fa: {
    title: "صف بررسی", description: "لینک درخواست ادغام یک پروژه ثبت‌شده را به صف اضافه کنید. بررسی با تنظیمات سرویس انجام می‌شود.",
    url: "لینک درخواست ادغام", placeholder: "https://git.example.com/team/repo/-/merge_requests/123",
    submit: "افزودن به صف", refresh: "تازه‌سازی", cancel: "لغو", empty: "صف شما خالی است.",
    loading: "در حال دریافت صف…", jobs: "بررسی‌های شما", error: "درخواست صف ناموفق بود.",
    status: "وضعیت", created: "زمان ثبت", pending: "در انتظار", queued: "در صف", running: "در حال بررسی",
    completed: "تمام‌شده", failed: "ناموفق", cancelled: "لغوشده", submitting: "در حال افزودن…",
  },
};

export function ReviewQueueView() {
  const [language, setLanguage] = useState<"en" | "fa">("en");
  const [jobs, setJobs] = useState<ReviewJob[]>([]);
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const t = copy[language];
  const request = useCallback(async (path: string, init?: RequestInit) => {
    const res = await authFetch(path, init);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : String(res.status));
    return body;
  }, []);
  const failures = useRef(0);
  const [retryMs, setRetryMs] = useState<number | null>(null);
  const [healthWarning, setHealthWarning] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch("/api/review-jobs");
      if (!res.ok) {
        const error = new Error(String(res.status)) as Error & { permanent?: boolean; delay?: number };
        error.permanent = res.status === 401 || res.status === 403 || (res.status < 500 && res.status !== 429);
        const retry = res.headers.get("Retry-After");
        if (retry) {
          const seconds = Number(retry);
          const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retry) - Date.now();
          if (Number.isFinite(ms)) error.delay = Math.max(0, ms);
        }
        throw error;
      }
      const body = await res.json();
      setJobs(Array.isArray(body.jobs) ? body.jobs : []);
      setHealthWarning(body.health?.persistenceRetrying === true);
      failures.current = 0;
      setRetryMs(null);
      setError("");
    } catch (e) {
      const err = e as Error & { permanent?: boolean; delay?: number };
      setError(err.message || "Connection failed");
      failures.current++;
      setRetryMs(err.permanent ? null : Math.max(err.delay ?? 0, Math.min(30000, 1000 * 2 ** Math.min(failures.current - 1, 5))));
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (busy || loading || (failures.current > 0 && retryMs === null)) return;
    if (retryMs === null && !jobs.some(job => ["queued","running"].includes(job.status))) return;
    const timer = window.setTimeout(() => void load(), retryMs ?? 3000);
    return () => window.clearTimeout(timer);
  }, [jobs, load, loading, busy, error, retryMs]);
  const mutate = async (path: string, init: RequestInit) => {
    setBusy(true);
    setError("");
    try {
      await request(path, init);
      if (init.method === "POST") setUrl("");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : ""); }
    finally { setBusy(false); }
  };
  return (
    <section className="review-queue" dir={language === "fa" ? "rtl" : "ltr"}>
      <header className="rq-header">
        <div><div className="rq-icon"><ListTodo size={22} /></div><h1>{t.title}</h1><p>{t.description}</p></div>
        <button className="rq-button" onClick={() => setLanguage(language === "en" ? "fa" : "en")}>{language === "en" ? "فارسی" : "English"}</button>
      </header>
      <form className="rq-panel" onSubmit={e => {
        e.preventDefault();
        if (url.trim()) void mutate("/api/review-jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mrUrl: url.trim() }) });
      }}>
        <label htmlFor="rq-url">{t.url}</label>
        <div className="rq-form"><input id="rq-url" type="url" dir="ltr" value={url} onChange={e => setUrl(e.target.value)} placeholder={t.placeholder} required />
          <button className="rq-button rq-primary" disabled={busy || !url.trim()}>{busy ? t.submitting : t.submit}</button></div>
      </form>
      {healthWarning && <p role="status">{language === "fa" ? "ذخیره صف با مشکل روبه‌رو شده؛ تلاش دوباره انجام می‌شود." : "Queue storage is unavailable. Retrying automatically."}</p>}
      {error && <div role="alert" className="rq-error">{t.error} {error}</div>}
      <div className="rq-panel">
        <div className="rq-heading"><h2>{t.jobs}</h2><button className="rq-button" disabled={loading || busy} onClick={() => void load()}><RefreshCw size={15} /> {t.refresh}</button></div>
        {loading && !jobs.length ? <p role="status">{t.loading}</p> : jobs.length === 0 ? <p>{t.empty}</p> :
          <ul className="rq-list">{jobs.map(job => <li key={job.id}>
            <div className="rq-job"><strong dir="ltr">{job.mrUrl}</strong>
              {(job.execution || ["completed", "failed", "cancelled"].includes(job.status)) && <ReviewExecutionDetails execution={job.execution} language={language} />}
              <small>{t.created} · {new Date(job.createdAt).toLocaleString(language === "fa" ? "fa-IR" : "en-US")}</small></div>
            <span className="rq-status">{job.execution ? executionLabel(job.execution, language) : t[job.status as keyof typeof t] ?? job.status}</span>
            {job.execution && <SavedReport projectId={job.projectId} reviewId={job.execution.reviewId} language={language} />}
            {canCancelJob(job) && <button className="rq-button" disabled={busy} onClick={() => void mutate("/api/review-jobs/" + encodeURIComponent(job.id), { method: "DELETE" })}><X size={15} /> {t.cancel}</button>}
          </li>)}</ul>}
      </div>
    </section>
  );
}
