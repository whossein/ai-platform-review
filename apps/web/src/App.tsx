import { LocaleSelect, useLocale } from "./locale.js";
import { useEffect, useState } from "react";
import { parseRoute, buildRoute, type ProjectSubTab } from "./route.js";
import {
  Code,
  Settings,
  History,
  Wrench,
  Menu,
  X,
  Activity,
  ListTodo,
  ChartNoAxesCombined,
  FolderGit2,
  Users,
  ShieldCheck,
  User,
  LogOut,
  ShieldAlert,
  Loader2,
} from "lucide-react";
import { ReviewView } from "./ReviewView.js";
import { SettingsView } from "./SettingsView.js";
import { SkillsView } from "./SkillsView.js";
import { HistoryView } from "./HistoryView.js";
import { HowItWorksView } from "./HowItWorksView.js";
import { ProjectsView } from "./ProjectsView.js";
import { UsersView } from "./UsersView.js";
import { ProfileView } from "./ProfileView.js";
import { ReviewQueueView } from "./ReviewQueueView.js";
import { TeamMetricsView } from "./TeamMetricsView.js";
import { AuditLogsView } from "./AuditLogsView.js";
import { LoginView } from "./LoginView.js";
import { SetupView } from "./SetupView.js";
import { useAuth } from "./AuthContext.js";
import { useAppConfig } from "./Settings.js";

