import { LocaleSelect, useLocale } from "./locale.js";
import { authText } from "./auth-copy.js";
import React, { useState } from "react";
import { Lock, Mail, ArrowRight, AlertCircle } from "lucide-react";
import { useAuth } from "./AuthContext.js";

export function LoginView(): React.JSX.Element {
  const { locale } = useLocale();
  const t = (text: string) => authText(text, locale);
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const alert = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (error) alert.current?.focus(); }, [error]);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!email.trim() || !password) {
      setError(t("Please provide both email/username and password."));
      return;
    }

    try {
      setSubmitting(true);
      await login(email.trim(), password);
    } catch (err: any) {
      setError(err.message || t("Failed to sign in. Please verify your credentials."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-container" dir={locale === "fa" ? "rtl" : "ltr"}>
      <div className="auth-card">
        <LocaleSelect />
        <div className="auth-header">
          <div className="auth-icon-badge">
            <img src="/icon-192.png" alt="AI Review" width={48} height={48} style={{ borderRadius: 10 }} />
          </div>
          <h2>{t("Sign In to AI Review")}</h2>
          <p>{t("Enter your account credentials to access your code reviews and repositories.")}</p>
        </div>

        {error && (
          <div className="auth-error-banner" role="alert" tabIndex={-1} ref={alert}>
            <AlertCircle size={18} />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="auth-form">
          <div className="form-group">
            <label htmlFor="login-email">{t("Email or Username")}</label>
            <div className="input-with-icon">
              <Mail size={18} />
              <input
                type="text"
                id="login-email" autoComplete="username" dir="ltr" value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                required
                autoFocus
              />
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="login-password">{t("Password")}</label>
            <div className="input-with-icon">
              <Lock size={18} />
              <input
                type="password"
                id="login-password" autoComplete="current-password" dir="ltr" value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                required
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
              <span>{t("Authenticating...")}</span>
            ) : (
              <>
                <span>{t("Sign In")}</span>
                <ArrowRight size={18} />
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
