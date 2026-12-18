import { LocaleSelect, useLocale } from "./locale.js";
import { authText } from "./auth-copy.js";
import React, { useState } from "react";
import { UserCheck, Lock, Mail, ArrowRight, AlertCircle, Sparkles } from "lucide-react";
import { useAuth } from "./AuthContext.js";

export function SetupView(): React.JSX.Element {
  const { locale } = useLocale();
  const t = (text: string) => authText(text, locale);
  const { setupAdmin } = useAuth();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const alert = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (error) alert.current?.focus(); }, [error]);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError(t("Please enter your full name."));
      return;
    }
    if (!email.trim() || !email.includes("@")) {
      setError(t("Please enter a valid email address."));
      return;
    }
    if (password.length < 8) {
      setError(t("Password must be at least 8 characters."));
      return;
    }
    if (password !== passwordConfirmation) {
      setError(t("Passwords do not match."));
      return;
    }

    try {
      setSubmitting(true);
      await setupAdmin({
        name: name.trim(),
        email: email.trim(),
        password,
        passwordConfirmation,
      });
    } catch (err: any) {
      setError(err.message || t("Failed to initialize system administrator."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-container" dir={locale === "fa" ? "rtl" : "ltr"}>
      <div className="auth-card" style={{ maxWidth: "520px" }}>
        <LocaleSelect />
        <div className="auth-header">
          <div className="auth-icon-badge" style={{ background: "rgba(139, 92, 246, 0.15)", borderColor: "rgba(139, 92, 246, 0.3)" }}>
            <img src="/icon-192.png" alt="AI Review" width={48} height={48} style={{ borderRadius: 10 }} />
          </div>
          <h2>{t("First-Run Setup")}</h2>
          <p>{t("Welcome to the AI Code Review Platform. To begin, create your initial root Administrator account.")}</p>
        </div>

        <div className="setup-banner" style={{
          background: "rgba(139, 92, 246, 0.08)",
          border: "1px solid rgba(139, 92, 246, 0.2)",
          borderRadius: "8px",
          padding: "0.875rem 1rem",
          marginBottom: "1.5rem",
          display: "flex",
          alignItems: "center",
          gap: "0.75rem",
          fontSize: "0.85rem",
          color: "#c4b5fd"
        }}>
          <Sparkles size={18} style={{ flexShrink: 0 }} />
          <span>
            {t("This initial account has system-wide permissions (ADMIN) to configure AI models, invite team members, and manage repository projects.")}
          </span>
        </div>

        {error && (
          <div className="auth-error-banner" role="alert" tabIndex={-1} ref={alert}>
            <AlertCircle size={18} />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="auth-form">
          <div className="form-group">
            <label htmlFor="name">{t("Full Name")}</label>
            <div className="input-with-icon">
              <UserCheck size={18} />
              <input
                type="text"
                id="name" autoComplete="name" value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Hossein Ahmadi"
                required
                autoFocus
              />
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="email">{t("Administrator Email / Username")}</label>
            <div className="input-with-icon">
              <Mail size={18} />
              <input
                type="email"
                id="email" autoComplete="email" dir="ltr" value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@company.com"
                required
              />
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="password">{t("Password (min. 8 characters)")}</label>
            <div className="input-with-icon">
              <Lock size={18} />
              <input
                type="password"
                id="password" autoComplete="new-password" dir="ltr" value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                required
                minLength={8}
              />
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="password-confirmation">{t("Confirm Password")}</label>
            <div className="input-with-icon">
              <Lock size={18} />
              <input
                type="password"
                id="password-confirmation" autoComplete="new-password" dir="ltr" value={passwordConfirmation}
                onChange={(e) => setPasswordConfirmation(e.target.value)}
                placeholder="••••••••••••"
                required
                minLength={8}
              />
            </div>
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: "100%", marginTop: "1rem", padding: "0.875rem" }}
            disabled={submitting}
          >
            {submitting ? (
              <span>{t("Initializing System...")}</span>
            ) : (
              <>
                <span>{t("Complete Setup & Sign In")}</span>
                <ArrowRight size={18} />
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
