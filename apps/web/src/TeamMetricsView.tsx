import { useCallback, useEffect, useState } from "react";
import { Activity, BarChart3, Clock, RefreshCw, ShieldAlert } from "lucide-react";
import { authFetch, fetchProjects, type ProjectWithStats } from "./api.js";
import "./team-metrics.css";

import { summarizeMetrics, type ReviewCapacityMetrics } from "./team-metrics.js";

const copy = {
  en: {
    title: "Team metrics", subtitle: "Review capacity and repository activity at a glance.",
    live: "Review capacity", scope: "Server process since startup", refresh: "Refresh",
    active: "Active reviews", peak: "Peak concurrency", completed: "Completed", partial: "Partial", cancelled: "Cancelled",
    denied: "Denied", failed: "Failed", busy: "Capacity rejections", average: "Average duration",
    uptime: "Server uptime", projects: "Repository activity", repository: "Repository",
    reviews: "Reviews", requests: "Merge requests", score: "Average score",
    empty: "No repositories found.", loading: "Loading metrics…", error: "Could not load metrics.",
    seconds: "s", minutes: "min", hours: "h", days: "d", unavailable: "—",
    note: "Capacity counters reset when the server restarts. Repository totals reflect accessible project records.",
  },
  fa: {
    title: "آمار تیم", subtitle: "وضعیت ظرفیت بررسی و فعالیت مخزن‌ها را یک‌جا ببینید.",
    live: "ظرفیت بررسی", scope: "از زمان شروع سرویس", refresh: "تازه‌سازی",
    active: "بررسی‌های فعال", peak: "بیشترین بررسی هم‌زمان", completed: "تکمیل‌شده", partial: "ناقص", cancelled: "لغوشده",
    denied: "ردشده", failed: "ناموفق", busy: "رد به دلیل ظرفیت", average: "میانگین زمان",
    uptime: "زمان روشن بودن سرویس", projects: "فعالیت مخزن‌ها", repository: "مخزن",
    reviews: "بررسی‌ها", requests: "درخواست‌های ادغام", score: "میانگین امتیاز",
    empty: "مخزنی پیدا نشد.", loading: "در حال دریافت آمار…", error: "دریافت آمار ممکن نشد.",
    seconds: "ثانیه", minutes: "دقیقه", hours: "ساعت", days: "روز", unavailable: "—",
    note: "با راه‌اندازی دوباره سرویس، شمارنده‌های ظرفیت صفر می‌شوند. آمار مخزن‌ها از پروژه‌های در دسترس می‌آید.",
  },
};

export function TeamMetricsView() {
  const [language, setLanguage] = useState<"en" | "fa">("en");
  const [metrics, setMetrics] = useState<ReviewCapacityMetrics | null>(null);
  const [projects, setProjects] = useState<ProjectWithStats[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const t = copy[language];
  const format = (n: number) => new Intl.NumberFormat(language === "fa" ? "fa-IR" : "en-US", { maximumFractionDigits: 1 }).format(n);
  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const [response, list] = await Promise.all([
        authFetch("/api/admin/review-metrics"), fetchProjects(),
      ]);
      if (!response.ok) throw new Error("Metrics unavailable");
      const data = await response.json() as ReviewCapacityMetrics;
      setMetrics(data);
      setProjects(list);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const summary = metrics ? summarizeMetrics(metrics) : null;
  const uptime = metrics ? Math.floor(metrics.uptimeSeconds / 3600) : 0;
  return (
    <section className="team-metrics" dir={language === "fa" ? "rtl" : "ltr"}>
      <header className="tm-header">
        <div><div className="tm-eyebrow"><BarChart3 size={16} /> {t.title}</div>
          <h1>{t.title}</h1><p>{t.subtitle}</p></div>
        <div className="tm-actions">
          <button className="tm-button" onClick={() => setLanguage(language === "en" ? "fa" : "en")}>{language === "en" ? "فارسی" : "English"}</button>
          <button className="tm-button" onClick={() => void load()} disabled={loading}><RefreshCw size={16} /> {t.refresh}</button>
        </div>
      </header>
      {error && <div role="alert" className="tm-error"><ShieldAlert size={18} /> {t.error}</div>}
      {loading && <p role="status">{t.loading}</p>}
      {metrics && summary && <>
        <div className="tm-panel">
          <div className="tm-section-title"><Activity size={20} /><h2>{t.live}</h2></div>
          <p className="tm-muted">{t.scope}</p>
          <div className="tm-capacity"><strong>{t.active}</strong><span>{format(metrics.active)} / {format(metrics.maxActive)}</span></div>
          <div className="tm-track" role="progressbar" aria-label={t.active} aria-valuenow={summary.utilization} aria-valuemin={0} aria-valuemax={100}><div style={{ width: summary.utilization + "%" }} /></div>
        </div>
        <div className="tm-grid">
          {[
            [t.peak, format(metrics.peak)], [t.completed, format(metrics.completed)],
            [t.partial, format(metrics.partial ?? 0)], [t.cancelled, format(metrics.cancelled ?? 0)],
            [t.denied, format(metrics.denied)], [t.failed, format(metrics.failed)],
            [t.busy, format(metrics.busy)],
            [t.average, summary.averageSeconds === null ? t.unavailable : format(summary.averageSeconds) + " " + t.seconds],
          ].map(([label, value]) => <div className="tm-stat" key={label}><span>{label}</span><strong>{value}</strong></div>)}
        </div>
        <div className="tm-panel">
          <div className="tm-section-title"><BarChart3 size={20} /><h2>{t.projects}</h2></div>
          {projects.length === 0 ? <p>{t.empty}</p> : <div className="tm-table-wrap"><table>
            <thead><tr><th>{t.repository}</th><th>{t.reviews}</th><th>{t.requests}</th><th>{t.score}</th></tr></thead>
            <tbody>{projects.map(p => <tr key={p.id}><td>{p.name}</td><td>{format(p.reviewCount)}</td><td>{format(p.mergeRequestCount)}</td><td>{p.averageScore == null ? t.unavailable : format(p.averageScore)}</td></tr>)}</tbody>
          </table></div>}
        </div>
        <p className="tm-muted tm-foot"><Clock size={15} /> {t.uptime}: {format(uptime)} {t.hours} · {t.note}</p>
      </>}
    </section>
  );
}