export function App(): React.JSX.Element {
  const { locale } = useLocale();
  const fa = locale === "fa";
  const { user, isLoading, isFirstRun, logout } = useAuth();
  const initialRoute = parseRoute(window.location.hash);
  const [activeTab, setActiveTab] = useState(initialRoute.tab);
  const [projectSubTab, setProjectSubTab] = useState<ProjectSubTab>(initialRoute.subTab);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [reviewTargetUrl, setReviewTargetUrl] = useState<string | undefined>(undefined);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(initialRoute.projectId);
  const [config] = useAppConfig();

  // State -> URL
  useEffect(() => {
    const next = buildRoute({ tab: activeTab, projectId: selectedProjectId, subTab: projectSubTab });
    if (window.location.hash !== next) window.history.pushState(null, "", next);
  }, [activeTab, selectedProjectId, projectSubTab]);

  // URL -> state (back/forward, manual edits)
  useEffect(() => {
    const onRoute = () => {
      const r = parseRoute(window.location.hash);
      setActiveTab(r.tab);
      setSelectedProjectId(r.projectId);
      setProjectSubTab(r.subTab);
    };
    window.addEventListener("popstate", onRoute);
    window.addEventListener("hashchange", onRoute);
    return () => {
      window.removeEventListener("popstate", onRoute);
      window.removeEventListener("hashchange", onRoute);
    };
  }, []);

  // Loading state
  if (isLoading) {
    return (
      <div className="auth-container">
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "1rem", color: "var(--muted)" }}>
          <Loader2 size={36} className="spin text-blue-400" />
          <span style={{ fontSize: "0.9rem" }}>{fa ? "در حال دریافت تنظیمات سیستم…" : "Loading system configuration..."}</span>
        </div>
      </div>
    );
  }

  // First-run experience: redirect to dedicated setup view
  if (isFirstRun) {
    return <SetupView />;
  }

  // Unauthenticated experience: redirect to login
  if (!user) {
    return <LoginView />;
  }

  const isAdmin = user.role === "ADMIN";

  const labels: Record<string, string> = {"How It Works": "روش کار", "Code Review": "بررسی کد", "Review Queue": "صف بررسی", "Projects": "پروژه\u200cها", "Team Metrics": "آمار تیم", "Users & RBAC": "کاربران و دسترسی\u200cها", "Audit Logs": "گزارش رویدادها", "Profile & Git": "پروفایل و گیت", "Skills & Rules": "مهارت\u200cها و قوانین", "History": "تاریخچه", "Settings": "تنظیمات"};
  const tabs = [
    { id: "howitworks", label: "How It Works", icon: Activity },
    { id: "review", label: "Code Review", icon: Code },
    { id: "review-queue", label: "Review Queue", icon: ListTodo },
    { id: "projects", label: "Projects", icon: FolderGit2 },
    ...(isAdmin
      ? [
          { id: "team-metrics", label: "Team Metrics", icon: ChartNoAxesCombined },
          { id: "users", label: "Users & RBAC", icon: Users },
          { id: "audit", label: "Audit Logs", icon: ShieldCheck },
        ]
      : []),
    { id: "profile", label: "Profile & Git", icon: User },
    { id: "skills", label: "Skills & Rules", icon: Wrench },
    { id: "history", label: "History", icon: History },
    { id: "settings", label: "Settings", icon: Settings },
  ];

  const handleNavigateToReview = (url: string) => {
    setReviewTargetUrl(url);
    setActiveTab("review");
    setIsMobileMenuOpen(false);
  };

  const handleNavigateToProjects = (projectId?: string) => {
    setSelectedProjectId(projectId || null);
    setActiveTab("projects");
    setIsMobileMenuOpen(false);
  };

  const handleLogout = async () => {
    if (window.confirm(fa ? "از حساب خارج می‌شوید؟" : "Are you sure you want to sign out?")) {
      await logout();
    }
  };

  return (
    <div className="dashboard-layout">
      {/* Mobile Header */}
      <div className="mobile-header">
        <h2 style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <img src="/icon-192.png" alt="" width={28} height={28} style={{ borderRadius: 6 }} />
          AI Review
        </h2>
        <div className="mobile-locale"><LocaleSelect /></div>
        <button
          className="icon-btn" aria-label={fa ? "منو" : "Menu"} aria-expanded={isMobileMenuOpen}
          onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
        >
          {isMobileMenuOpen ? <X size={24} /> : <Menu size={24} />}
        </button>
      </div>

      {/* Sidebar */}
      <aside className={`sidebar ${isMobileMenuOpen ? "open" : ""}`} style={{ display: "flex", flexDirection: "column" }}>
        <div className="sidebar-brand">
          <h2 style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
            <img src="/icon-192.png" alt="" width={32} height={32} style={{ borderRadius: 8 }} />
            AI Review
          </h2>
          <span className="version">v{__APP_VERSION__}</span>
        </div>

        {config.BUDGET_LIMIT && (
          <div style={{ padding: "0 1rem", marginBottom: "1rem" }}>
            <div
              style={{
                background: "var(--panel)",
                border: "1px solid var(--border)",
                padding: "0.75rem",
                borderRadius: "8px",
                display: "flex",
                flexDirection: "column",
                gap: "0.25rem",
              }}
            >
              <span
                style={{
                  fontSize: "0.75rem",
                  color: "var(--muted)",
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                }}
              >
                Max Budget
              </span>
              <span
                style={{
                  fontSize: "1.1rem",
                  fontWeight: 600,
                  color: "var(--text)",
                }}
              >
                ${parseFloat(config.BUDGET_LIMIT).toFixed(2)}
              </span>
            </div>
          </div>
        )}

        <LocaleSelect />
        <nav className="sidebar-nav" style={{ flex: 1, overflowY: "auto" }}>
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                aria-current={activeTab === tab.id ? "page" : undefined}
                className={`nav-item ${activeTab === tab.id ? "active" : ""}`}
                onClick={() => {
                  if (tab.id === "projects") {
                    setSelectedProjectId(null);
                  }
                  setActiveTab(tab.id);
                  setIsMobileMenuOpen(false);
                }}
              >
                <Icon size={20} />
                <span>{fa ? labels[tab.label] : tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* User Card at Bottom of Sidebar */}
        <div className="sidebar-user-card">
          <div
            style={{ display: "flex", alignItems: "center", gap: "0.75rem", cursor: "pointer", minWidth: 0, flex: 1 }}
            onClick={() => {
              setActiveTab("profile");
              setIsMobileMenuOpen(false);
            }}
            title="Open account profile & settings"
          >
            <div
              style={{
                width: "34px",
                height: "34px",
                borderRadius: "50%",
                background: user.role === "ADMIN" ? "linear-gradient(135deg, #8b5cf6, #ec4899)" : "linear-gradient(135deg, #3b82f6, #06b6d4)",
                color: "#fff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontWeight: 700,
                fontSize: "0.85rem",
                flexShrink: 0,
              }}
            >
              {user.name.charAt(0).toUpperCase()}
            </div>
            <div style={{ minWidth: 0, overflow: "hidden" }}>
              <div style={{ fontSize: "0.85rem", fontWeight: 600, color: "var(--text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {user.name}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.3rem" }}>
                <span
                  style={{
                    fontSize: "0.65rem",
                    padding: "0.05rem 0.35rem",
                    borderRadius: "4px",
                    fontWeight: 700,
                    background: user.role === "ADMIN" ? "rgba(139, 92, 246, 0.2)" : "rgba(59, 130, 246, 0.2)",
                    color: user.role === "ADMIN" ? "#c4b5fd" : "#93c5fd",
                  }}
                >
                  {user.role}
                </span>
              </div>
            </div>
          </div>

          <button
            className="icon-btn"
            onClick={handleLogout}
            title={fa ? "خروج" : "Sign Out"} aria-label={fa ? "خروج" : "Sign Out"}
            style={{ color: "var(--muted)" }}
          >
            <LogOut size={17} />
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="main-content">
        {activeTab === "howitworks" && <HowItWorksView />}
        {activeTab === "review" && (
          <ReviewView
            initialPrUrl={reviewTargetUrl}
            onNavigateToProjects={handleNavigateToProjects}
          />
        )}
        {activeTab === "review-queue" && <ReviewQueueView />}
        {activeTab === "projects" && (
          <ProjectsView
            initialProjectId={selectedProjectId}
            onSelectProject={(id) => {
              setSelectedProjectId(id);
              setProjectSubTab("mrs");
            }}
            subTab={projectSubTab}
            onSubTabChange={setProjectSubTab}
            onNavigateToReview={handleNavigateToReview}
          />
        )}
        {activeTab === "team-metrics" && (isAdmin ? <TeamMetricsView /> : <div className="auth-card"><h2>Access denied</h2><p>Administrator access is required.</p></div>)}
        {activeTab === "users" && (
          isAdmin ? (
            <UsersView />
          ) : (
            <div className="auth-card" style={{ margin: "3rem auto", textAlign: "center" }}>
              <ShieldAlert size={48} className="text-red-400" style={{ margin: "0 auto 1rem auto" }} />
              <h2>Access Denied</h2>
              <p>You need Administrator privileges to access user management.</p>
            </div>
          )
        )}
        {activeTab === "audit" && (
          isAdmin ? (
            <AuditLogsView />
          ) : (
            <div className="auth-card" style={{ margin: "3rem auto", textAlign: "center" }}>
              <ShieldAlert size={48} className="text-red-400" style={{ margin: "0 auto 1rem auto" }} />
              <h2>Access Denied</h2>
              <p>You need Administrator privileges to view audit logs.</p>
            </div>
          )
        )}
        {activeTab === "profile" && <ProfileView />}
        {activeTab === "skills" && <SkillsView />}
        {activeTab === "history" && <HistoryView />}
        {activeTab === "settings" && <SettingsView />}
      </main>

      {/* Backdrop for mobile */}
      {isMobileMenuOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setIsMobileMenuOpen(false)}
        ></div>
      )}
    </div>
  );
}
